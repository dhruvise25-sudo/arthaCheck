import { formatINR } from "@/lib/math";
import type { AffordabilityAssessment } from "@/lib/stress";

const labels = {
  unavailable: { label: "Assessment unavailable", color: "text-muted-ink" },
  red: { label: "Monthly shortfall", color: "text-danger-bright" },
  amber: { label: "Limited room", color: "text-amber-ink" },
  green: { label: "Room in this budget", color: "text-mint-ink" },
};

export function AssessmentStatus({ assessment }: { assessment: AffordabilityAssessment }) {
  const { status, reasons, badMonthBalance, maximumFoir, minimumSurplusRate } = assessment;
  const messages = {
    INVALID_INPUT: "Enter your income and valid monthly amounts to see an assessment.",
    NON_POSITIVE_NET_INCOME: "Your business receipts leave no income after operating costs.",
    MONTHLY_DEFICIT: "Your usual income falls short of the expenses and loan payments you entered.",
    BAD_MONTH_DEFICIT: `In a bad month, you would be ${formatINR(Math.abs(badMonthBalance ?? 0))} short.`,
    FOIR_EXCEEDED: `Loan payments take more than ${maximumFoir}% of your net income.`,
    SURPLUS_RATE_BELOW_THRESHOLD: `Less than ${minimumSurplusRate}% of your net income is left after bills and loan payments.`,
    PERSONAL_TARGET_MISSED: "Your usual balance is below the amount you want to keep aside.",
  };
  const primary = reasons[0];
  return <div aria-live="polite">
    <p className={`font-semibold ${labels[status].color}`}>{labels[status].label}</p>
    <p className="text-sm text-muted-ink">{primary ? messages[primary] : "Your usual and bad months cover the costs you entered and meet the planning thresholds."}</p>
  </div>;
}
