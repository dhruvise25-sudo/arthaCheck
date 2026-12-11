"""Merged audit orchestration: sanitize → extract → deterministic checks →
Gemini semantic audit → strict validation → finance from Python services.

No LLM ever performs arithmetic. Missing values stay null/verify; nothing is
fabricated. Uploaded bytes are held in memory only and never written to disk.
"""

from __future__ import annotations

import base64
import math
import re
import time
from dataclasses import dataclass

from app.schemas.finance import FinanceComputeRequest, FinanceComputeResponse, LoanInput, SchemeInput, SurvivalInput
from app.schemas.ingestion import (
    AuditRequest,
    AuditResponse,
    BoundingBox,
    DerivedComponent,
    ExtractedFieldSchema,
    ExtractedFieldsBundle,
    FieldSource,
    GeminiAuditOutput,
    GeminiBoxOutput,
    OcrSpan,
    GeminiFlagOutput,
    RuleCheckSchema,
    ScrubSummary,
    SemanticFlagSchema,
)
from app.services.finance_service import compute_finance
from app.services.gemini import GeminiClient, GeminiUnavailable
from app.services.ingestion import DocumentExtraction, TextSpan, extract_digital_pdf
from app.services.pii import scrub_pii
from app.services.regulatory import deterministic_checks, deterministic_flags, merge_flags
from app.services.rounding import round_half_up
from app.services.telemetry import PipelineTelemetry

MONEY = re.compile(r"(?:Rs\.?|₹)\s*([\d,]+(?:\.\d+)?)", re.IGNORECASE)
CURRENCY_VALUE = re.compile(r"(?:rs\.?|₹|inr)\s*([\d,]+(?:\.\d+)?)", re.IGNORECASE)
NUMBER_TOKEN = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*(%)?")
PERCENT = re.compile(r"([\d.]+)\s*%")
FIELD_NAMES = (
    "principal", "emi", "tenure", "deductions", "processing_fee",
    "bundled_insurance", "stamp_duty", "other_charges", "advertised_rate",
)


def _normalise_text(value: str) -> str:
    return " ".join(value.replace("\u2019", "'").split()).strip().lower()


_BOX_EPS = 1e-9
_ADDEND_FIELDS = frozenset(
    {"processing_fee", "processing_fee_gst", "bundled_insurance", "stamp_duty", "other_charges"}
)


def _page_count_of(spans: tuple[TextSpan, ...]) -> int | None:
    """Known document length from local extraction, or None when unknown."""
    pages = [span.page for span in spans if span.page and span.page >= 1]
    return max(pages) if pages else None


def _valid_page(page: int | None, page_count: int | None) -> tuple[int | None, int]:
    """Clamp a model/client page number against known metadata.

    Returns (page_or_None, dropped_count). Page numbers below 1 are already
    rejected by the schema; only the upper bound is checked here.
    """
    if page is None:
        return None, 0
    if page_count is not None and page > page_count:
        return None, 1
    return page, 0


def _valid_normalized_box(
    box: GeminiBoxOutput | None, page: int | None, page_count: int | None
) -> tuple[BoundingBox | None, int, int, int | None]:
    """Validate a model-supplied 0-1 image box.

    Returns (box_or_None, boxes_dropped, pages_dropped, valid_page_or_None).
    Invalid geometry is dropped and must never produce a trusted highlight.
    """
    page, pages_dropped = _valid_page(page, page_count)
    if box is None:
        return None, 0, pages_dropped, page
    try:
        x, y, width, height = (float(box.x), float(box.y), float(box.width), float(box.height))
    except (TypeError, ValueError):
        return None, 1, pages_dropped, page
    if (
        not all(math.isfinite(v) for v in (x, y, width, height))
        or width <= 0
        or height <= 0
        or x < 0
        or y < 0
        or x + width > 1.0 + _BOX_EPS
        or y + height > 1.0 + _BOX_EPS
    ):
        return None, 1, pages_dropped, page
    return (
        BoundingBox(page=page or 1, x=x, y=y, width=width, height=height, space="normalized"),
        0,
        pages_dropped,
        page,
    )


