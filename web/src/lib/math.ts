const INR = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const INR_2 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

export function formatINR(value: number): string {
  return `₹${INR.format(value)}`;
}

export function formatINRDecimal(value: number): string {
  return `₹${INR_2.format(value)}`;
}

export function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

export function parseINRInput(raw: string): number {
  const digits = raw.replace(/[^\d]/g, "");
  return digits ? Number(digits) : 0;
}

export function formatINRInput(value: number): string {
  if (!Number.isFinite(value)) return "";
  return INR.format(value);
}

export interface LoanInputs {
  principal: number; // sanctioned / loan amount
  emi: number;
  tenure: number; // months
  deductions?: number; // upfront deductions (fees, insurance, etc.)
  foreclosurePenalty?: number; // rupees for display
}

export type AprErrorCode =
  | "principal_invalid"
  | "emi_invalid"
  | "tenure_invalid"
  | "deductions_invalid"
  | "deductions_exceed_principal"
  | "payback_below_principal"
  | "solver_non_convergence";

export interface AprError {
  code: AprErrorCode;
  message: string;
}

export type AprResult = { ok: true; apr: number } | { ok: false; error: AprError };

export interface LoanResult {
  principal: number;
  deductions: number;
  netCash: number;
  totalPayback: number;
  totalInterestAndFees: number;
  trueApr: number | null; // annualised percentage, e.g. 21.8
  aprError: AprError | null;
  tenure: number;
  emi: number;
  foreclosurePenalty: number;
}

const APR_TOLERANCE = 1e-9;
const MAX_RATE = 1e6;

function isValidPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function isValidNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

export function presentValueFactor(monthlyRate: number, tenure: number): number {
  if (monthlyRate === 0) return tenure;
  const discount = Math.pow(1 + monthlyRate, -tenure);
  return (1 - discount) / monthlyRate;
}

function annualise(monthlyRate: number): number {
  return monthlyRate * 12 * 100;
}

/**
 * Solve NetDisbursal = Σ EMI/(1+r)^t for the monthly rate r.
 * APR = r × 12 × 100 — nominal annualisation of the monthly rate.
 *
 * This is the single pure APR function. It never returns NaN; invalid or
 * non-convergent inputs return a typed error instead.
 */
export function solveTrueApr(
  inputs: LoanInputs,
  options: { maxIterations?: number } = {},
): AprResult {
  const { principal, emi, tenure, deductions = 0 } = inputs;
  const maxIterations = options.maxIterations ?? 200;

  if (!isValidPositive(principal)) {
    return { ok: false, error: { code: "principal_invalid", message: "Enter a loan amount greater than zero." } };
  }
  if (!isValidPositive(emi)) {
    return { ok: false, error: { code: "emi_invalid", message: "Enter a monthly EMI greater than zero." } };
  }
  if (!isValidPositive(tenure)) {
    return { ok: false, error: { code: "tenure_invalid", message: "Enter a tenure greater than zero months." } };
  }
  if (!isValidNonNegative(deductions)) {
    return { ok: false, error: { code: "deductions_invalid", message: "Upfront deductions cannot be negative." } };
  }
  if (deductions >= principal) {
    return {
      ok: false,
      error: {
        code: "deductions_exceed_principal",
        message: "Upfront deductions must be less than the loan amount.",
      },
    };
  }

  const netCash = principal - deductions;
  const totalPayback = emi * tenure;

  if (totalPayback < netCash - 0.01) {
    return {
      ok: false,
      error: {
        code: "payback_below_principal",
        message: "Total repayments are below the cash you receive. Check the EMI or tenure.",
      },
    };
  }
  if (Math.abs(totalPayback - netCash) <= 0.01) {
    return { ok: true, apr: 0 };
  }

  const objective = (monthlyRate: number) =>
    emi * presentValueFactor(monthlyRate, tenure) - netCash;

  let low = 0;
  let high = 1;
  while (objective(high) > 0 && high < MAX_RATE) {
    high *= 2;
  }
  if (objective(high) > 0) {
    return {
      ok: false,
      error: {
        code: "solver_non_convergence",
        message: "Could not compute an APR from these figures.",
      },
    };
  }

  let converged = false;
  let mid = 0;
  for (let i = 0; i < maxIterations; i++) {
    mid = (low + high) / 2;
    const value = objective(mid);
    if (Math.abs(value) <= APR_TOLERANCE * Math.max(1, netCash) || high - low <= 1e-14) {
      converged = true;
      break;
    }
    if (value > 0) low = mid;
    else high = mid;
  }

  if (!converged) {
    return {
      ok: false,
      error: {
        code: "solver_non_convergence",
        message: "Could not compute an APR from these figures.",
      },
    };
  }

  const apr = annualise(mid);
  if (!Number.isFinite(apr) || apr < 0) {
    return {
      ok: false,
      error: {
        code: "solver_non_convergence",
        message: "Could not compute an APR from these figures.",
      },
    };
  }
  return { ok: true, apr };
}

export function calculateLoan(inputs: LoanInputs): LoanResult {
  const principal = Number.isFinite(inputs.principal) ? Math.max(0, inputs.principal) : 0;
  const emi = Number.isFinite(inputs.emi) ? Math.max(0, inputs.emi) : 0;
  const tenure = Number.isFinite(inputs.tenure) ? Math.max(0, inputs.tenure) : 0;
  const deductions = Number.isFinite(inputs.deductions ?? 0) ? Math.max(0, inputs.deductions ?? 0) : 0;
  const netCash = Math.max(0, principal - deductions);
  const totalPayback = emi * tenure;
  const totalInterestAndFees = Math.max(0, totalPayback - netCash);
  const apr = solveTrueApr({ ...inputs, principal, emi, tenure, deductions });
  return {
    principal,
    deductions,
    netCash,
    totalPayback,
    totalInterestAndFees,
    trueApr: apr.ok ? apr.apr : null,
    aprError: apr.ok ? null : apr.error,
    tenure,
    emi,
    foreclosurePenalty: inputs.foreclosurePenalty ?? 0,
  };
}

export function formatTenure(months: number): string {
  return `${months} month${months === 1 ? "" : "s"}`;
}
