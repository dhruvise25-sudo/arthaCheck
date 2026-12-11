import { AssessmentStatus } from "./assessment-status";
import { formatINR } from "@/lib/math";
import { AFFORDABILITY_POLICY, stress, type AffordabilityAssessment, type Budget } from "@/lib/stress";

export type PlannerBudget = Omit<Budget, "limit" | "shock">;

export function StressPlanner({ emi, onApply, budget, setBudget, business, setBusiness, assessment }: {
  budget: PlannerBudget;
  setBudget: (budget: PlannerBudget) => void;
  business: boolean;
  setBusiness: (business: boolean) => void;
  assessment: AffordabilityAssessment;
  emi: number;
  onApply: (income: number, costs: number, existing: number) => void;
}) {
  const result = stress({
    ...budget,
    operating: business ? budget.operating : 0,
    limit: assessment.maximumFoir,
    shock: AFFORDABILITY_POLICY.shockPercent,
  });
  const fields: Partial<Record<keyof typeof budget, string>> = {
    receipts: business ? "Monthly receipts" : "Monthly take-home",
    ...(business ? { operating: "Operating expenses" } : {}),
    household: "Household expenses", existing: "Existing EMIs", buffer: "Emergency buffer",
    proposed: "Proposed EMI", rate: "Annual rate (%)", months: "Tenure (months)",
  };
  return <section className="surface-card mb-8 space-y-5 p-5 sm:p-7">
    <h2 className="font-serif text-3xl">Pocket Reality · monthly stress test</h2>
    <div className="flex flex-wrap gap-3">
      <select aria-label="Borrower type" className="min-h-12 rounded-xl border border-hairline px-3" value={business ? "business" : "salary"} onChange={e => {
        setBusiness(e.target.value === "business");
        setBudget({ ...budget, receipts: 0, operating: 0 });
      }}>
        <option value="salary">Salaried</option><option value="business">Self-employed</option>
      </select>
      <button className="min-h-12 px-3 underline" onClick={() => {
        setBusiness(true);
        setBudget({ receipts: 100000, operating: 50000, household: 22000, existing: 5000,
          buffer: 3000, proposed: 15000, rate: 12, months: 36 });
      }}>Load small-business sample</button>
    </div>
    <div className="grid gap-4 sm:grid-cols-3">
      {(Object.keys(fields) as (keyof typeof budget)[]).map(key => <label className="text-sm" key={key}>{fields[key]}
        <input className="mt-1 block min-h-12 w-full rounded-xl border border-hairline px-3 font-mono" type="number" min={0}
          value={Number.isFinite(budget[key]) ? budget[key] : ""}
          onChange={e => setBudget({ ...budget, [key]: e.target.valueAsNumber })} />
      </label>)}
    </div>
    <AssessmentStatus assessment={assessment} />
    {assessment.balance !== null && assessment.badMonthBalance !== null && <div aria-live="polite" className="space-y-2 font-mono tabular-nums">
      <p>Net income {formatINR(assessment.income ?? 0)}</p>
      <p>Left in a usual month {formatINR(assessment.balance)}</p>
      <p>Left if {business ? "business receipts" : "take-home pay"} drop by {AFFORDABILITY_POLICY.shockPercent}% {formatINR(assessment.badMonthBalance)}</p>
    </div>}
    {result && <div className="space-y-2">
      <p>Additional EMI cap {formatINR(result.cap)} · Indicative principal {formatINR(result.principal)}</p>
      {result.income > 0 && budget.proposed === emi && <button className="min-h-12 font-sans underline" onClick={() => onApply(result.income, budget.household, budget.existing)}>Apply budget to this loan</button>}
    </div>}
    <p className="text-sm text-muted-ink">The bad-month estimate keeps expenses and loan payments fixed. The suggested EMI cap uses up to {assessment.maximumFoir}% of net income and accounts for your emergency buffer.</p>
  </section>;
}