def _derived_components_support(value: int | float, components: list[DerivedComponent]) -> bool:
    """A derived total is supported when its evidence reconstructs it.

    Either the fee addends sum to the value, or a principal/net-disbursement
    pair explains it as principal minus net. Anything else is unsupported.
    """
    target = float(value)
    addends = [c for c in components if c.field in _ADDEND_FIELDS and c.value is not None]
    if addends and abs(sum(float(c.value) for c in addends) - target) < 0.011:  # type: ignore[arg-type]
        return True
    by_field = {c.field: c for c in components if c.value is not None}
    principal = by_field.get("principal")
    net = by_field.get("net_disbursement")
    if principal is not None and net is not None:
        try:
            if abs(float(principal.value) - float(net.value) - target) < 0.011:  # type: ignore[arg-type]
                return True
        except (TypeError, ValueError):
            return False
    return False


def _value_supported(value: int | float | None, source: FieldSource | None) -> bool:
    """A shown value is supported by a verbatim quote or by derived evidence."""
    if value is None:
        return True
    if source is None:
        return False
    if source.derivation == "derived":
        return bool(source.derived_from) and _derived_components_support(value, source.derived_from)
    return _grounded_in_quote(value, source.quote)


def find_ocr_box(spans: list[OcrSpan], quote: str) -> BoundingBox | None:
    """Locate a quoted clause in locally OCR'd word boxes (normalized 0-1)."""
    wanted = _normalise_text(quote)
    if not wanted or not spans:
        return None
    # The client sends OCR words in reading order; re-sorting by y scrambles
    # baselines and breaks multi-word clause matching.
    ordered = spans
    joined = _normalise_text(" ".join(span.text for span in ordered))
    index = joined.find(wanted)
    if index < 0:
        return None
    matched: list[OcrSpan] = []
    consumed = 0
    for span in ordered:
        text = _normalise_text(span.text)
        if not text:
            continue
        if consumed + len(text) <= index:
            consumed += len(text) + 1
            continue
        matched.append(span)
        consumed += len(text) + 1
        if consumed >= index + len(wanted):
            break
    if not matched:
        return None
    x = min(span.x for span in matched)
    y = min(span.y for span in matched)
    width = max(span.x + span.width for span in matched) - x
    height = max(span.y + span.height for span in matched) - y
    if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0 and width > 0 and height > 0
            and x + width <= 1.0 + _BOX_EPS and y + height <= 1.0 + _BOX_EPS):
        # Client OCR boxes are schema-bounded, but a union outside the image
        # frame must never become a highlight.
        return None
    return BoundingBox(
        page=1,
        x=x,
        y=y,
        width=width,
        height=height,
        space="normalized",
    )


def _attach_ocr_boxes(
    fields: ExtractedFieldsBundle,
    flags: list[SemanticFlagSchema],
    ocr_spans: list[OcrSpan],
) -> None:
    """Fill scanned-image source boxes from local OCR, never from a guess."""
    if not ocr_spans:
        return
    sources = [
        getattr(fields, name).source
        for name in fields.model_fields
        if isinstance(getattr(fields, name), ExtractedFieldSchema)
    ] + [flag.source for flag in flags]
    for source in sources:
        if source is None or source.source_type != "redacted_image" or source.box is not None:
            continue
        if not source.quote:
            continue
        box = find_ocr_box(ocr_spans, source.quote)
        if box is not None:
            source.box = box
            source.coordinate_reliable = True


@dataclass(frozen=True)
class AuditOutcome:
    response: AuditResponse
    failure_reason: str | None
    telemetry: PipelineTelemetry | None = None


def _line_for(pattern: re.Pattern[str], text: str) -> str | None:
    for line in text.splitlines():
        if pattern.search(line):
            return line.strip()
    return None


def _amount(line: str | None, pattern: re.Pattern[str] = MONEY) -> int | None:
    if not line:
        return None
    match = pattern.search(line)
    if not match:
        return None
    try:
        return round_half_up(float(match.group(1).replace(",", "")))
    except ValueError:
        return None


