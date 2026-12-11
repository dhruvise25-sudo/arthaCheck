"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown } from "lucide-react";
import { MoneyInput } from "./money-input";
import { TenureInput } from "./tenure-input";
import { KfsDiffSummary } from "./result-summary";
import { CtaArrow } from "@/components/ui/cta-arrow";
import { calculateLoan, formatINR, formatTenure } from "@/lib/math";
import { computeFinanceApi, localFallbackEnabled } from "@/lib/api-client";
import { toApiLoanInputs } from "@/lib/loan-api";
import { toLoanResult } from "@/lib/m8-adapters";
import { expandMotion, pressMotion, riseChild } from "@/lib/motion-presets";
import { SAMPLE_LABEL, SAMPLE_OFFER, SAMPLE_OFFER_B } from "@/lib/sample-offer";

export interface OfferValues {
  advertisedRate?: number | null;
  principal: number | null;
  emi: number | null;
  tenure: number | null;
  deductions: number | null;
  foreclosurePenalty: number | null;
}

export interface KfsDiffDraft {
  left: OfferValues;
  right: OfferValues;
  editedLeft: boolean;
  editedRight: boolean;
}

function toInputs(offer: OfferValues) {
  return {
    principal: offer.principal ?? 0,
    emi: offer.emi ?? 0,
    tenure: offer.tenure ?? 0,
    deductions: offer.deductions ?? 0,
    foreclosurePenalty: offer.foreclosurePenalty ?? 0,
  };
}

function sampleOffer(fixture: {
  advertisedRate: number;
  principal: number;
  emi: number;
  tenure: number;
  deductions: number;
}): OfferValues {
  return {
    principal: fixture.principal,
    emi: fixture.emi,
    tenure: fixture.tenure,
    deductions: fixture.deductions,
    advertisedRate: fixture.advertisedRate,
    foreclosurePenalty: null,
  };
}

interface KfsDiffPanelProps {
  /** Seed offers from a persisted draft or the current check. */
  initialLeft?: OfferValues | null;
  initialRight?: OfferValues | null;
  initialEdited?: { left: boolean; right: boolean } | null;
  onDraftChange?: (draft: KfsDiffDraft) => void;
  /** Route Loan B to its risks check (numbers-only checklist when no audit exists). */
  onCheckLoanB?: (offer: OfferValues, edited: boolean) => void;
  /** Taglines under the card titles; Loan A defaults to the current offer. */
  leftTagline?: string;
  rightTagline?: string;
}

