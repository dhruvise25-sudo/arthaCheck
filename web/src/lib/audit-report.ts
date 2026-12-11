/**
 * Downloadable audit summary (.txt). Pure and deterministic: the same input
 * always renders the same text, with no network calls and no AI involvement.
 *
 * Privacy: the input type cannot carry salary, expenses, raw uploads, images
 * or credentials — only extracted figures, short cited quotes (scrubbed again
 * here as defence in depth), calculated totals and lender questions. Unknown
 * values are labelled, never guessed.
 */

import { RBI_CITATIONS } from "./rbi-citations";
import { formatINR } from "./math";

import { derivedComponentLabel, derivedComponents, formatComponentValue } from "./field-review";
import { FIELD_LABELS, type ReviewFieldName } from "./review-fields";
import { scrubPii } from "./pii-scrubber";
import type { ExtractedFields, SemanticFlag } from "./m8-types";
import type { LenderQuestion } from "./negotiation";

export type ValueState = "verified" | "unverified" | "missing" | "calculated" | "derived";

export interface ReportFigure {
  label: string;
  text: string;
  state: ValueState;
  detail?: string;
}

export interface ReportFinding {
  family: string;
  severity: string;
  status: "potential" | "confirmed";
  title: string;
  explanation: string;
  rupeeImpact: string | null;
  citation: string;
  quote: string | null;
}

export interface AuditReportInput {
  sourceLabel: string;
  generatedAt: string;
  fields: ExtractedFields | null;
  fallbackFigures: {
    principal: number | null;
    emi: number | null;
    tenure: number | null;
    deductions: number | null;
  } | null;
  apr: number | null;
  netCash: number | null;
  totalInterestAndFees: number | null;
  flags: SemanticFlag[];
  questions: LenderQuestion[];
  aiStatus?: string;
}

const FAMILY_LABELS: Record<string, string> = {
  bundled_insurance: "Bundled insurance",
  penal_charges: "Penal charges",
  foreclosure_lockin: "Foreclosure / lock-in",
  cooling_off: "Cooling-off exit",
  upfront_fees: "Upfront fees",
};

const FIGURE_ORDER: ReviewFieldName[] = [
  "principal",
  "emi",
  "tenure",
  "deductions",
  "advertised_rate",
];

const FEE_ORDER: ReviewFieldName[] = [
  "processing_fee",
  "bundled_insurance",
  "stamp_duty",
  "other_charges",
];

function money(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  return formatINR(value);
}

function stateTag(state: ValueState): string {
  switch (state) {
    case "verified":
      return "Verified";
    case "unverified":
      return "Needs verification";
    case "missing":
      return "Missing";
    case "calculated":
      return "Calculated";
    case "derived":
      return "Derived total";
  }
}

function figureLine(label: string, text: string | null, state: ValueState, detail?: string): string {
  const shown = text ?? "Not found in the offer";
  const suffix = detail ? ` — ${detail}` : "";
  return `- ${label}: ${shown} [${stateTag(state)}]${suffix}`;
}

function stripSemanticPrefix(explanation: string): string {
  return explanation.replace(/^Semantic review:\s*/i, "").trim();
}

function citationRef(citationId: string): string {
  const citation = (RBI_CITATIONS as Record<string, { documentTitle: string; referenceNumber: string } | undefined>)[citationId];
  if (!citation) return "RBI borrower-protection rule";
  return `${citation.documentTitle} (${citation.referenceNumber})`;
}

export function buildReportFigures(fields: ExtractedFields | null): ReportFigure[] {
  return FIGURE_ORDER.map((name) => {
    const field = fields?.[name];
    const label = FIELD_LABELS[name];
    if (!field || field.value === null) {
      return { label, text: "Not found in the offer", state: "missing" as ValueState };
    }
    const text =
      name === "advertised_rate"
        ? `${field.value}% p.a.`
        : name === "tenure"
          ? `${field.value} months`
          : (money(field.value) ?? "Not found in the offer");
    if (name === "deductions") {
      const components = derivedComponents(field.source);
      if (components.length > 0) {
        return {
          label,
          text: text,
          state: "derived",
          detail: `from: ${components
            .map((c) => `${derivedComponentLabel(c.field)} ${formatComponentValue(c.field, c.value)}`)
            .join("; ")}`,
        };
      }
    }
    return { label, text, state: field.confidence === "high" ? "verified" : "unverified" };
  });
}