def _labelled_value(
    text: str,
    label: str,
    value_pattern: re.Pattern[str] = MONEY,
) -> tuple[str | None, int | float | None]:
    """Read the first value tied to a label on its own line.

    Accepts common currency notations (Rs, ₹, INR or a bare figure), skips
    percentages shown in a label's parenthetical, and never crosses into the
    following labelled row. Paise are preserved instead of being rounded away.
    """
    for label_match in re.finditer(label, text, re.IGNORECASE):
        line_end = text.find("\n", label_match.end())
        if line_end < 0:
            line_end = len(text)
        tail = text[label_match.end():line_end]
        if value_pattern is MONEY:
            found = CURRENCY_VALUE.search(tail)
            if found is None:
                candidates = [m for m in NUMBER_TOKEN.finditer(tail) if not m.group(2)]
                first = candidates[0] if candidates else None
                if first is not None:
                    nonzero = next(
                        (m for m in candidates if float(m.group(1).replace(",", "")) > 0),
                        None,
                    )
                    found = nonzero or first
        else:
            found = value_pattern.search(tail)
        if found is None:
            continue
        raw = found.group(1).replace(",", "")
        try:
            number = float(raw)
        except ValueError:
            continue
        value: int | float = number if "." in raw else int(number)
        end = line_end if label.startswith("processing ") else label_match.end() + found.end()
        quote = " ".join(text[label_match.start():end].split())
        return quote, value
    return None, None


def _source(
    quote: str | None,
    page: int | None,
    spans: tuple[TextSpan, ...],
    source_type: str,
    page_count: int | None = None,
) -> FieldSource:
    from app.services.ingestion import find_quote_source

    page, _ = _valid_page(page, page_count)
    if quote and spans:
        located = find_quote_source(spans, quote)
        if located.box is not None:
            return located
    return FieldSource(
        source_type=source_type,  # type: ignore[arg-type]
        quote=quote,
        page=page,
        coordinate_reliable=False,
    )


def _deduction_components(
    processing: int | float | None,
    processing_quote: str | None,
    insurance: int | float | None,
    insurance_quote: str | None,
    stamp: int | float | None,
    stamp_quote: str | None,
    other: int | float | None,
    other_quote: str | None,
    text: str = "",
    principal: float | None = None,
) -> tuple[list[DerivedComponent], int | float]:
    """Fee evidence plus their GST-inclusive sum. Zero rows are evidence too."""
    from app.services.integrity import tax

    components: list[DerivedComponent] = []
    if processing is not None:
        components.append(DerivedComponent(field="processing_fee", value=processing, quote=processing_quote))
        gst_quote, separate = _labelled_value(text, r"gst on (?:the )?processing fee")
        gst = tax(processing_quote, processing, principal, separate)[1] / 100
        if gst:
            components.append(DerivedComponent(field="processing_fee_gst", value=gst, quote=gst_quote))
    if insurance is not None:
        components.append(DerivedComponent(field="bundled_insurance", value=insurance, quote=insurance_quote))
    if stamp is not None:
        components.append(DerivedComponent(field="stamp_duty", value=stamp, quote=stamp_quote))
    if other is not None:
        components.append(DerivedComponent(field="other_charges", value=other, quote=other_quote))
    total = sum(float(c.value) for c in components if c.value is not None)
    return components, round(total, 2)


def _deductions_source(
    value: int | float | None,
    text: str,
    components: list[DerivedComponent],
    spans: tuple[TextSpan, ...],
    source_type: str,
    page_count: int | None = None,
) -> FieldSource:
    """Attribute a deductions total honestly: a matching total line is quoted
    verbatim; otherwise the total is labelled derived with its fee evidence.
    A calculated figure is never attributed to a single misleading fee quote.
    """
    if value is None:
        return _source(None, None, spans, source_type, page_count)
    for line in text.splitlines():
        if re.search(r"deduction|fees and charges", line, re.IGNORECASE) and _grounded_in_quote(value, line):
            stripped = line.strip()
            if spans:
                from app.services.ingestion import find_quote_source

                located = find_quote_source(spans, stripped)
                if located.box is not None:
                    return located
            return FieldSource(
                source_type=source_type,  # type: ignore[arg-type]
                quote=stripped,
                coordinate_reliable=False,
            )
    if components and _derived_components_support(value, components):
        return FieldSource(
            source_type=source_type,  # type: ignore[arg-type]
            quote=None,
            page=None,
            box=None,
            coordinate_reliable=False,
            derivation="derived",
            derived_from=components,
        )
    first_quote = next((c.quote for c in components if c.quote), None)
    return FieldSource(
        source_type=source_type,  # type: ignore[arg-type]
        quote=first_quote,
        coordinate_reliable=False,
    )


