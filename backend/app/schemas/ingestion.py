"""Strict M8 ingestion, extraction confidence and merged-audit schemas.

No arithmetic is performed here. Document content is always treated as
untrusted data, never as instructions.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, StrictStr, computed_field, field_validator, model_validator

from app.schemas.finance import (
    ConfidenceLevel,
    FinanceComputeResponse,
    SchemeInput,
    StrictModel,
    SurvivalInput,
)

SourceType = Literal["digital_pdf_text", "pasted_text", "redacted_image"]
FlagFamily = Literal["bundled_insurance", "penal_charges", "foreclosure_lockin", "cooling_off"]
CitationId = Literal[
    "kfsValidity",
    "kfsUnstatedCharges",
    "kfsInsurance",
    "digitalLendingCoolingOff",
    "penalCharges",
    "prePaymentCharges",
]
AiStatus = Literal["semantic_complete", "semantic_unavailable", "semantic_failed"]

ALLOWED_CITATIONS: tuple[CitationId, ...] = (
    "kfsValidity",
    "kfsUnstatedCharges",
    "kfsInsurance",
    "digitalLendingCoolingOff",
    "penalCharges",
    "prePaymentCharges",
)


class OcrSpan(StrictModel):
    """A locally OCR'd word/line with a normalized 0-1 image box."""

    model_config = ConfigDict(extra="ignore", strict=True)
    text: Annotated[StrictStr, Field(min_length=1, max_length=200)]
    x: Annotated[StrictFloat, Field(ge=0, le=1)]
    y: Annotated[StrictFloat, Field(ge=0, le=1)]
    width: Annotated[StrictFloat, Field(gt=0, le=1)]
    height: Annotated[StrictFloat, Field(gt=0, le=1)]


class BoundingBox(StrictModel):
    page: Annotated[StrictInt, Field(ge=1)]
    x: Annotated[StrictFloat, Field(ge=0)]
    y: Annotated[StrictFloat, Field(ge=0)]
    width: Annotated[StrictFloat, Field(gt=0)]
    height: Annotated[StrictFloat, Field(gt=0)]
    space: Literal["pdf_points", "normalized"]


class DerivedComponent(StrictModel):
    """One supporting component of a derived (calculated, not quoted) value.

    Component quotes are verbatim document text, exactly like FieldSource.quote.
    """

    field: StrictStr
    value: StrictInt | StrictFloat | None = None
    quote: StrictStr | None = None


class FieldSource(StrictModel):
    source_type: SourceType
    quote: StrictStr | None = None
    page: Annotated[StrictInt, Field(ge=1)] | None = None
    box: BoundingBox | None = None
    coordinate_reliable: StrictBool = False
    # A calculated total (currently only deductions) is never attributed to a
    # misleading verbatim quote: it is labelled derived and lists the fee
    # components it was summed from. Defaults keep every existing payload valid.
    derivation: Literal["verbatim", "derived"] = "verbatim"
    derived_from: list[DerivedComponent] | None = None

    @model_validator(mode="after")
    def derivation_is_consistent(self) -> "FieldSource":
        if self.derivation == "derived":
            if not self.derived_from:
                raise ValueError("A derived source must list its supporting components")
        elif self.derived_from is not None:
            raise ValueError("Only a derived source may list components")
        return self


class ExtractedFieldSchema(StrictModel):
    # Round-tripped from the browser, so computed fields may be present.
    model_config = ConfigDict(extra="ignore", strict=True)
    value: StrictInt | StrictFloat | None = None
    confidence: Literal["high", "verify"]
    source: FieldSource | None = None

    @computed_field
    @property
    def requires_confirmation(self) -> bool:
        return self.confidence == "verify"

    @model_validator(mode="after")
    def missing_values_need_confirmation(self) -> "ExtractedFieldSchema":
        if self.value is None and self.confidence != "verify":
            raise ValueError("A missing extracted value must be marked verify")
        if self.value is not None and isinstance(self.value, (int, float)) and self.value < 0:
            raise ValueError("Money and rate fields cannot be negative")
        return self


class ExtractedFieldsBundle(StrictModel):
    model_config = ConfigDict(extra="ignore", strict=True)
    principal: ExtractedFieldSchema
    emi: ExtractedFieldSchema
    tenure: ExtractedFieldSchema
    deductions: ExtractedFieldSchema
    processing_fee: ExtractedFieldSchema
    bundled_insurance: ExtractedFieldSchema
    stamp_duty: ExtractedFieldSchema
    other_charges: ExtractedFieldSchema
    advertised_rate: ExtractedFieldSchema

    @computed_field
    @property
    def needs_verification(self) -> list[str]:
        return [
            name
            for name in self.model_fields
            if isinstance(getattr(self, name), ExtractedFieldSchema)
            and getattr(self, name).requires_confirmation
        ]

    @computed_field
    @property
    def math_ready(self) -> bool:
        return not self.needs_verification


