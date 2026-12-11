/** Server-rendered regression coverage for the Compare summary.
 * Uses deterministic local math only — no network, no timers.
 */
import { describe, expect, it } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { calculateLoan } from "@/lib/math";
import { KfsDiffSummary } from "./result-summary";

function render(leftEmi: number, rightEmi: number): string {
  const left = calculateLoan({ principal: 100_000, emi: leftEmi, tenure: 24, deductions: 5_200 });
  const right = calculateLoan({ principal: 125_000, emi: rightEmi, tenure: 30 });
  return renderToString(
    React.createElement(KfsDiffSummary, { left, right, leftLabel: "Loan A", rightLabel: "Loan B" }),
  );
}

describe("kfs diff summary", () => {
  it("explains different loan sizes and terms", () => {
    const html = render(5_000, 5_800);
    expect(html).toContain("Different amounts or terms");
    expect(html).toContain("Borrowing cost");
    expect(html).not.toContain("percentage points more");
  });

  it("marks the lower APR with a single badge on the winning side", () => {
    const html = render(5_000, 5_800);
    expect(html.match(/Lower APR/g)?.length).toBe(1);
    const badge = html.indexOf("Lower APR");
    expect(badge).toBeGreaterThan(html.indexOf("Loan A"));
    expect(badge).toBeLessThan(html.indexOf("Loan B"));
  });

  it("avoids a universal winner when repayment totals reverse", () => {
    const html = render(9_000, 5_800);
    expect(html.match(/Lower APR/g)?.length).toBe(1);
    expect(html).not.toContain("is cheaper by");
  });

  it("states the tie honestly when totals match", () => {
    const same = calculateLoan({ principal: 100_000, emi: 5_000, tenure: 24, deductions: 5_200 });
    const html = renderToString(
      React.createElement(KfsDiffSummary, { left: same, right: { ...same } }),
    );
    expect(html).toContain("Both offers cost about the same.");
  });

  it("keeps figures tabular with Indian grouping", () => {
    const html = render(5_000, 5_800);
    expect(html).toContain("tabular-nums");
    expect(html).toContain("EMI × months");
  });
});