def _field(
    value: int | float | None,
    quote: str | None,
    page: int | None,
    spans: tuple[TextSpan, ...],
    source_type: str,
    confidence: str = "verify",
    page_count: int | None = None,
) -> ExtractedFieldSchema:
    if value is None:
        confidence = "verify"
    return ExtractedFieldSchema(
        value=value,
        confidence=confidence,  # type: ignore[arg-type]
        source=_source(quote, page, spans, source_type, page_count),
    )


def _align_fee_rows(text: str) -> str:
    """Pair a vertically stacked fee column only when every label has one amount."""
    lines = text.splitlines()
    rows = []
    for i, line in enumerate(lines):
        if "upfront deductions from disbursal" not in line.lower():
            continue
        labels = []
        for label in lines[i + 1:]:
            if not label.strip().startswith("•"):
                break
            labels.append(label.strip())
        start = i + 1 + len(labels)
        amounts = []
        for value in lines[start:]:
            if not MONEY.fullmatch(value.strip()):
                break
            amounts.append(value.strip())
        if labels and len(labels) == len(amounts):
            rows.extend(f"{label} | {value}" for label, value in zip(labels, amounts))
            break
    return "\n".join([*rows, text])


def _deterministic_fields(
    text: str,
    spans: tuple[TextSpan, ...],
    source_type: str,
) -> ExtractedFieldsBundle:
    high = "high" if source_type == "digital_pdf_text" and spans else "verify"
    principal_quote, principal = _labelled_value(text, r"(?:sanctioned amount|loan amount)")
    emi_quote, emi = _labelled_value(text, r"(?:monthly emi|\bemi\b)")
    tenure_quote, tenure = _labelled_value(
        text, r"(?:tenor|tenure)", re.compile(r"(\d+)\s*months?", re.I)
    )
    text = _align_fee_rows(text)
    processing_quote, processing = _labelled_value(text, r"processing (?:& admin )?fee")
    insurance_quote, insurance = _labelled_value(text, r"insurance")
    stamp_quote, stamp = _labelled_value(text, r"(?:stamp duty|documentation)")
    other_quote, other = _labelled_value(text, r"(?:other charges|other fees|technical valuation, legal & cersai charges)")
    rate_quote, advertised = _labelled_value(text, r"(?:rate of interest|interest rate)", PERCENT)

    page_count = _page_count_of(spans)

    deductions = None
    deduction_components: list[DerivedComponent] = []
    if any(value is not None for value in (processing, insurance, stamp, other)):
        deduction_components, fee_total = _deduction_components(
            processing, processing_quote, insurance, insurance_quote,
            stamp, stamp_quote, other, other_quote, text, principal,
        )
        deductions = fee_total

    return ExtractedFieldsBundle(
        principal=_field(principal, principal_quote, None, spans, source_type, high, page_count),
        emi=_field(emi, emi_quote, None, spans, source_type, high, page_count),
        tenure=_field(tenure, tenure_quote, None, spans, source_type, high, page_count),
        deductions=ExtractedFieldSchema(
            value=deductions,
            confidence="verify" if deductions is None else high,  # type: ignore[arg-type]
            source=_deductions_source(
                deductions, text, deduction_components, spans, source_type, page_count
            ),
        ),
        processing_fee=_field(processing, processing_quote, None, spans, source_type, high, page_count),
        bundled_insurance=_field(insurance, insurance_quote, None, spans, source_type, high, page_count),
        stamp_duty=_field(stamp, stamp_quote, None, spans, source_type, high, page_count),
        other_charges=_field(other, other_quote, None, spans, source_type, high, page_count),
        advertised_rate=_field(advertised, rate_quote, None, spans, source_type, page_count=page_count),
    )


