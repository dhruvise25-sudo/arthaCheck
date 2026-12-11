"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown } from "lucide-react";
import { MoneyInput } from "@/components/loan-xray/money-input";
import { AnimatedFigure } from "@/components/loan-xray/spring-figure";
import { BudgetNextStep } from "@/components/loan-xray/budget-next-step";
import { formatINR, type LoanResult } from "@/lib/math";
import {
  buildDeductionRows,
  EMPTY_BREAKDOWN,
  type DeductionBreakdown,
  type DeductionKey,
  type DeductionRow,
  type ReceiptInputs,
} from "@/lib/receipt";
import { expandMotion, pressMotion, riseChild, staggerParent } from "@/lib/motion-presets";

interface ReceiptCardProps {
  inputs: ReceiptInputs;
  result: LoanResult | null;
  fieldsReady: boolean;
  onEdit: () => void;
  /** Display-only itemisation from unambiguous extraction; never changes totals. */
  initialBreakdown?: DeductionBreakdown;
  /** Phase 2: opaque budget destination (no figures in URL). Defaults to legacy. */
  budgetHref?: string;
  /**
   * Phase 3: hide the in-card route actions (budget CTA, note, edit button)
   * when the host route renders its own contextual CTA row instead.
   * The display-only breakdown accordion stays reachable either way.
   */
  hideRouteActions?: boolean;
}

const EDITABLE_KEYS: DeductionKey[] = ["processingFee", "bundledInsurance", "stampDuty", "other"];

function negativeINR(value: number): string {
  return `−${formatINR(value)}`;
}