export function KfsDiffPanel({
  initialLeft,
  initialRight,
  initialEdited,
  onDraftChange,
  onCheckLoanB,
  leftTagline,
  rightTagline,
}: KfsDiffPanelProps) {
  const [left, setLeft] = React.useState<OfferValues>(() => initialLeft ?? sampleOffer(SAMPLE_OFFER));
  const [right, setRight] = React.useState<OfferValues>(
    () => initialRight ?? sampleOffer(SAMPLE_OFFER_B),
  );
  const [expanded, setExpanded] = React.useState({ left: false, right: false });
  const [edited, setEdited] = React.useState(
    () => initialEdited ?? { left: false, right: false },
  );
  const [remote, setRemote] = React.useState<{
    left: ReturnType<typeof toLoanResult> | null;
    right: ReturnType<typeof toLoanResult> | null;
  }>({ left: null, right: null });

  // Persist A/B drafts so Compare survives navigation and refresh. The
  // callback is ref-guarded so parent re-renders never retrigger storage writes.
  const draftRef = React.useRef(onDraftChange);
  React.useEffect(() => {
    draftRef.current = onDraftChange;
  });
  React.useEffect(() => {
    draftRef.current?.({ left, right, editedLeft: edited.left, editedRight: edited.right });
  }, [left, right, edited]);

  const reduceMotion = useReducedMotion();
  const localLeft = React.useMemo(() => calculateLoan(toInputs(left)), [left]);
  const localRight = React.useMemo(() => calculateLoan(toInputs(right)), [right]);

  React.useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      Promise.all([
        computeFinanceApi({
          loan: toApiLoanInputs(toInputs(left)),
          survival: { salary: 0, expenses: 0, existing_emis: 0, new_emi: left.emi ?? 0 },
        }),
        computeFinanceApi({
          loan: toApiLoanInputs(toInputs(right)),
          survival: { salary: 0, expenses: 0, existing_emis: 0, new_emi: right.emi ?? 0 },
        }),
      ])
        .then(([a, b]) => {
          if (active) setRemote({ left: toLoanResult(a.loan), right: toLoanResult(b.loan) });
        })
        .catch(() => {
          if (active) setRemote({ left: null, right: null });
          if (!localFallbackEnabled()) {
            if (active) setRemote({ left: null, right: null });
          }
        });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [left, right]);

  const leftResult = remote.left ?? localLeft;
  const rightResult = remote.right ?? localRight;
  const bReady = (right.emi ?? 0) > 0;

  const handleSwap = () => {
    setLeft(right);
    setRight(left);
    setEdited((current) => ({ left: current.right, right: current.left }));
  };

  return (
    <div className="relative space-y-0">
      <motion.div variants={riseChild(reduceMotion)} initial="initial" animate="animate">
        {[left, right].every(offer => offer.principal && offer.emi && offer.tenure && offer.deductions != null && offer.deductions < offer.principal) ? <KfsDiffSummary
          rates={[left.advertisedRate, right.advertisedRate]}
          exits={[left.foreclosurePenalty, right.foreclosurePenalty]}
          left={leftResult}
          right={rightResult}
          leftLabel="Loan A"
          rightLabel="Loan B"
          leftTagline={edited.left ? leftTagline : SAMPLE_LABEL}
          rightTagline={edited.right ? rightTagline : SAMPLE_LABEL}
        /> : <p role="status">Enter both loan amounts, EMIs, tenures and upfront deductions. Enter zero for confirmed fee-free offers.</p>}
      </motion.div>

      <div className="mt-6 hidden items-center gap-5 sm:flex">
        <motion.button
          type="button"
          onClick={() => onCheckLoanB?.(right, edited.right)}
          disabled={!onCheckLoanB || !bReady}
          title={bReady ? undefined : "Enter Loan B's EMI to check its risks"}
          {...pressMotion(reduceMotion)}
          className="group inline-flex min-h-12 items-center rounded-[12px] bg-ink px-7 text-[15px] font-medium text-on-ink transition-colors hover:bg-ink-hover focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45"
        >
          Check Loan B for risks <CtaArrow />
        </motion.button>
        <button
          type="button"
          onClick={handleSwap}
          className="inline-flex min-h-11 items-center text-[14px] font-medium text-ink underline decoration-underline underline-offset-4 hover:decoration-ink focus-visible:outline-none"
        >
          Swap A and B
        </button>
      </div>

      <CompareStickyBar onCheckLoanB={() => onCheckLoanB?.(right, edited.right)} disabled={!onCheckLoanB || !bReady} />

      <section
        aria-labelledby="diff-inputs-heading"
        className="mt-10 space-y-4 border-t border-hairline pt-7"
      >
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div>
            <h2 id="diff-inputs-heading" className="eyebrow">
              Adjust the offers
            </h2>
            <p className="mt-1.5 text-[13px] text-muted-ink">
              Changes update the comparison above.
            </p>
          </div>
          <p className="max-w-[280px] text-[12px] leading-relaxed text-muted-ink">
            Sample figures stay labelled until you edit that offer.
          </p>
        </div>

        <div className="grid gap-4">
          <OfferEditor
            id="loan-a"
            label="Loan A"
            offer={left}
            onChange={(next) => {
              setLeft(next);
              setEdited((current) => ({ ...current, left: true }));
            }}
            open={expanded.left}
            onToggle={() => setExpanded((current) => ({ ...current, left: !current.left }))}
            sample={!edited.left}
          />
          <OfferEditor
            id="loan-b"
            label="Loan B"
            offer={right}
            onChange={(next) => {
              setRight(next);
              setEdited((current) => ({ ...current, right: true }));
            }}
            open={expanded.right}
            onToggle={() => setExpanded((current) => ({ ...current, right: !current.right }))}
            sample={!edited.right}
          />
        </div>
      </section>
    </div>
  );
}