def _grounded_in_quote(value: int | float | None, quote: str | None) -> bool:
    """A number is trustworthy only if its own cited text contains that number.

    Formatting varies (1,00,000 / 100000.00 / 15.00%), so compare numeric tokens
    rather than raw strings. Derived or combined figures fail this check.
    """
    if value is None:
        return True
    if not quote:
        return False
    tokens = (float(token.replace(",", "")) for token in re.findall(r"\d[\d,]*(?:\.\d+)?", quote))
    return any(abs(token - float(value)) < 0.011 for token in tokens)


def _merge_gemini_fields(
    base: ExtractedFieldsBundle,
    ai: GeminiAuditOutput | None,
    spans: tuple[TextSpan, ...],
    source_type: str,
    page_count: int | None = None,
) -> tuple[ExtractedFieldsBundle, list[str], int]:
    """Merge one AI response over deterministic fields.

    Returns (bundle, rejected_unsupported_values, invalid_pages_dropped).
    A missing or ungrounded AI figure is never shown as confidently
    extracted; a locally supported figure may stand in, but still needs a
    tap before it is treated as confirmed. Derivation evidence survives the
    stand-in path instead of being flattened to a bare value.
    """
    if ai is None:
        return base, [], 0
    if page_count is None:
        page_count = _page_count_of(spans)
    updates: dict[str, ExtractedFieldSchema] = {}
    rejected: list[str] = []
    pages_dropped = 0
    for name, output in ai.fields.items():
        quote = output.quote
        confidence = output.confidence
        valid_page, dropped = _valid_page(output.page, page_count)
        pages_dropped += dropped
        if source_type == "digital_pdf_text" and spans and not quote:
            confidence = "verify"  # no source quote → cannot be high confidence
        if output.value is None or not _grounded_in_quote(output.value, quote):
            if output.value is not None:
                # A proposed-but-ungrounded figure is dropped and counted; a
                # plain missing value is tracked as missing, not rejected.
                rejected.append(name)
            # A missing or ungrounded figure is never shown as confidently
            # extracted. A locally supported figure may stand in, but still
            # needs a tap before it is treated as confirmed.
            local = getattr(base, name, None)
            local_source = local.source if local is not None else None
            if (
                local is not None
                and local.value is not None
                and _value_supported(local.value, local_source)
            ):
                updates[name] = local.model_copy(
                    update={
                        "confidence": "verify",
                        "source": (
                            local_source.model_copy(update={"page": valid_page})
                            if local_source is not None
                            else _source(None, valid_page, spans, source_type, page_count)
                        ),
                    }
                )
            else:
                updates[name] = _field(None, quote, valid_page, spans, source_type, "verify", page_count)
            continue
        updates[name] = _field(output.value, quote, valid_page, spans, source_type, confidence, page_count)
    return base.model_copy(update=updates), rejected, pages_dropped


