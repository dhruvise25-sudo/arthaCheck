import { expect, it } from "vitest";
import { assessAffordability, stress } from "./stress";

const budget = { receipts: 100000, operating: 50000, household: 22000, existing: 5000,
  buffer: 3000, proposed: 15000, limit: 45, shock: 10, rate: 0, months: 12 };

it("holds operating expenses fixed and reverses the FOIR cap", () => {
  expect(stress(budget)).toMatchObject({ balance: 5000, shocked: -5000, cap: 17500, principal: 210000 });
});
it("limits borrowing to available cash", () => {
  expect(stress({ ...budget, household: 41000 })?.cap).toBe(1000);
  expect(stress({ ...budget, operating: 110000 })?.cap).toBe(0);
});
it("rejects missing income and invalid terms", () => {
  expect(stress({ ...budget, receipts: 0 })).toBeNull();
  expect(stress({ ...budget, months: 1.5 })).toBeNull();
});

it("assesses the same surplus relative to income", () => {
  const inputs = { receipts: 30000, operating: 0, household: 15000, existing: 0, proposed: 5000 };
  expect(assessAffordability(inputs)).toMatchObject({ status: "green", balance: 10000, badMonthBalance: 4000, usesStandardAssumptions: true });
  expect(assessAffordability({ ...inputs, receipts: 150000, household: 135000 }))
    .toMatchObject({ status: "amber", balance: 10000, badMonthBalance: -20000 });
});

it("applies profile thresholds and prioritizes amber reasons", () => {
  expect(assessAffordability(budget, { incomeMode: "irregular", dependents: "three_plus",
    emergencySavings: "under_one_month", personalTarget: 9000,
  })).toMatchObject({
    status: "amber", minimumSurplusRate: 25, maximumFoir: 35, balance: 8000, badMonthBalance: -12000, targetGap: -1000,
    reasons: ["BAD_MONTH_DEFICIT", "FOIR_EXCEEDED", "SURPLUS_RATE_BELOW_THRESHOLD", "PERSONAL_TARGET_MISSED"],
  });
  expect(assessAffordability(budget, { incomeMode: "salaried", dependents: "none", emergencySavings: "three_plus_months" }))
    .toMatchObject({ minimumSurplusRate: 15, maximumFoir: 45, usesStandardAssumptions: false });
});

it("distinguishes operating deficits from missing salaried income", () => {
  for (const receipts of [0, 45000, 50000]) {
    expect(assessAffordability({ ...budget, receipts }, { incomeMode: "irregular" })).toMatchObject({
      status: "red", reasons: ["NON_POSITIVE_NET_INCOME"], surplusRate: null, foir: null,
    });
  }
  expect(assessAffordability({ ...budget, receipts: 0 }).status).toBe("unavailable");
  expect(assessAffordability({ ...budget, proposed: NaN }).status).toBe("unavailable");
  expect(assessAffordability({ ...budget, household: 90000 }).reasons).toEqual(["MONTHLY_DEFICIT"]);
});