export function buildReportFees(fields: ExtractedFields | null): ReportFigure[] {
  const rows: ReportFigure[] = FEE_ORDER.map((name) => {
    const field = fields?.[name];
    if (!field || field.value === null) {
      return { label: FIELD_LABELS[name], text: "Not found in the offer", state: "missing" as ValueState };
    }
    return {
      label: FIELD_LABELS[name],
      text: money(field.value) ?? "Not found in the offer",
      state: field.confidence === "high" ? "verified" : "unverified",
    };
  });
  const tax = fields?.deductions.source?.derived_from?.find(item => item.field === "processing_fee_gst");
  if (tax?.value != null) {
    rows.splice(1, 0, { label: "GST (18% of processing fee)", text: money(tax.value) ?? "—", state: "calculated" });
  }
  return rows;
}

export function buildReportFindings(flags: SemanticFlag[]): ReportFinding[] {
  return flags.map((flag) => ({
    family: FAMILY_LABELS[flag.family] ?? flag.family,
    severity: flag.severity,
    status: flag.status,
    title: flag.family,
    explanation: stripSemanticPrefix(flag.explanation),
    rupeeImpact: flag.rupee_impact !== null && Number.isFinite(flag.rupee_impact) ? `about ${formatINR(flag.rupee_impact)}` : null,
    citation: citationRef(flag.citation_id),
    quote: flag.clause_quote ? scrubPii(flag.clause_quote).text : null,
  }));
}

function section(title: string, lines: string[]): string {
  return [`${title}`, ...lines].join("\n");
}

export function buildAuditReportText(input: AuditReportInput): string {
  const figures =
    input.fields !== null
      ? buildReportFigures(input.fields)
      : ["principal", "emi", "tenure", "deductions"].map((key) => {
          const value = input.fallbackFigures?.[key as keyof NonNullable<AuditReportInput["fallbackFigures"]>] ?? null;
          const label =
            key === "principal"
              ? "Sanctioned amount"
              : key === "emi"
                ? "Monthly EMI"
                : key === "tenure"
                  ? "Tenure"
                  : "Upfront deductions";
          const text =
            value === null
              ? "Not found in the offer"
              : key === "tenure"
                ? `${value} months`
                : (money(value) ?? "Not found in the offer");
          return { label, text, state: (value === null ? "missing" : "unverified") as ValueState, detail: undefined as string | undefined };
        });
  const calcLines = [
    `- True APR: ${input.apr !== null && Number.isFinite(input.apr) ? `${input.apr.toFixed(1)}%` : "Not calculated — figures missing"}`,
    `- Cash in hand: ${money(input.netCash) ?? "Not calculated — figures missing"}`,
    `- Total interest and fees: ${money(input.totalInterestAndFees) ?? "Not calculated — figures missing"}`,
  ];
  const feeLines =
    input.fields !== null
      ? buildReportFees(input.fields).map((row) =>
          figureLine(row.label, row.text === "Not found in the offer" ? null : row.text, row.state),
        )
      : ["- Fee itemisation needs the Screen 1 audit — only the deducted total above was carried over."];
  const findings = buildReportFindings(input.flags);
  const findingLines =
    findings.length === 0
      ? ["No red-flag findings in this audit. The checks above still deserve a careful read before signing."]
      : findings.flatMap((finding) => {
          const head = `- [${finding.status === "confirmed" ? "Confirmed" : "To verify"}] ${finding.family} (${finding.severity}): ${finding.explanation}`;
          const impact = finding.rupeeImpact !== null ? `  Impact: ${finding.rupeeImpact}.` : null;
          const quote = finding.quote ? `  KFS quote: "${finding.quote}"` : null;
          return [head, `  RBI: ${finding.citation}.`, ...(impact ? [impact] : []), ...(quote ? [quote] : [])];
        });
  const questionLines =
    input.questions.length === 0
      ? ["No lender questions — nothing in this offer triggered a follow-up."]
      : input.questions.map(
          (item, index) =>
            `${index + 1}. [${item.family === "upfront_fees" ? "Figure on record" : item.status === "confirmed" ? "Confirmed" : "To verify"}] ${item.question}`,
        );

  return [
    "ArthaCheck loan audit summary",
    "Simulation only — not financial advice, not an offer, not an approval.",
    `Source: ${input.sourceLabel}`,
    `Generated: ${input.generatedAt}`,
    "Privacy: no salary, identifiers, raw documents or credentials are included.",
    "",
    section(
      "LOAN FIGURES (Verified = confirmed by you or high-confidence extraction)",
      figures.map((row) =>
        figureLine(row.label, row.text === "Not found in the offer" ? null : row.text, row.state, row.detail),
      ),
    ),
    "",
    section("CALCULATED (deterministic engine — same figures as the on-screen receipt)", calcLines),
    "",
    section("FEE BREAKDOWN (display only — already counted in upfront deductions)", feeLines),
    "",
    section("FINDINGS", findingLines),
    "",
    section("LENDER QUESTIONS (ask in writing before signing)", questionLines),
    "",
    "Ask for a revised KFS reflecting any changes.",
  ].join("\n");
}