def _reconcile_deductions(
    fields: ExtractedFieldsBundle,
    text: str,
    spans: tuple[TextSpan, ...] = (),
    source_type: str = "pasted_text",
) -> ExtractedFieldsBundle:
    """Reconcile deductions against disclosed fee line items and net disbursement.

    Deductions must equal the sum of disclosed one-time charges (processing fee +
    GST, insurance, stamp duty, other charges) and, when net disbursement is
    disclosed, principal minus net disbursement. A contradictory figure is never
    marked confident: it is replaced with the reconciled total and flagged for
    user confirmation so the math can never be built on a mismatched figure.
    The source is rebuilt at the same time: a matching total line is quoted
    verbatim, otherwise the total is labelled derived with its fee evidence —
    a stale quote from a contradicted figure is never kept.
    """
    page_count = _page_count_of(spans)
    proc = fields.processing_fee.value
    disclosed_quote, disclosed = _labelled_value(text, r"fees and charges\s*\(INR\)")
    if disclosed is None:
        disclosed_quote, disclosed = _labelled_value(text, r"total (?:upfront )?(?:deductions|charges|fees)")
    if disclosed is not None:
        return fields.model_copy(update={"deductions": fields.deductions.model_copy(update={
            "value": disclosed, "confidence": "verify",
            "source": _source(disclosed_quote, None, spans, source_type),
        })})
    if proc is None:
        return fields  # cannot build the disclosed-fee total
    fee_components, expected_from_fees = _deduction_components(
        proc,
        fields.processing_fee.source.quote if fields.processing_fee.source else None,
        fields.bundled_insurance.value,
        fields.bundled_insurance.source.quote if fields.bundled_insurance.source else None,
        fields.stamp_duty.value,
        fields.stamp_duty.source.quote if fields.stamp_duty.source else None,
        fields.other_charges.value,
        fields.other_charges.source.quote if fields.other_charges.source else None,
        text, fields.principal.value,
    )

    expected_from_net = None
    net_components: list[DerivedComponent] = []
    principal = fields.principal.value
    if principal is not None:
        net_quote, net_disb = _labelled_value(text, r"net disburs(?:ed|al|ment)")
        if net_disb is not None:
            expected_from_net = principal - net_disb
            net_components = [
                DerivedComponent(
                    field="principal",
                    value=principal,
                    quote=fields.principal.source.quote if fields.principal.source else None,
                ),
                DerivedComponent(field="net_disbursement", value=net_disb, quote=net_quote),
            ]

    if expected_from_net is not None and expected_from_net >= 0 and abs(expected_from_net - expected_from_fees) >= .011:
        return fields.model_copy(update={"deductions": fields.deductions.model_copy(update={
            "value": round(expected_from_net, 2), "confidence": "verify",
            "source": _deductions_source(expected_from_net, text, net_components, spans, source_type, page_count),
        })})
    candidates = [c for c in (expected_from_fees, expected_from_net) if c is not None]
    if not candidates:
        return fields  # nothing authoritative to reconcile against

    current = fields.deductions.value
    current_source = fields.deductions.source
    if current is not None and any(abs(current - c) < 0.011 for c in candidates):
        # Consistent value, but the inherited source may still misattribute it
        # (e.g. a contradicted AI quote kept by the merge). Rebuild honestly.
        if _value_supported(current, current_source):
            return fields  # consistent with disclosed fees or net disbursement
        if abs(current - expected_from_fees) < 0.011:
            evidence: list[DerivedComponent] = fee_components
        else:
            evidence = net_components
        return fields.model_copy(
            update={
                "deductions": fields.deductions.model_copy(
                    update={
                        "confidence": "verify",
                        "source": _deductions_source(
                            current, text, evidence, spans, source_type, page_count
                        ),
                    }
                )
            }
        )

    # Contradictory or missing: use the disclosed-fee total and require confirmation.
    return fields.model_copy(
        update={
            "deductions": fields.deductions.model_copy(
                update={
                    "value": expected_from_fees,
                    "confidence": "verify",
                    "source": _deductions_source(
                        expected_from_fees, text, fee_components, spans, source_type, page_count
                    ),
                }
            )
        }
    )


def _validated_impact(impact: int | None, quote: str) -> tuple[int | None, str]:
    if impact is None:
        return None, "verify from KFS"
    formatted = f"₹{impact:,}"
    if formatted not in quote and str(impact) not in quote.replace(",", ""):
        return None, "verify from KFS — quoted figure did not match"
    return impact, f"{formatted} quoted impact"


def _semantic_flags(
    ai: GeminiAuditOutput | None,
    spans: tuple[TextSpan, ...],
    source_type: str,
    page_count: int | None = None,
) -> tuple[list[SemanticFlagSchema], int, int]:
    """Build semantic flags. Returns (flags, invalid_boxes_dropped, invalid_pages_dropped).

    A model-supplied box that fails geometry validation is dropped and never
    becomes a highlight; only coordinates matched to local text stay reliable.
    """
    if ai is None:
        return [], 0, 0
    if page_count is None:
        page_count = _page_count_of(spans)
    flags: list[SemanticFlagSchema] = []
    boxes_dropped = 0
    pages_dropped = 0
    for index, item in enumerate(ai.flags):
        impact, impact_label = _validated_impact(item.rupee_impact, item.clause_quote)
        box: BoundingBox | None = None
        from_spans = False
        located = _source(item.clause_quote, item.page, spans, source_type, page_count)
        if located.box is not None:
            box = located.box
            from_spans = True
        elif item.box is not None:
            validated, box_dropped, page_dropped, valid_page = _valid_normalized_box(
                item.box, item.page, page_count
            )
            boxes_dropped += box_dropped
            pages_dropped += page_dropped
            if validated is not None:
                box = validated
        else:
            # No span match and no model box: _source already clamped the page
            # silently, so count the drop here from the visible difference.
            if item.page is not None and located.page is None:
                pages_dropped += 1
        flags.append(
            SemanticFlagSchema(
                id=f"semantic-{item.family}-{index + 1}",
                family=item.family,
                severity=item.severity,
                # LLM findings are prompts to verify, never legal conclusions.
                status="potential",
                explanation=f"Semantic review: {item.explanation}",
                clause_quote=item.clause_quote,
                rupee_impact=impact,
                rupee_impact_label=impact_label,
                citation_id=item.citation_id,
                confidence=item.confidence,
                source=FieldSource(
                    source_type=source_type,
                    quote=item.clause_quote,
                    page=located.page,
                    box=box,
                    # Only PDF text coordinates are reliable; image boxes are approximate.
                    coordinate_reliable=from_spans,
                ),
                detection="gemini_semantic",
            )
        )
    return flags, boxes_dropped, pages_dropped


