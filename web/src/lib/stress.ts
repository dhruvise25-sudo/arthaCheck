import { presentValueFactor } from "./math";

export interface Budget {
  receipts: number;
  operating: number;
  household: number;
  existing: number;
  buffer: number;
  proposed: number;
  limit: number;
  shock: number;
  rate: number;
  months: number;
}

type IncomeMode = "salaried" | "irregular";
type Dependents = "none" | "one_to_two" | "three_plus";
type EmergencySavings = "under_one_month" | "one_to_three_months" | "three_plus_months";

export interface AffordabilityProfile {
  incomeMode?: IncomeMode;
  dependents?: Dependents;
  emergencySavings?: EmergencySavings;
  personalTarget?: number;
}

export type AffordabilityReason =
  | "INVALID_INPUT"
  | "NON_POSITIVE_NET_INCOME"
  | "MONTHLY_DEFICIT"
  | "BAD_MONTH_DEFICIT"
  | "FOIR_EXCEEDED"
  | "SURPLUS_RATE_BELOW_THRESHOLD"
  | "PERSONAL_TARGET_MISSED";

export const AFFORDABILITY_POLICY = {
  version: 1,
  shockPercent: 20,
  baseline: { surplus: 20, foir: 40 },
  // Adjustments in percentage points. Missing answers contribute zero.
  incomeMode: { salaried: [0, 0], irregular: [2, -2] },
  dependents: { none: [0, 0], one_to_two: [1, -1], three_plus: [2, -2] },
  emergencySavings: {
    under_one_month: [1, -1],
    one_to_three_months: [0, 0],
    three_plus_months: [-5, 5],
  },
} as const;

export type AssessmentBudget = Pick<Budget, "receipts" | "operating" | "household" | "existing" | "proposed">;

export interface AffordabilityAssessment {
  status: "unavailable" | "red" | "amber" | "green";
  reasons: AffordabilityReason[];
  policyVersion: number;
  usesStandardAssumptions: boolean;
  minimumSurplusRate: number;
  maximumFoir: number;
  income: number | null;
  balance: number | null;
  badMonthBalance: number | null;
  surplusRate: number | null;
  foir: number | null;
  targetGap: number | null;
}

function monthlyIncome(receipts: number, operating: number, decline = 0) {
  return receipts - receipts * decline / 100 - operating;
}

export function assessAffordability(
  budget: AssessmentBudget,
  profile: AffordabilityProfile = {},
): AffordabilityAssessment {
  const policy = AFFORDABILITY_POLICY;
  const { incomeMode, dependents, emergencySavings, personalTarget } = profile;
  const adjustments = [
    incomeMode && policy.incomeMode[incomeMode],
    dependents && policy.dependents[dependents],
    emergencySavings && policy.emergencySavings[emergencySavings],
  ];
  const minimumSurplusRate = adjustments.reduce((total, delta) => total + (delta?.[0] ?? 0), Number(policy.baseline.surplus));
  const maximumFoir = adjustments.reduce((total, delta) => total + (delta?.[1] ?? 0), Number(policy.baseline.foir));
  const assumptions = {
    policyVersion: policy.version,
    usesStandardAssumptions: adjustments.some(delta => delta === undefined),
    minimumSurplusRate,
    maximumFoir,
  };
  const { receipts, operating, household, existing, proposed } = budget;
  const isBusiness = incomeMode === "irregular";
  if ([receipts, operating, household, existing, proposed, personalTarget ?? 0]
    .some(value => !Number.isFinite(value) || value < 0) || (!isBusiness && receipts === 0)) {
    return {
      ...assumptions, status: "unavailable", reasons: ["INVALID_INPUT"],
      income: null, balance: null, badMonthBalance: null, surplusRate: null, foir: null, targetGap: null,
    };
  }

  const businessCosts = isBusiness ? operating : 0;
  const income = monthlyIncome(receipts, businessCosts);
  const debt = existing + proposed;
  const balance = income - household - debt;
  const badMonthBalance = monthlyIncome(receipts, businessCosts, policy.shockPercent) - household - debt;
  const surplusRate = income > 0 ? balance / income * 100 : null;
  const foir = income > 0 ? debt / income * 100 : null;
  const targetGap = personalTarget === undefined ? null : balance - personalTarget;
  const reasons: AffordabilityReason[] = [];

  if (surplusRate === null || foir === null) {
    reasons.push("NON_POSITIVE_NET_INCOME");
  } else if (balance < 0) {
    reasons.push("MONTHLY_DEFICIT");
  } else {
    // Order determines the primary explanation.
    if (badMonthBalance < 0) reasons.push("BAD_MONTH_DEFICIT");
    if (foir > maximumFoir) reasons.push("FOIR_EXCEEDED");
    if (surplusRate < minimumSurplusRate) reasons.push("SURPLUS_RATE_BELOW_THRESHOLD");
    if (targetGap !== null && targetGap < 0) reasons.push("PERSONAL_TARGET_MISSED");
  }

  return {
    ...assumptions,
    status: income <= 0 || balance < 0 ? "red" : reasons.length ? "amber" : "green",
    reasons, income, balance, badMonthBalance, surplusRate, foir, targetGap,
  };
}

export function stress(b: Budget) {
  if (Object.values(b).some(value => !Number.isFinite(value) || value < 0) ||
      !b.receipts || b.limit < 35 || b.limit > 50 || b.shock > 40 ||
      b.rate > 100 || !Number.isInteger(b.months) || !b.months || b.months > 600) return null;
  const income = monthlyIncome(b.receipts, b.operating);
  const foir = income * b.limit / 100 - b.existing;
  const cash = income - b.household - b.existing - b.buffer;
  const cap = Math.floor(Math.max(0, Math.min(foir, cash)));
  const balance = cash - b.proposed;
  return {
    income, cap, balance,
    shocked: balance - b.receipts * b.shock / 100,
    principal: Math.floor(cap * presentValueFactor(b.rate / 1200, b.months)),
  };
}
