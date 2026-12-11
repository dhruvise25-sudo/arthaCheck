/** Wire types for the M8 merged audit response. Document strings are untrusted. */

export type Confidence = "high" | "verify";
export type SourceType = "digital_pdf_text" | "pasted_text" | "redacted_image";
export type BoundingSpace = "pdf_points" | "normalized";

export interface BoundingBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  space: BoundingSpace;
}

export interface OcrSpan {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DerivedComponent {
  field: string;
  value: number | null;
  quote: string | null;
}

export interface FieldSource {
  source_type: SourceType;
  quote: string | null;
  page: number | null;
  box: BoundingBox | null;
  coordinate_reliable: boolean;
  /** Calculated totals are labelled derived with supporting components. */
  derivation?: "verbatim" | "derived";
  derived_from?: DerivedComponent[] | null;
}

export interface ExtractedField {
  value: number | null;
  confidence: Confidence;
  source: FieldSource | null;
  requires_confirmation: boolean;
}

export interface ExtractedFields {
  principal: ExtractedField;
  emi: ExtractedField;
  tenure: ExtractedField;
  deductions: ExtractedField;
  processing_fee: ExtractedField;
  bundled_insurance: ExtractedField;
  stamp_duty: ExtractedField;
  other_charges: ExtractedField;
  advertised_rate: ExtractedField;
  needs_verification: string[];
  math_ready: boolean;
}

export interface SemanticFlag {
  id: string;
  family: "bundled_insurance" | "penal_charges" | "foreclosure_lockin" | "cooling_off";
  severity: "amber" | "danger";
  status: "potential" | "confirmed";
  explanation: string;
  clause_quote: string;
  rupee_impact: number | null;
  rupee_impact_label: string;
  citation_id: string;
  confidence: Confidence;
  source: FieldSource;
  detection: "gemini_semantic" | "clause_text_match";
}

export interface RuleCheck {
  id: "quote_validity" | "cooling_off_disclosure" | "unstated_charges";
  label: string;
  status: "pass" | "potential" | "confirmed";
  detail: string;
  citation_id: string;
  official_url: string;
  /** Adapted for the existing panel view model in the Screen 1 container. */
  citationId?: string;
}

export interface BackendLoanResult {
  principal: number;
  deductions: number;
  net_cash: number;
  total_payback: number;
  total_interest_and_fees: number;
  true_apr: number | null;
  apr_error: string | null;
  tenure: number;
  emi: number;
  foreclosure_penalty: number;
}

export interface BackendSurvivalResult {
  base_salary: number;
  effective_salary: number;
  salary_delta: number;
  expenses: number;
  existing_emis: number;
  new_emi: number;
  total_emis: number;
  planned_savings: number;
  savings_applied: number;
  include_planned_savings: boolean;
  upi_leakage: number;
  unexpected_expense: number;
  shock_mode: "emergency_5000" | "pay_drop_10";
  shock_buffer: number;
  income_missing: boolean;
  foir: number;
  foir_zone: "safe" | "caution" | "danger";
  foir_status_label: string;
  planned_surplus: number;
  real_world_surplus: number;
  shock_surplus: number;
  has_negative_surplus: boolean;
  shock_bounce_risk: boolean;
  shock_warning: string;
}

export interface BackendSchemeRow {
  scheme_id: string;
  status: string;
  status_label: string;
  reason: string;
  reference_emi: number | null;
  monthly_saving: number | null;
  assumption: string | null;
}

export interface FinanceResponse {
  schema_version: string;
  deterministic: boolean;
  loan: BackendLoanResult;
  survival: BackendSurvivalResult;
  schemes: BackendSchemeRow[] | null;
}

type Evidence = { page: number | null; snippet: string } | null;
export interface IntegrityReport {
  disclosed?: Record<string, number | null>;
  confirmed?: Record<string, number | null> | null;
  state: "template" | "partial" | "complete";
  nominalApr: number | null;
  findings: Array<{
    title: string;
    status: "verified" | "potential_discrepancy" | "insufficient_information" | "not_applicable";
    disclosed: number | null;
    computed: number | null;
    method: string;
    evidence: Evidence;
    question: string | null;
  }>;
  fees: Array<{ category: string; amount: number; treatment: string; tax: number; evidence: Evidence }>;
  exits: Record<string, string | null>;
}

export interface AuditResponse {
  integrity?: IntegrityReport | null;
  schema_version: string;
  source_label: string;
  source_type: SourceType;
  ingestion_tier: string;
  fields: ExtractedFields;
  semantic_flags: SemanticFlag[];
  deterministic_checks: RuleCheck[];
  flags: SemanticFlag[];
  needs_verification: string[];
  math_ready: boolean;
  finance: FinanceResponse | null;
  pii_scrub: { performed: boolean; categories: string[]; note: string };
  raw_upload_deleted: boolean;
  ai_status: "semantic_complete" | "semantic_unavailable" | "semantic_failed";
  notes: string[];
}