def finance_from_fields(
    fields: ExtractedFieldsBundle,
    survival: SurvivalInput | None,
    scheme: SchemeInput | None,
) -> FinanceComputeResponse | None:
    principal = fields.principal.value
    emi = fields.emi.value
    tenure = fields.tenure.value
    deductions = fields.deductions.value
    if not all(isinstance(value, (int, float)) for value in (principal, emi, tenure, deductions)):
        return None
    if principal <= 0 or emi <= 0 or tenure <= 0 or deductions < 0:  # type: ignore[operator]
        return None

    default_survival = SurvivalInput(
        salary=0,
        expenses=0,
        existing_emis=0,
        new_emi=round_half_up(emi),  # type: ignore[arg-type]
        planned_savings=0,
        include_planned_savings=False,
    )
    request = FinanceComputeRequest(
        loan=LoanInput(
            principal=int(principal),  # type: ignore[arg-type]
            emi=round_half_up(emi),  # type: ignore[arg-type]
            tenure=int(tenure),  # type: ignore[arg-type]
            deductions=int(deductions),  # type: ignore[arg-type]
        ),
        survival=survival or default_survival,
        scheme=scheme,
    )
    finance = compute_finance(request)
    if scheme is not None and scheme.apr is None and finance.loan.true_apr is not None:
        request = request.model_copy(update={"scheme": scheme.model_copy(update={"apr": finance.loan.true_apr})})
        finance = compute_finance(request)
    return finance


