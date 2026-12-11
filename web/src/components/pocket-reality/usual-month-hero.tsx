"use client";

import { motion, useReducedMotion } from "motion/react";
import { RotateCcw } from "lucide-react";
import { pressMotion } from "@/lib/motion-presets";
import { Slider } from "@/components/ui/slider";
import { AssessmentStatus } from "./assessment-status";
import type { AffordabilityAssessment } from "@/lib/stress";
import { formatINR } from "@/lib/math";
import { EXPENSE_PRESETS, formatSignedINR, type SurvivalResult } from "@/lib/survival";
import type { ShockMode } from "@/lib/survival";
import { PlannedSavingsToggle } from "./pocket-inputs-card";
import { SurvivalCards } from "./survival-cards";

interface WhatIfProps {
  result: SurvivalResult;
  incomeChangePercent: number;
  unexpectedExpense: number;
  onIncomeChange: (percent: number) => void;
  onUnexpectedExpense: (amount: number) => void;
  onPresetSelect: (amount: number) => void;
  onReset: () => void;
  onDragChange: (dragging: boolean) => void;
  instant?: boolean;
  plannedSavings: number;
  includePlannedSavings: boolean;
  onTogglePlannedSavings: (checked: boolean) => void;
  onShockModeChange: (mode: ShockMode) => void;
}

export function UsualMonthVerdict({ assessment }: { assessment: AffordabilityAssessment }) {
  return (
    <section aria-label="In a usual month" data-testid="usual-month-hero"
      className="space-y-3 rounded-[20px] bg-surface p-5 shadow-card sm:p-7">
      <p className="text-sm text-muted-ink">In a usual month</p>
      {assessment.balance !== null && (
        <p className="font-serif text-5xl tabular-nums">{formatSignedINR(assessment.balance)}</p>
      )}
      <AssessmentStatus assessment={assessment} />
    </section>
  );
}