class SemanticFlagSchema(StrictModel):
    id: StrictStr
    family: FlagFamily
    severity: Literal["amber", "danger"]
    status: Literal["potential", "confirmed"]
    explanation: StrictStr
    clause_quote: Annotated[StrictStr, Field(min_length=1)]
    rupee_impact: Annotated[StrictInt, Field(ge=0)] | None = None
    rupee_impact_label: StrictStr
    citation_id: CitationId
    confidence: Literal["high", "verify"]
    source: FieldSource
    detection: Literal["gemini_semantic", "clause_text_match"]

    @field_validator("citation_id")
    @classmethod
    def known_citation(cls, value: str) -> str:
        if value not in ALLOWED_CITATIONS:
            raise ValueError("Unknown RBI citation id")
        return value


class RuleCheckSchema(StrictModel):
    id: Literal["quote_validity", "cooling_off_disclosure", "unstated_charges"]
    label: StrictStr
    status: Literal["pass", "potential", "confirmed"]
    detail: StrictStr
    citation_id: CitationId
    official_url: StrictStr


class ScrubSummary(StrictModel):
    performed: StrictBool
    categories: list[StrictStr]
    note: StrictStr


class AuditRequest(StrictModel):
    source_label: Annotated[StrictStr, Field(min_length=1, max_length=200)]
    source_type: SourceType
    text: Annotated[StrictStr, Field(min_length=1, max_length=200_000)]
    redacted_image_base64: StrictStr | None = None
    image_mime_type: Literal["image/png", "image/jpeg", "image/webp"] | None = None
    # Optional server-side Tier 1 path. Only fictional/already-sanitized PDFs
    # should be sent here; the browser normally sends scrubbed text instead.
    pdf_base64: StrictStr | None = None
    client_scrub_categories: list[StrictStr] = Field(default_factory=list)
    ocr_spans: list[OcrSpan] = Field(default_factory=list)

    @model_validator(mode="after")
    def image_has_mime(self) -> "AuditRequest":
        if self.redacted_image_base64 and not self.image_mime_type:
            raise ValueError("A redacted image requires its MIME type")
        return self


class AuditResponse(StrictModel):
    integrity: dict | None = None
    model_config = ConfigDict(extra="ignore", strict=True)
    schema_version: StrictStr = "m8-audit-1.0"
    source_label: StrictStr
    source_type: SourceType
    ingestion_tier: Literal["tier1_pymupdf", "tier1_pdfplumber", "tier2_gemini_vision", "text"]
    fields: ExtractedFieldsBundle
    semantic_flags: list[SemanticFlagSchema]
    deterministic_checks: list[RuleCheckSchema]
    flags: list[SemanticFlagSchema]
    needs_verification: list[StrictStr]
    math_ready: StrictBool
    finance: FinanceComputeResponse | None = None
    pii_scrub: ScrubSummary
    raw_upload_deleted: StrictBool = True
    ai_status: AiStatus
    notes: list[StrictStr] = Field(default_factory=list)


class ConfirmRequest(StrictModel):
    previous: AuditResponse
    fields: ExtractedFieldsBundle
    survival: SurvivalInput | None = None
    scheme: SchemeInput | None = None


# ---- Gemini structured-output contract -------------------------------------

class GeminiFieldOutput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    value: StrictInt | StrictFloat | None = None
    confidence: Literal["high", "verify"]
    quote: StrictStr | None = None
    page: Annotated[StrictInt, Field(ge=1)] | None = None


class GeminiBoxOutput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    x: Annotated[StrictFloat, Field(ge=0, le=1)]
    y: Annotated[StrictFloat, Field(ge=0, le=1)]
    width: Annotated[StrictFloat, Field(gt=0, le=1)]
    height: Annotated[StrictFloat, Field(gt=0, le=1)]


class GeminiFlagOutput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    family: FlagFamily
    severity: Literal["amber", "danger"]
    status: Literal["potential", "confirmed"]
    explanation: StrictStr
    clause_quote: Annotated[StrictStr, Field(min_length=1)]
    rupee_impact: Annotated[StrictInt, Field(ge=0)] | None = None
    rupee_impact_label: StrictStr
    citation_id: CitationId
    confidence: Literal["high", "verify"]
    page: Annotated[StrictInt, Field(ge=1)] | None = None
    box: GeminiBoxOutput | None = None


class GeminiAuditOutput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    fields: dict[str, GeminiFieldOutput]
    flags: list[GeminiFlagOutput]

    @field_validator("fields")
    @classmethod
    def only_known_fields(cls, value: dict[str, GeminiFieldOutput]) -> dict[str, GeminiFieldOutput]:
        allowed = {
            "principal", "emi", "tenure", "deductions", "processing_fee",
            "bundled_insurance", "stamp_duty", "other_charges", "advertised_rate",
        }
        unknown = set(value) - allowed
        if unknown:
            raise ValueError(f"Unknown extracted field(s): {sorted(unknown)}")
        return value