export function ReceiptCard({ inputs, result, fieldsReady, onEdit, initialBreakdown, budgetHref, hideRouteActions = false }: ReceiptCardProps) {
  const [expanded, setExpanded] = React.useState(false);
  const [breakdown, setBreakdown] = React.useState<DeductionBreakdown>(() => ({
    ...EMPTY_BREAKDOWN,
    ...initialBreakdown,
  }));
  const reduceMotion = useReducedMotion();

  const { rows, unspecified, overflow } = buildDeductionRows(breakdown, inputs.deductions);
  const gstRow = rows.find((row) => row.key === "gst");

  const updateComponent = (key: DeductionKey, value: number | null) => {
    setBreakdown((current) => ({ ...current, ...(key === "processingFee" ? { additionalGst: 0 } : {}), [key]: value ?? 0 }));
  };

  const value = (amount: number, formatter: (amount: number) => string = formatINR) =>
    fieldsReady ? formatter(amount) : "—";

  return (
    <section aria-labelledby="receipt-heading" className="space-y-4">
      <h2 id="receipt-heading" className="sr-only">
        Loan truth receipt
      </h2>

      {/* Reference order: Sanctioned / Deducted upfront / Cash in hand / You pay back.
          The four-row receipt stays complete on mobile so the gap between the
          sanctioned amount and cash in hand is never left unexplained. */}
      <div className="rounded-[14px] bg-surface px-4 py-0.5 shadow-card sm:rounded-[16px] sm:px-6 sm:py-1.5">
        <motion.div layout={!reduceMotion} className="flex items-baseline justify-between gap-4 border-b border-divider py-3 sm:py-[14px]">
          <p className="text-[13px] text-ink sm:text-[15px]">Sanctioned</p>
          <p className="tabular-figures text-[13px] font-medium text-ink sm:text-[15px]">
            {value(inputs.principal)}
          </p>
        </motion.div>

        <motion.div layout={!reduceMotion} className="flex items-baseline justify-between gap-4 border-b border-divider py-3 sm:py-[14px]">
          <p className="text-[13px] text-ink sm:text-[15px]">Deducted upfront</p>
          <p
            className={`tabular-figures text-[13px] font-medium sm:text-[15px] ${
              fieldsReady && inputs.deductions > 0 ? "text-amber-ink" : "text-ink"
            }`}
          >
            {fieldsReady
              ? inputs.deductions > 0
                ? negativeINR(inputs.deductions)
                : formatINR(0)
              : "—"}
          </p>
        </motion.div>

        <motion.div layout={!reduceMotion} className="flex items-baseline justify-between gap-4 border-b border-divider py-3 sm:py-[14px]">
          <p className="text-[13px] text-ink sm:text-[15px]">Cash in hand</p>
          <p
            className={`tabular-figures text-[13px] font-medium sm:text-[15px] ${
              fieldsReady && result && result.netCash > 0 ? "text-mint-ink" : "text-muted-ink"
            }`}
          >
            {result ? (
              <AnimatedFigure value={result.netCash} formatter={formatINR} />
            ) : (
              "—"
            )}
          </p>
        </motion.div>

        <motion.div layout={!reduceMotion} className="flex items-baseline justify-between gap-4 py-3 sm:py-[14px]">
          <p className="text-[13px] text-ink sm:text-[15px]">You pay back</p>
          <p className="tabular-figures text-[13px] font-medium text-ink sm:text-[15px]">
            {result ? (
              <AnimatedFigure value={result.totalPayback} formatter={formatINR} />
            ) : (
              "—"
            )}
          </p>
        </motion.div>
      </div>

      <div>
        <motion.button
          type="button"
          aria-expanded={expanded}
          aria-controls="receipt-deductions"
          onClick={() => setExpanded((current) => !current)}
          {...pressMotion(reduceMotion)}
          className="flex min-h-12 w-full items-center justify-between gap-3 rounded-[10px] px-2 text-[15px] font-medium text-ink transition-colors hover:bg-sandbox focus-visible:outline-none"
        >
          <span>{expanded ? "Hide the breakdown" : "See the breakdown"}</span>
          <ChevronDown
            className={`size-4 shrink-0 text-muted-ink transition-transform motion-standard ${
              expanded ? "rotate-180" : ""
            }`}
            aria-hidden="true"
          />
        </motion.button>

        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div
              id="receipt-deductions"
              {...expandMotion(reduceMotion)}
              style={{ transformOrigin: "top center" }}
              className="overflow-hidden"
            >
              <motion.div
                aria-hidden="true"
                initial={reduceMotion ? false : { scaleY: 0, opacity: 0 }}
                animate={{ scaleY: 1, opacity: 1 }}
                exit={reduceMotion ? { opacity: 0 } : { scaleY: 0, opacity: 0 }}
                transition={reduceMotion ? { duration: 0 } : { duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}
                style={{ transformOrigin: "top center" }}
                className="mx-auto h-4 w-px bg-hairline"
              />
              <motion.div
                className="surface-card mt-2 space-y-5 p-5 sm:p-7"
                variants={staggerParent(reduceMotion)}
                initial="initial"
                animate="animate"
              >
                <motion.p variants={riseChild(reduceMotion)} className="text-[12px] leading-relaxed text-muted-ink">
                  Optional detail. The total above uses the upfront deductions you entered.
                </motion.p>

                <motion.div variants={riseChild(reduceMotion)} className="grid gap-4 sm:grid-cols-2">
                  {rows
                    .filter((row) => EDITABLE_KEYS.includes(row.key as DeductionKey))
                    .map((row: DeductionRow) => {
                      const key = row.key as DeductionKey;
                      return (
                        <MoneyInput
                          key={row.key}
                          id={`receipt-${row.key}`}
                          label={row.label}
                          value={breakdown[key]}
                          onChange={(next) => updateComponent(key, next)}
                          allowEmpty
                          allowZero
                          showWords={false}
                        />
                      );
                    })}
                </motion.div>

                <motion.div variants={riseChild(reduceMotion)} className="border-t border-divider">
                  {gstRow && gstRow.amount > 0 && (
                    <div className="flex min-h-[46px] items-center justify-between gap-3 border-b border-divider px-1">
                      <span className="text-[13px] text-muted-ink">{gstRow.label}</span>
                      <span className="tabular-figures text-[14px] font-medium text-ink">
                        {formatINR(gstRow.amount)}
                      </span>
                    </div>
                  )}
                  {unspecified > 0 && (
                    <div className="flex min-h-[46px] items-center justify-between gap-3 px-1">
                      <span className="text-[13px] text-muted-ink">Unnamed remainder</span>
                      <span className="tabular-figures text-[14px] font-medium text-ink">
                        {formatINR(unspecified)}
                      </span>
                    </div>
                  )}
                </motion.div>

                {gstRow && gstRow.amount === 0 && (
                  <motion.p variants={riseChild(reduceMotion)} className="text-[12px] leading-relaxed text-placeholder">
                    GST is 18% of the processing fee you enter.
                  </motion.p>
                )}

                {overflow > 0 && (
                  <motion.p variants={riseChild(reduceMotion)} role="alert" className="text-[12px] leading-relaxed text-danger">
                    Itemised charges exceed the entered deduction total by {formatINR(overflow)}.
                    The receipt still uses the total you entered.
                  </motion.p>
                )}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {!hideRouteActions && (
        <>
          <BudgetNextStep
            emi={fieldsReady ? inputs.emi : null}
            principal={fieldsReady ? inputs.principal : null}
            tenure={fieldsReady ? inputs.tenure : null}
            deductions={fieldsReady ? inputs.deductions : null}
            apr={result?.trueApr ?? null}
            href={budgetHref}
          />

          <p className="text-[12px] leading-relaxed text-muted-ink">
            Based on the figures you entered.
          </p>

          <motion.button
            type="button"
            data-testid="edit-loan"
            onClick={onEdit}
            {...pressMotion(reduceMotion)}
            className="hidden h-[52px] w-full items-center justify-center rounded-[14px] border border-hairline bg-surface text-[15px] font-medium text-ink transition-colors hover:bg-sandbox focus-visible:outline-none xl:flex"
          >
            Edit loan figures
          </motion.button>
        </>
      )}
    </section>
  );
}