/** Interactive what-if controls: sliders, presets, reset, savings, scenarios. */
export function WhatIfControls({
  result,
  incomeChangePercent,
  unexpectedExpense,
  onIncomeChange,
  onUnexpectedExpense,
  onPresetSelect,
  onReset,
  onDragChange,
  plannedSavings,
  includePlannedSavings,
  onTogglePlannedSavings,
  onShockModeChange,
}: WhatIfProps) {
  const reduceMotion = useReducedMotion();
  const isStressed = incomeChangePercent !== 0 || unexpectedExpense > 0;
  const incomeSign = incomeChangePercent > 0 ? "+" : "";
  const deltaSign = result.salaryDelta > 0 ? "+" : "";

  return (
    <div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-[16px] border border-hairline bg-field p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor="hero-income-change" className="text-[13px] font-medium text-label">
              Pay change
            </label>
            <span
              data-testid="income-change-readout"
              className="tabular-figures text-[14px] font-medium text-ink"
            >
              {incomeSign}
              {incomeChangePercent}% ({deltaSign}
              {formatSignedINR(result.salaryDelta)} → {formatINR(result.effectiveSalary)}/mo)
            </span>
          </div>
          <div
            className="mt-2 touch-pan-y select-none"
            onPointerDown={() => onDragChange(true)}
            onPointerUp={() => onDragChange(false)}
            onPointerCancel={() => onDragChange(false)}
          >
            <Slider
              id="hero-income-change"
              aria-label="Pay change"
              min={-20}
              max={20}
              step={1}
              value={[incomeChangePercent]}
              onValueChange={(vals) => onIncomeChange(vals[0] ?? 0)}
              className="min-h-12 touch-pan-y [&_[data-slot=slider-range]]:bg-ink [&_[data-slot=slider-thumb]]:size-6 [&_[data-slot=slider-thumb]]:border-2 [&_[data-slot=slider-thumb]]:border-ink [&_[data-slot=slider-thumb]]:bg-surface [&_[data-slot=slider-thumb]]:after:-inset-3 [&_[data-slot=slider-track]]:h-2 [&_[data-slot=slider-track]]:bg-field-border"
            />
          </div>
          <div className="tabular-figures flex items-center justify-between text-[11px] text-muted-ink">
            <span>-20%</span>
            <span>0%</span>
            <span>+20%</span>
          </div>
        </div>

        <div className="rounded-[16px] border border-hairline bg-field p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor="hero-unexpected-expense" className="text-[13px] font-medium text-label">
              Extra expense this month
            </label>
            <span
              data-testid="unexpected-expense-readout"
              className="tabular-figures text-[14px] font-medium text-ink"
            >
              +{formatINR(unexpectedExpense)}
            </span>
          </div>
          <div
            className="mt-2 touch-pan-y select-none"
            onPointerDown={() => onDragChange(true)}
            onPointerUp={() => onDragChange(false)}
            onPointerCancel={() => onDragChange(false)}
          >
            <Slider
              id="hero-unexpected-expense"
              aria-label="Extra expense this month"
              min={0}
              max={15_000}
              step={500}
              value={[unexpectedExpense]}
              onValueChange={(vals) => onUnexpectedExpense(vals[0] ?? 0)}
              className="min-h-12 touch-pan-y [&_[data-slot=slider-range]]:bg-ink [&_[data-slot=slider-thumb]]:size-6 [&_[data-slot=slider-thumb]]:border-2 [&_[data-slot=slider-thumb]]:border-ink [&_[data-slot=slider-thumb]]:bg-surface [&_[data-slot=slider-thumb]]:after:-inset-3 [&_[data-slot=slider-track]]:h-2 [&_[data-slot=slider-track]]:bg-field-border"
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-divider pt-3">
            {EXPENSE_PRESETS.map((preset) => {
              const active = unexpectedExpense === preset.amount;
              return (
                <motion.button
                  key={preset.id}
                  type="button"
                  onClick={() => onPresetSelect(active ? 0 : preset.amount)}
                  aria-pressed={active}
                  {...pressMotion(reduceMotion)}
                  className={`inline-flex min-h-12 items-center rounded-pill border px-3.5 text-[12px] font-medium transition-colors focus-visible:outline-none ${
                    active
                      ? "border-ink bg-ink text-on-ink"
                      : "border-hairline bg-surface/70 text-ink hover:bg-surface"
                  }`}
                >
                  {preset.label}
                </motion.button>
              );
            })}
            {isStressed && (
              <motion.button
                type="button"
                onClick={onReset}
                {...pressMotion(reduceMotion)}
                className="inline-flex min-h-12 items-center gap-2 rounded-pill border border-hairline bg-surface px-4 text-[12px] font-medium text-ink transition-colors hover:bg-field focus-visible:outline-none"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                Reset what-ifs
              </motion.button>
            )}
          </div>
        </div>
      </div>

      <div className="mt-4">
        <PlannedSavingsToggle
          plannedSavings={plannedSavings}
          includePlannedSavings={includePlannedSavings}
          onTogglePlannedSavings={onTogglePlannedSavings}
        />
      </div>

      <div className="mt-4">
        <SurvivalCards result={result} onShockModeChange={onShockModeChange} />
      </div>

      <p className="mt-4 text-[11px] leading-relaxed text-muted-ink">
        Assumes {formatINR(result.upiLeakage)}/mo of everyday small spends
        {result.includePlannedSavings
          ? " and keeps your planned savings separate from the EMI math"
          : " and leaves planned savings out of the EMI math"}
        . Tough-month buffer:{" "}
        {result.shockMode === "pay_drop_10"
          ? `10% less pay (−${formatINR(result.shockBuffer)}/mo)`
          : `${formatINR(result.shockBuffer)} emergency`}.
      </p>
      <p className="mt-2 border-t border-divider pt-3 text-[11px] leading-relaxed text-muted-ink">
        Good month is your plan as written. Usual month adds about 15% of living bills for
        everyday small spends. Tough month adds a{" "}
        {result.shockMode === "pay_drop_10"
          ? "10% pay dip"
          : `${formatINR(result.shockBuffer)} emergency`}{" "}
        on top of that.
      </p>
    </div>
  );
}

