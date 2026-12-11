from __future__ import annotations

import base64
import logging
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.core.config import get_settings
from app.core.rate_limit import AiBudgetLimiter, RateLimiter, client_ip, make_guard
from app.schemas.finance import FinanceComputeRequest, FinanceComputeResponse, ExtractionResponse
from app.schemas.data import BenchmarkInput, SnapshotInput
from app.schemas.health import HealthResponse
from app.schemas.ingestion import AuditRequest, AuditResponse, ConfirmRequest
from app.services.audit import finance_from_fields, run_audit
from app.services import data_store
from app.services.data_store import DataStoreUnavailable
from app.services.finance_service import compute_finance
from app.services.gemini import GeminiClient, UsageLimitedGeminiClient

logger = logging.getLogger(__name__)


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        description="ArthaCheck V2 — borrower-first loan audit and cashflow survival simulator.",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    limiter = RateLimiter()
    ai_limiter = AiBudgetLimiter(settings.gemini_ai_max_concurrency)
    audit_guard = make_guard(
        limiter,
        "audit",
        settings.audit_rate_limit_per_minute,
        settings.trust_proxy_headers,
        settings.trusted_proxy_hops,
        settings.trusted_proxy_cidrs,
    )
    data_write_guard = make_guard(
        limiter,
        "data_write",
        settings.data_write_rate_limit_per_minute,
        settings.trust_proxy_headers,
        settings.trusted_proxy_hops,
        settings.trusted_proxy_cidrs,
    )

    @app.middleware("http")
    async def bound_request_size(request: Request, call_next):
        """Reject oversized bodies before FastAPI buffers them."""
        if request.method in {"POST", "PUT", "PATCH"}:
            raw_length = request.headers.get("content-length")
            if raw_length:
                try:
                    length = int(raw_length)
                except ValueError:
                    return JSONResponse(status_code=400, content={"detail": "Invalid Content-Length header."})
                if length > settings.max_request_body_bytes:
                    return JSONResponse(status_code=413, content={"detail": "The request is too large."})
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("X-Frame-Options", "DENY")
        return response

    # NOTE: the Gemini client is deliberately constructed per request. It holds
    # only configuration (key reference, model, timeouts); every HTTP attempt
    # uses a fresh connection. A shared client would also share last_telemetry
    # and used_model across concurrent requests and mix their measurements.
    # The AiBudgetLimiter above stays shared: concurrency and quota budgets
    # must be global to be meaningful.
    def _gemini_client() -> GeminiClient:
        return GeminiClient(
            api_key=settings.gemini_api_key,
            model=settings.gemini_model,
            timeout=settings.gemini_timeout_seconds,
            max_attempts=settings.gemini_max_attempts,
            total_timeout=settings.gemini_total_timeout_seconds,
        )

    @app.get("/health", response_model=HealthResponse, tags=["system"])
    @app.get(f"{settings.api_prefix}/health", response_model=HealthResponse, tags=["system"])
    def health() -> HealthResponse:
        return HealthResponse(time=datetime.now(timezone.utc))

    @app.post(
        f"{settings.api_prefix}/finance/compute",
        response_model=FinanceComputeResponse,
        tags=["finance"],
    )
    def finance_compute(payload: FinanceComputeRequest) -> FinanceComputeResponse:
        """All figures come from pure services; this route performs no arithmetic."""
        return compute_finance(payload)

    @app.get(f"{settings.api_prefix}/finance/extraction-schema", tags=["finance"])
    def extraction_schema() -> dict:
        """Publish the strict schema with high/verify confidence flags for M8."""
        return ExtractionResponse.model_json_schema(mode="serialization")

    @app.post(
        f"{settings.api_prefix}/audit",
        response_model=AuditResponse,
        tags=["audit"],
        dependencies=[Depends(audit_guard)],
    )
    def audit(payload: AuditRequest, request: Request) -> AuditResponse:
        """One merged audit JSON response for Screens 1 and 2."""
        pdf_bytes: bytes | None = None
        if payload.pdf_base64 and settings.is_production:
            raise HTTPException(
                status_code=400,
                detail="Server-side PDF parsing is disabled in production.",
            )
        if payload.pdf_base64:
            try:
                pdf_bytes = base64.b64decode(payload.pdf_base64, validate=True)
            except ValueError as cause:
                raise HTTPException(status_code=400, detail="The PDF payload is not valid base64.") from cause
            if len(pdf_bytes) > settings.max_upload_bytes:
                raise HTTPException(status_code=413, detail="The PDF exceeds the 10 MB limit.")

        if payload.redacted_image_base64:
            try:
                image_bytes = base64.b64decode(payload.redacted_image_base64, validate=True)
            except ValueError as cause:
                raise HTTPException(status_code=400, detail="The image payload is not valid base64.") from cause
            if len(image_bytes) > settings.max_upload_bytes:
                raise HTTPException(status_code=413, detail="The image exceeds the 10 MB limit.")

        identity = client_ip(
            request,
            settings.trust_proxy_headers,
            settings.trusted_proxy_hops,
            settings.trusted_proxy_cidrs,
        )
        budgeted_client = UsageLimitedGeminiClient(
            _gemini_client(),
            ai_limiter,
            identity,
            settings.gemini_ai_limit_per_ip_per_minute,
            settings.gemini_ai_limit_global_per_minute,
        )
        outcome = run_audit(payload, client=budgeted_client, pdf_bytes=pdf_bytes)
        if outcome.telemetry is not None:
            # Privacy-safe by construction: counts, timings and model names
            # only — never document text, quotes, PII or credentials.
            logger.info("audit_telemetry %s", outcome.telemetry.model_dump_json())
        return outcome.response

    @app.get(f"{settings.api_prefix}/data/status", tags=["data"])
    def data_status() -> dict:
        return data_store.data_status().model_dump(mode="json")

    @app.get(f"{settings.api_prefix}/data/schemes", tags=["data"])
    def data_schemes() -> list[dict]:
        return [rule.model_dump(mode="json") for rule in data_store.scheme_rules()]

    @app.post(
        f"{settings.api_prefix}/data/benchmarks",
        tags=["data"],
        dependencies=[Depends(data_write_guard)],
    )
    def add_benchmark(payload: BenchmarkInput) -> dict:
        try:
            return data_store.insert_benchmark(payload).model_dump(mode="json")
        except DataStoreUnavailable as failure:
            raise HTTPException(status_code=503, detail=str(failure)) from failure

    @app.post(
        f"{settings.api_prefix}/data/snapshots",
        tags=["data"],
        dependencies=[Depends(data_write_guard)],
    )
    def add_snapshot(payload: SnapshotInput) -> dict:
        try:
            return data_store.create_snapshot(payload).model_dump(mode="json")
        except (DataStoreUnavailable, ValueError) as failure:
            status = 503 if isinstance(failure, DataStoreUnavailable) else 400
            raise HTTPException(status_code=status, detail=str(failure)) from failure

    @app.delete(
        f"{settings.api_prefix}/data/snapshots/expired",
        tags=["data"],
        dependencies=[Depends(data_write_guard)],
    )
    def remove_expired_snapshots() -> dict:
        try:
            return {"removed": data_store.delete_expired_snapshots()}
        except DataStoreUnavailable as failure:
            raise HTTPException(status_code=503, detail=str(failure)) from failure

    @app.post(
        f"{settings.api_prefix}/audit/confirm",
        response_model=AuditResponse,
        tags=["audit"],
        dependencies=[Depends(audit_guard)],
    )
    def confirm_audit(payload: ConfirmRequest) -> AuditResponse:
        """One-tap confirmation releases math; figures come from Python services."""
        integrity = payload.previous.integrity
        if integrity and integrity.get("state") == "template":
            return payload.previous.model_copy(update={"math_ready": False, "finance": None})
        if integrity:
            confirmed = {key: getattr(payload.fields, key).value
                         for key in ("principal", "emi", "tenure", "advertised_rate", "deductions")}
            integrity = {**integrity, "confirmed": confirmed}
        finance = finance_from_fields(payload.fields, payload.survival, payload.scheme)
        return payload.previous.model_copy(
            update={
                "fields": payload.fields,
                "integrity": integrity,
                "needs_verification": payload.fields.needs_verification,
                "math_ready": payload.fields.math_ready,
                "finance": finance,
            }
        )

    return app


app = create_app()
