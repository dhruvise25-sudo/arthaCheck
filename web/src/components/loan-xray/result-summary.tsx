"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { formatINR, formatPercent, type LoanResult } from "@/lib/math";
import { checkPopMotion } from "@/lib/motion-presets";
import { compareOffers, type OfferComparison } from "@/lib/comparison";

function displayPercent(value: number | null): string {
  return value === null ? "—" : formatPercent(value);
}

interface KfsDiffSummaryProps {
  rates?: (number | null | undefined)[];
  exits?: (number | null)[];
  left: LoanResult;
  right: LoanResult;
  leftLabel?: string;
  rightLabel?: string;
  leftTagline?: string;
  rightTagline?: string;
}

function LowerAprBadge() {
  const reduceMotion = useReducedMotion();
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key="lower-apr"
        layout={!reduceMotion}
        {...checkPopMotion(reduceMotion)}
        className="inline-flex items-center rounded-pill bg-mint-tint px-2.5 py-[3px] text-[12px] font-medium text-mint-ink"
      >
        Lower APR
      </motion.span>
    </AnimatePresence>
  );
}

/**
 * Reference-faithful comparison (boards 4/9): payback-based verdict, aligned
 * A/B cards, winner highlighted with a 2px ink border. Every figure comes
 * from the deterministic engines — nothing is hardcoded. Lower APR (mint +
 * badge), lower EMI (mint) and lower repayment (card border + verdict) are
 * each distinguishable; the rate-vs-total split is called out when they
 * disagree.
 */
export function KfsDiffSummary({
  rates, exits,
  left,
  right,
  leftLabel = "Loan A",
  rightLabel = "Loan B",
  leftTagline = "your current offer",
  rightTagline = "type or upload",
}: KfsDiffSummaryProps) {
  const comparison: OfferComparison = compareOffers(left, right, {
    left: leftLabel,
    right: rightLabel,
  });
  const comparable = left.principal === right.principal && left.tenure === right.tenure;
  const cheaper: "left" | "right" | null =
    left.totalInterestAndFees < right.totalInterestAndFees
      ? "left"
      : left.totalInterestAndFees > right.totalInterestAndFees
        ? "right"
        : null;
  const cheaperDiff = Math.abs(left.totalInterestAndFees - right.totalInterestAndFees);
  const verdict =
    !comparable ? "Different amounts or terms · compare EMI and lifetime cost." :
    cheaper === null || cheaperDiff <= 0
      ? "Both offers cost about the same."
      : `${cheaper === "left" ? leftLabel : rightLabel} is cheaper by ${formatINR(cheaperDiff)}.`;
  const lowerEmi: "left" | "right" | null =
    left.emi === right.emi ? null : left.emi < right.emi ? "left" : "right";
  const splitVerdict =
    comparison.lowerApr !== null &&
    cheaper !== null &&
    comparison.lowerApr !== cheaper;

  const metricRows = (
    side: "left" | "right",
    value: LoanResult,
    aprKnown: boolean,
  ) => {
    const isAprWinner = comparison.lowerApr === side;
    const isEmiWinner = lowerEmi === side;
    const index = side === "left" ? 0 : 1;
    const rate = rates?.[index];
    const exit = exits?.[index];
    const rows: { label: string; node: React.ReactNode; mobile: boolean }[] = [
      { label: "Principal", mobile: true, node: formatINR(value.principal) },
      { label: "Advertised rate", mobile: true, node: rate == null ? "Unspecified" : rate + "%" },
      { label: "Borrowing cost", mobile: true, node: formatINR(value.totalInterestAndFees) },
      { label: "Foreclosure fee", mobile: true, node: exit == null ? "Unspecified" : formatINR(exit) },
      {
        label: "True APR",
        mobile: true,
        node: (
          <span className="flex flex-wrap items-center gap-2">
            <span
              className={`font-mono tabular-nums ${
                !aprKnown
                  ? "text-ink"
                  : isAprWinner
                    ? "text-mint-ink"
                    : "text-danger-bright"
              }`}
            >
              {displayPercent(value.trueApr)}
            </span>
            {isAprWinner && <LowerAprBadge />}
          </span>
        ),
      },
      {
        label: "Cash in hand",
        mobile: true,
        node: <span className="font-mono tabular-nums text-ink">{formatINR(value.netCash)}</span>,
      },
      {
        label: "EMI × months",
        mobile: true,
        node: (
          <span className={`font-mono tabular-nums ${isEmiWinner ? "text-mint-ink" : "text-ink"}`}>
            {formatINR(value.emi)} × {value.tenure}
          </span>
        ),
      },
      {
        label: "You pay back",
        mobile: true,
        node: <span className="font-mono tabular-nums text-ink">{formatINR(value.totalPayback)}</span>,
      },
    ];
    return rows;
  };

  const cards = (
    [
      { side: "left" as const, value: left, label: leftLabel, tagline: leftTagline },
      { side: "right" as const, value: right, label: rightLabel, tagline: rightTagline },
    ]
  ).map(({ side, value, label, tagline }) => {
    const winner = comparable && cheaper !== null && cheaper === side;
    return (
      <section
        key={side}
        aria-label={label}
        className={`min-w-0 rounded-[16px] bg-surface p-4 shadow-card sm:rounded-[20px] sm:p-6 ${
          winner ? "border-2 border-ink" : ""
        }`}
      >
        <h2 className="text-[15px] font-semibold text-ink sm:text-[16px]">
          {label} · {tagline}
          {winner && <span className="sm:hidden"> ✓ cheaper</span>}
        </h2>
        <div className="mt-2">
          {metricRows(side, value, left.trueApr !== null && right.trueApr !== null).map((row) => (
            <div
              key={row.label}
              className={`flex items-baseline justify-between gap-3 border-t border-divider py-2.5 text-[13px] sm:py-3 sm:text-[14px] ${
                row.mobile ? "" : "hidden sm:flex"
              }`}
            >
              <span className="shrink-0 text-muted-ink">{row.label}</span>
              {row.node}
            </div>
          ))}
        </div>
      </section>
    );
  });

  return (
    <section aria-labelledby="comparison-heading" className="min-w-0">
      <p className="text-[11px] font-medium tracking-[0.08em] text-muted-ink uppercase sm:text-[12px]">
        Compare two loans
      </p>
      <h1
        id="comparison-heading"
        className="mt-2 font-serif text-[34px] leading-[1.1] tracking-[-0.02em] text-ink sm:text-[48px] sm:leading-[1.05]"
      >
        {verdict}
      </h1>
      <p className="sr-only" aria-live="polite">
        {verdict}
      </p>

      <div className="mt-4 grid gap-3 sm:mt-[22px] sm:grid-cols-2 sm:gap-6">{cards}</div>

      {splitVerdict && (
        <p className="mt-4 max-w-[680px] text-[12px] leading-[1.6] text-muted-ink" role="note">
          {(comparison.lowerApr === "left" ? leftLabel : rightLabel)} has the lower yearly rate,
          but {(cheaper === "left" ? leftLabel : rightLabel)} has lower borrowing costs — a longer
          tenure can mean a smaller rate with a bigger total.
        </p>
      )}
    </section>
  );
}