def run_audit(
    request: AuditRequest,
    *,
    client: GeminiClient,
    pdf_bytes: bytes | None = None,
    survival: SurvivalInput | None = None,
    scheme: SchemeInput | None = None,
) -> AuditOutcome:
    """Build the merged audit response. Caller supplies the Gemini client."""
    t_overall = time.perf_counter()
    scrubbing = scrub_pii(request.text)
    t_scrub = time.perf_counter()
    spans: tuple[TextSpan, ...] = ()
    extraction: DocumentExtraction | None = None
    source_type = request.source_type

    if pdf_bytes is not None:
        try:
            extraction = extract_digital_pdf(pdf_bytes)
            spans = extraction.spans
            source_type = "digital_pdf_text"
        except Exception:  # noqa: BLE001 - keep the sanitized text path usable
            extraction = None
    t_extract = time.perf_counter()

    image_bytes: bytes | None = None
    if request.redacted_image_base64:
        try:
            image_bytes = base64.b64decode(request.redacted_image_base64, validate=True)
        except ValueError:
            image_bytes = None
            source_type = "pasted_text"

    page_count = _page_count_of(spans) or (1 if source_type == "redacted_image" else None)

    if extraction and not scrubbing.text.strip():
        scrubbing = scrub_pii(extraction.text)
    fields = _deterministic_fields(scrubbing.text, spans, source_type)
    checks: list[RuleCheckSchema] = deterministic_checks(scrubbing.text)
    text_for_flags = scrub_pii(extraction.text).text if extraction else scrubbing.text
    deterministic = deterministic_flags(
        text_for_flags,
        spans,
        principal=int(fields.principal.value or 0),
        emi=int(fields.emi.value or 0),
        source_type=source_type,
    )
    t_deterministic = time.perf_counter()

    ai: GeminiAuditOutput | None = None
    ai_status = "semantic_unavailable"
    notes: list[str] = []
    t_ai = t_deterministic
    if client.configured():
        try:
            ai = client.generate_audit(
                text_for_flags,
                image_bytes,
                request.image_mime_type if image_bytes else None,
            )
            ai_status = "semantic_complete"
        except GeminiUnavailable as failure:
            if failure.reason == "usage_limited":
                ai_status = "semantic_unavailable"
                notes.append("AI usage limit reached; deterministic checks still ran.")
            else:
                ai_status = "semantic_failed"
                notes.append(f"Semantic audit unavailable: {failure.reason}. Deterministic checks still ran.")
        t_ai = time.perf_counter()
    else:
        notes.append("GEMINI_API_KEY is not configured; no semantic result was generated or simulated.")

    pre_merge_deductions = fields.deductions.value
    fields, merge_rejected, merge_pages_dropped = _merge_gemini_fields(
        fields, ai, spans, source_type, page_count
    )
    fields = _reconcile_deductions(fields, scrubbing.text, spans, source_type)
    rejected = list(merge_rejected)
    if (
        ai is not None
        and pre_merge_deductions is not None
        and fields.deductions.value is not None
        and abs(float(pre_merge_deductions) - float(fields.deductions.value)) >= 0.011
    ):
        # A contradicted merged total was replaced by the reconciled total.
        rejected.append("deductions")
    semantic, semantic_boxes_dropped, semantic_pages_dropped = _semantic_flags(
        ai, spans, source_type, page_count
    )
    flags = merge_flags(deterministic, semantic)
    _attach_ocr_boxes(fields, flags, request.ocr_spans)
    t_merge = time.perf_counter()

    finance = finance_from_fields(fields, survival, scheme) if fields.math_ready else None
    categories = list(dict.fromkeys([*scrubbing.categories, *request.client_scrub_categories]))
    if extraction:
        categories = list(dict.fromkeys([*categories, *extraction.scrub_categories]))

    tier = (
        "tier2_gemini_vision"
        if source_type == "redacted_image"
        else "tier1_pymupdf"
        if extraction and extraction.tier == "tier1_pymupdf"
        else "tier1_pdfplumber"
        if extraction
        else "text"
    )

    from app.services.integrity import inspect_offer
    integrity = inspect_offer(scrubbing.text, fields, spans, _labelled_value, PERCENT)
    response = AuditResponse(
        integrity=integrity,
        source_label=request.source_label,
        source_type=source_type,
        ingestion_tier=tier,  # type: ignore[arg-type]
        fields=fields,
        semantic_flags=semantic,
        deterministic_checks=checks,
        flags=flags,
        needs_verification=fields.needs_verification,
        math_ready=fields.math_ready,
        finance=finance,
        pii_scrub=ScrubSummary(
            performed=True,
            categories=categories,
            note="A regex PII pass ran locally in the browser and again on the server before any AI request.",
        ),
        ai_status=ai_status,  # type: ignore[arg-type]
        notes=notes,
    )
    inference = getattr(client, "last_telemetry", None)
    if ai is not None and inference is not None:
        # Missing means absent or explicitly null — either way the pipeline
        # ran without an AI figure for that field.
        inference.missing_ai_fields = [
            name
            for name in FIELD_NAMES
            if name not in ai.fields or ai.fields[name].value is None
        ]
    telemetry = PipelineTelemetry(
        scrub_ms=(t_scrub - t_overall) * 1000,
        extract_ms=(t_extract - t_scrub) * 1000,
        deterministic_ms=(t_deterministic - t_extract) * 1000,
        ai_ms=(t_ai - t_deterministic) * 1000,
        merge_ms=(t_merge - t_ai) * 1000,
        ai_status=ai_status,
        page_count=page_count,
        missing_ai_fields=list(inference.missing_ai_fields) if inference is not None else [],
        rejected_unsupported_values=rejected,
        invalid_pages_dropped=merge_pages_dropped + semantic_pages_dropped,
        invalid_boxes_dropped=semantic_boxes_dropped,
        inference=inference,
    )
    return AuditOutcome(response, None if ai_status == "semantic_complete" else ai_status, telemetry)