/** Sticky mobile CTA: check Loan B, hidden while typing so it never covers input. */
function CompareStickyBar({
  onCheckLoanB,
  disabled,
}: {
  onCheckLoanB: () => void;
  disabled: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const [inputFocused, setInputFocused] = React.useState(false);

  React.useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        setInputFocused(true);
      }
    };
    const onFocusOut = () => setInputFocused(false);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  if (inputFocused) return null;

  return (
    <AnimatePresence initial={false}>
      {!inputFocused && (
        <motion.div
          key="compare-sticky"
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
          transition={reduceMotion ? { duration: 0 } : { duration: 0.25, ease: [0.2, 0.8, 0.2, 1] }}
          className="fixed inset-x-0 bottom-0 z-20 border-t border-hairline bg-canvas px-5 pt-3.5 sm:hidden"
          style={{ paddingBottom: "max(20px, env(safe-area-inset-bottom))" }}
        >
          <motion.button
            type="button"
            onClick={onCheckLoanB}
            disabled={disabled}
            {...pressMotion(reduceMotion)}
            className="group flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-ink px-5 text-[15px] font-medium text-on-ink transition-colors hover:bg-ink-hover focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45"
          >
            Check Loan B for risks <CtaArrow />
          </motion.button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function OfferEditor({
  id,
  label,
  offer,
  onChange,
  open,
  onToggle,
  sample,
}: {
  id: string;
  label: string;
  offer: OfferValues;
  onChange: (offer: OfferValues) => void;
  open: boolean;
  onToggle: () => void;
  sample: boolean;
}) {
  const reduceMotion = useReducedMotion();

  const update = <K extends keyof OfferValues>(key: K, value: OfferValues[K]) => {
    onChange({ ...offer, [key]: value });
  };

  const summary =
    offer.principal !== null && offer.emi !== null && offer.tenure !== null
      ? `${formatINR(offer.principal)} · ${formatINR(offer.emi)}/mo · ${formatTenure(offer.tenure)}`
      : "Enter the offer figures";

  return (
    <section className="surface-card overflow-hidden">
      <motion.button
        id={`${id}-trigger`}
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        onClick={onToggle}
        {...pressMotion(reduceMotion)}
        className="flex min-h-[76px] w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-sandbox focus-visible:outline-none sm:px-6"
      >
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-serif text-[26px] leading-none text-ink">{label}</span>
            {sample && (
              <span className="rounded-pill border border-hairline bg-surface px-2 py-0.5 text-[10.5px] font-medium tracking-[0.08em] text-muted-ink uppercase">
                {SAMPLE_LABEL}
              </span>
            )}
          </span>
          <span className="tabular-figures mt-1.5 block truncate text-[11px] text-muted-ink">
            {summary}
          </span>
        </span>
        <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-muted-ink">
          <ChevronDown
            className={`size-4 transition-transform motion-standard ${open ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        </span>
      </motion.button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id={`${id}-panel`}
            role="region"
            aria-labelledby={`${id}-trigger`}
            {...expandMotion(reduceMotion)}
            style={{ transformOrigin: "top center" }}
            className="overflow-hidden"
          >
            <div className="border-t border-divider p-5 sm:p-6">
              <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                <label>Advertised rate (%)
                  <input className="block min-h-12 w-full rounded-xl border border-hairline px-3" type="number" min={0} max={100} step="0.01" value={offer.advertisedRate ?? ""} onChange={event => update("advertisedRate", event.target.value && event.target.validity.valid ? event.target.valueAsNumber : null)} />
                </label>
                <MoneyInput
                  id={`${id}-principal`}
                  label="Loan amount"
                  value={offer.principal}
                  onChange={(value) => update("principal", value)}
                  placeholder="1,00,000"
                />
                <MoneyInput
                  id={`${id}-emi`}
                  label="Monthly EMI"
                  value={offer.emi}
                  onChange={(value) => update("emi", value)}
                  placeholder="5,000"
                />
                <TenureInput
                  id={`${id}-tenure`}
                  label="Tenure"
                  value={offer.tenure}
                  onChange={(value) => update("tenure", value)}
                  placeholder="24"
                />
                <MoneyInput
                  id={`${id}-deductions`}
                  label="Upfront deductions"
                  value={offer.deductions}
                  onChange={(value) => update("deductions", value)}
                  placeholder="0"
                  optional
                  allowZero
                  showWords={false}
                  helper="Processing fee, GST, insurance or stamp duty."
                />
                <MoneyInput
                  id={`${id}-foreclosure`}
                  label="Foreclosure penalty"
                  value={offer.foreclosurePenalty}
                  onChange={(value) => update("foreclosurePenalty", value)}
                  placeholder="0"
                  optional
                  allowZero
                  showWords={false}
                  helper="Optional"
                />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
