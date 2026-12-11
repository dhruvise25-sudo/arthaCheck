/**
 * Loan Truth Receipt helpers.
 *
 * - Every value comes from the user's entries. No extraction is simulated.
 * - Add tax only when explicitly identified as extra.
 * - The entered "Upfront deductions" total is authoritative. Itemised amounts
 *   describe it; any remainder is shown as unnamed rather than guessed.
 * - Itemisation never gates the headline math. Only principal, EMI and tenure
 *   can block calculation, and only when unknown or invalid.
 */

import { calculateLoan, type LoanResult } from "./math";

export const GST_RATE = 0.18;

export interface DeductionBreakdown {
  additionalGst?: number;
  processingFee: number;
  bundledInsurance: number;
  stampDuty: number;
  other: number;
}

export const EMPTY_BREAKDOWN: DeductionBreakdown = {
  processingFee: 0,
  bundledInsurance: 0,
  stampDuty: 0,
  other: 0,
};

export type DeductionKey = Exclude<keyof DeductionBreakdown, "additionalGst">;

export interface DeductionRow {
  key: DeductionKey | "gst" | "unspecified";
  label: string;
  amount: number;
}

export function gstFor(processingFee: number): number {
  if (!Number.isFinite(processingFee) || processingFee <= 0) return 0;
  return Math.round(processingFee * GST_RATE);
}

/** Only separately established GST is added; the remainder of the total is unnamed. */
export function buildDeductionRows(
  breakdown: DeductionBreakdown,
  totalDeductions: number,
): { rows: DeductionRow[]; specified: number; unspecified: number; overflow: number } {
  const gst = breakdown.additionalGst ?? 0;
  const specified =
    breakdown.processingFee + gst + breakdown.bundledInsurance + breakdown.stampDuty + breakdown.other;
  const overflow = Math.max(0, specified - totalDeductions);
  const unspecified = Math.max(0, totalDeductions - specified);
  const rows: DeductionRow[] = [
    { key: "processingFee", label: "Processing fee", amount: breakdown.processingFee },
    { key: "gst", label: "Additional GST", amount: gst },
    { key: "bundledInsurance", label: "Bundled insurance", amount: breakdown.bundledInsurance },
    { key: "stampDuty", label: "Stamp duty / documentation", amount: breakdown.stampDuty },
    { key: "other", label: "Other charges", amount: breakdown.other },
    { key: "unspecified", label: "Unnamed remainder", amount: unspecified },
  ];
  return { rows, specified, unspecified, overflow };
}

export interface ReceiptInputs {
  principal: number;
  emi: number;
  tenure: number;
  deductions: number;
}

/** Always delegates arithmetic to the shared, verified engine. */
export function calculateReceipt(inputs: ReceiptInputs): LoanResult {
  return calculateLoan({
    principal: inputs.principal,
    emi: inputs.emi,
    tenure: inputs.tenure,
    deductions: inputs.deductions,
  });
}

export function haircutRatios(
  principal: number,
  deductions: number,
): { creditedPercent: number; deductionsPercent: number; clamped: boolean } {
  if (!Number.isFinite(principal) || principal <= 0) {
    return { creditedPercent: 0, deductionsPercent: 0, clamped: true };
  }
  const deductionsRatio = Math.max(0, deductions) / principal;
  const clamped = deductionsRatio > 1;
  const deductionsPercent = Math.min(100, Math.round(deductionsRatio * 100));
  return { creditedPercent: 100 - deductionsPercent, deductionsPercent, clamped };
}

/** Quoted-vs-effective gap in percentage points; only meaningful when both exist. */
export function advertisedRateGap(
  trueApr: number | null,
  advertisedRate: number | null | undefined,
): number | null {
  if (trueApr === null || advertisedRate === null || advertisedRate === undefined) return null;
  if (!Number.isFinite(trueApr) || !Number.isFinite(advertisedRate) || advertisedRate < 0) return null;
  return trueApr - advertisedRate;
}

export function formatAdvertisedGap(gap: number | null): string | null {
  if (gap === null) return null;
  if (Math.abs(gap) < 0.05) return "In line with quoted rate";
  if (gap > 0) return `${gap.toFixed(1)} pts above quoted rate`;
  return `${Math.abs(gap).toFixed(1)} pts below quoted rate`;
}
