/** Pure helpers for the extracted-field review workspace.
 *
 * No financial arithmetic lives here: deductions remain authoritative total
 * values from the backend, and itemisation is only a display mapping.
 */

import { type DeductionBreakdown } from "./receipt";
import type {
  AuditResponse,
  Confidence,
  ExtractedField,
  ExtractedFields,
  SourceType,
} from "./m8-types";
import { FIELD_LABELS, REVIEW_FIELD_NAMES, type ReviewFieldName } from "./review-fields";

export interface DeductionPrefill {
  breakdown: DeductionBreakdown | null;
  /** True when a fee was missing/uncertain or disagrees with the deducted total. */
  ambiguous: boolean;
  reason: string | null;
}

const FEE_KEYS: ReviewFieldName[] = [
  "processing_fee",
  "bundled_insurance",
  "stamp_duty",
  "other_charges",
];

function confidentNumber(field: ExtractedField | undefined): number | null {
  if (!field || field.confidence !== "high" || field.value === null) return null;
  return Number.isFinite(field.value) ? field.value : null;
}

/**
 * Prefill itemisation only when every fee has an unambiguous high-confidence
 * mapping and the specified parts do not exceed the authoritative total.
 * The total itself is never recomputed from the parts, so APR stays correct.
 */
export function deductionPrefill(
  fields: ExtractedFields | undefined,
  totalDeductions: number | null,
): DeductionPrefill {
  if (!fields) {
    return { breakdown: null, ambiguous: true, reason: "No extraction was available." };
  }
  const total = confidentNumber(fields.deductions);
  if (total === null || (totalDeductions !== null && totalDeductions !== total)) {
    return {
      breakdown: null,
      ambiguous: true,
      reason: "The deducted total was not confirmed, so no fee items were prefilled.",
    };
  }
  const parts = FEE_KEYS.map((name) => confidentNumber(fields[name]));
  if (parts.some((part) => part === null)) {
    return {
      breakdown: null,
      ambiguous: true,
      reason: "Some fee items are missing or need verification; none were assumed.",
    };
  }
  const [processingFee, bundledInsurance, stampDuty, other] = parts as number[];
  const additionalGst = fields.deductions.source?.derived_from?.find(item => item.field === "processing_fee_gst")?.value ?? 0;
  const specified = processingFee + additionalGst + bundledInsurance + stampDuty + other;
  if (specified > total) {
    return {
      breakdown: null,
      ambiguous: true,
      reason: "The itemised fees do not reconcile with the deducted total; check the KFS.",
    };
  }
  return {
    breakdown: { processingFee, bundledInsurance, stampDuty, other, ...(additionalGst ? { additionalGst } : {}) },
    ambiguous: false,
    reason: null,
  };
}

export function parseReviewInput(raw: string): number | null {
  const cleaned = raw.replace(/[₹,%,\s]/g, "");
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function hasEditedDraft(field: ExtractedField | undefined, raw: string): boolean {
  const parsed = parseReviewInput(raw);
  return (field?.value ?? null) !== parsed;
}

export function reviewConfidenceLabel(
  field: ExtractedField | undefined,
  confidence: Confidence | undefined = field?.confidence,
): string {
  if (!field || field.value === null) return "Missing";
  return confidence === "verify" ? "Verify" : "Confident";
}

/** Only these three fields can block the deterministic loan math. */
export function unconfirmedRequiredFields(
  fields: ExtractedFields | undefined,
): ReviewFieldName[] {
  if (!fields) return [];
  return (["principal", "emi", "tenure"] as ReviewFieldName[]).filter((name) => {
    const field = fields[name];
    return field?.value === null || field?.value === undefined || field.value <= 0 || field.confidence === "verify";
  });
}

export type CitationTarget = {
  label?: string;
  clauseQuote: string;
  clauseBox?: { page: number; x: number; y: number; width: number; height: number };
  boxSpace?: "pdf_points" | "normalized";
  sourceType?: SourceType;
  citationId?: string;
};

/** Build the existing clause viewer's target from one extracted field's provenance. */
export function citationTargetFromField(
  name: ReviewFieldName,
  field: ExtractedField | undefined,
  fallbackSourceType: SourceType = "pasted_text",
): CitationTarget {
  const source = field?.source;
  const box = source?.box;
  return {
    label: FIELD_LABELS[name],
    clauseQuote: source?.quote ?? "",
    clauseBox: box
      ? { page: box.page, x: box.x, y: box.y, width: box.width, height: box.height }
      : undefined,
    boxSpace: box?.space,
    sourceType: source?.source_type ?? fallbackSourceType,
  };
}

export function formatReviewValue(name: ReviewFieldName, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (name === "advertised_rate") return `${value}%`;
  if (name === "tenure") return `${value} months`;
  return `₹${value.toLocaleString("en-IN")}`;
}

/** Label for one derived-total component. Fee vocabulary comes from the
 * backend DerivedComponent; only presentation lives here. */
export function derivedComponentLabel(field: string): string {
  if (field === "processing_fee_gst") return "GST (18% of processing fee)";
  if (field === "net_disbursement") return "Net disbursed";
  if (field in FIELD_LABELS) return FIELD_LABELS[field as ReviewFieldName];
  return field.replace(/_/g, " ");
}

/** Value formatting for derived components (tenure/months never appear here). */
export function formatComponentValue(field: string, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (field === "advertised_rate") return `${value}%`;
  if (field === "tenure") return `${value} months`;
  return `₹${value.toLocaleString("en-IN")}`;
}

/** A derived source lists the evidence it was calculated from. */
export function derivedComponents(
  source: { derivation?: string; derived_from?: Array<{ field: string; value: number | null; quote: string | null }> | null } | null | undefined,
): Array<{ field: string; value: number | null; quote: string | null }> {
  if (!source || source.derivation !== "derived") return [];
  return (source.derived_from ?? []).filter((c) => c.value !== null);
}

export function draftForField(field: ExtractedField | undefined): string {
  return field?.value === null || field?.value === undefined ? "" : String(field.value);
}

export function allReviewFields(audit: AuditResponse): ReviewFieldName[] {
  return REVIEW_FIELD_NAMES.filter((name) => name in (audit.fields as unknown as Record<string, ExtractedField>));
}
