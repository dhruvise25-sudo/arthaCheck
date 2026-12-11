"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { AprPanel } from "@/components/loan-xray/apr-panel";
import { ClauseViewer } from "@/components/loan-xray/clause-viewer";
import { Logomark } from "@/components/loan-xray/logomark";
import { PrivacyPill } from "@/components/loan-xray/privacy-pill";
import { FieldReviewWorkspace } from "@/components/loan-xray/verification-card";
import { ReceiptCard } from "@/components/loan-truth/receipt-card";
import { CheckProgress, CheckSteps } from "@/components/ui/check-steps";
import { CtaArrow } from "@/components/ui/cta-arrow";
import { MissingCheckSession } from "@/components/ui/missing-check-session";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { computeFinanceApi, confirmAuditApi, localFallbackEnabled } from "@/lib/api-client";
import { getAuditFile } from "@/lib/audit-file-store";
import { summarizeLoanConditions, type LoanConditionsTone } from "@/lib/loan-conditions";
import {
  checkBudgetHref,
  checkRisksHref,
  COMPARE_ROUTE,
  defaultConfirmation,
  INITIAL_CONFIRMATION,
  loadCheckSession,
  loanInputsEqual,
  loanInputsFromAuditFields,
  sanitizeAuditForSession,
  saveCheckSession,
  sessionNeedsConfirmation,
  type CheckSession,
  type ConfirmationState,
} from "@/lib/check-session";
import { unconfirmedRequiredFields, type CitationTarget } from "@/lib/field-review";
import { financeRequestKey, selectCurrentValue, type KeyedValue } from "@/lib/finance-freshness";
import type { AuditResponse } from "@/lib/m8-types";
import { calculateReceipt, type ReceiptInputs } from "@/lib/receipt";
import { toLoanResult } from "@/lib/m8-adapters";
import { formatINR } from "@/lib/math";
import {
  panelMotion,
  screenTransition,
  screenVariants,
  useReducedMotionSafe,
} from "@/lib/motion-presets";
import { canCalculateLoan, enteredField } from "@/lib/values";

function conditionChipClass(tone: LoanConditionsTone): string {
  if (tone === "safe") return "bg-mint-tint text-mint-ink";
  if (tone === "caution") return "bg-amber-tint text-amber-ink";
  return "bg-sandbox text-muted-ink";
}

/** Mobile sticky next-step: single primary, hidden while typing. */
function CostStickyBar({ id }: { id: string }) {
  const reduceMotion = useReducedMotionSafe();
  const [inputFocused, setInputFocused] = React.useState(false);
  const [revealed, setRevealed] = React.useState(false);

  // Keep the receipt and cash-in-hand unobstructed on first paint; the bar
  // joins once the reader has started moving through the page.
  React.useEffect(() => {
    const onScroll = () => setRevealed(window.scrollY > 180);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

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

  return (
    <AnimatePresence initial={false}>
      {!inputFocused && revealed && (
        <motion.div
          key="cost-sticky"
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
          transition={reduceMotion ? { duration: 0 } : { duration: 0.25, ease: [0.2, 0.8, 0.2, 1] }}
          className="fixed inset-x-0 bottom-0 z-20 border-t border-hairline bg-canvas px-5 pt-3.5 sm:hidden"
          style={{ paddingBottom: "max(20px, env(safe-area-inset-bottom))" }}
        >
          <Link
            href={checkRisksHref(id)}
            className="group flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-ink px-5 text-[15px] font-medium text-on-ink transition-colors hover:bg-ink-hover focus-visible:outline-none"
          >
            Review loan conditions <CtaArrow />
          </Link>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Cost destination: verdict + receipt + True APR, bound to the check session. */
export function CheckCostScreen({ id }: { id: string }) {
  const reduceMotion = useReducedMotionSafe();
  const router = useRouter();
  const [session, setSession] = React.useState<CheckSession | null | undefined>(undefined);
  const [confirmation, setConfirmation] =
    React.useState<ConfirmationState>(INITIAL_CONFIRMATION);
  const [selectedCitation, setSelectedCitation] = React.useState<CitationTarget | null>(null);

  React.useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- SSR/hydration parity requires null-first render + mount hydration */
    setSession(loadCheckSession(id));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [id]);

  const loan = session?.loan;
  const inputs: ReceiptInputs = React.useMemo(
    () => ({
      principal: loan?.principal ?? 0,
      emi: loan?.emi ?? 0,
      tenure: loan?.tenure ?? 0,
      deductions: loan?.deductions ?? 0,
    }),
    [loan?.principal, loan?.emi, loan?.tenure, loan?.deductions],
  );
  const needsConfirmation = Boolean(session && sessionNeedsConfirmation(session));
  const verified = React.useMemo(() => {
    if (!session) return false;
    if (session.uncertain.length > 0) return false;
    if (session.audit !== null && !session.confirmed) return false;
    // A later edit invalidates the confirmation snapshot; the old result is
    // never silently reused for different figures.
    if (session.confirmedLoan && !loanInputsEqual(session.loan, session.confirmedLoan)) {
      return false;
    }
    return canCalculateLoan({
      principal: enteredField(loan?.principal ?? null),
      emi: enteredField(loan?.emi ?? null),
      tenure: enteredField(loan?.tenure ?? null),
    });
  }, [session, loan?.principal, loan?.emi, loan?.tenure]);

  const localResult = React.useMemo(
    () => (verified ? calculateReceipt(inputs) : null),
    [verified, inputs],
  );
  const loanKey = React.useMemo(
    () => financeRequestKey([inputs.principal, inputs.emi, inputs.tenure, inputs.deductions]),
    [inputs.principal, inputs.emi, inputs.tenure, inputs.deductions],
  );
  const [remoteLoan, setRemoteLoan] = React.useState<KeyedValue<
    ReturnType<typeof toLoanResult>
  > | null>(null);

  // Promote the backend result only while its request key still matches, so a
  // slower response for older inputs can never replace newer figures.
  React.useEffect(() => {
    if (!verified) return;
    let active = true;
    const key = financeRequestKey([
      inputs.principal,
      inputs.emi,
      inputs.tenure,
      inputs.deductions,
    ]);
    const timer = window.setTimeout(() => {
      computeFinanceApi({
        loan: {
          principal: inputs.principal,
          emi: inputs.emi,
          tenure: inputs.tenure,
          deductions: inputs.deductions,
        },
        survival: { salary: 0, expenses: 0, existing_emis: 0, new_emi: inputs.emi },
      })
        .then((response) => {
          if (active) setRemoteLoan({ key, value: toLoanResult(response.loan) });
        })
        .catch(() => {
          if (active && localFallbackEnabled()) setRemoteLoan(null);
        });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [verified, inputs.principal, inputs.emi, inputs.tenure, inputs.deductions]);

  if (session === undefined) {
    return <main className="app-shell py-10" aria-busy="true" />;
  }
  if (session === null) {
    return <MissingCheckSession id={id} />;
  }

  const confirmFigures = async (next: AuditResponse) => {
    const previous = session.audit;
    if (!previous) return;
    setConfirmation(defaultConfirmation("submitting"));
    try {
      const confirmed = await confirmAuditApi({ previous, fields: next.fields });
      const confirmedLoan = loanInputsFromAuditFields(confirmed.fields);
      const uncertain = unconfirmedRequiredFields(confirmed.fields);
      const success = defaultConfirmation(
        uncertain.length === 0 ? "success" : "needs_info",
        uncertain.length === 0
          ? "Confirmed. Your True APR is ready."
          : "Some required figures are still missing. Nothing is calculated until they are confirmed.",
      );
      const updated: CheckSession = {
        ...session,
        loan: confirmedLoan,
        uncertain,
        reviewVersion: session.reviewVersion + 1,
        confirmed: uncertain.length === 0,
        confirmedLoan: uncertain.length === 0 ? confirmedLoan : null,
        confirmation: success,
        audit: sanitizeAuditForSession(confirmed),
        insurancePremium:
          typeof confirmed.fields.bundled_insurance?.value === "number"
            ? confirmed.fields.bundled_insurance.value
            : session.insurancePremium,
      };
      saveCheckSession(updated);
      setSession(updated);
      setConfirmation(success);
    } catch (cause) {
      setConfirmation(
        defaultConfirmation(
          "error",
          cause instanceof Error
            ? cause.message
            : "These figures could not be confirmed. Nothing was calculated.",
        ),
      );
    }
  };

  const result = verified ? selectCurrentValue(localResult, remoteLoan, loanKey) : null;
  const conditions = summarizeLoanConditions(session.audit);
  const extraSentence =
    inputs.deductions > 0 ? (
      <>
        The extra is interest plus {formatINR(inputs.deductions)} taken upfront.
      </>
    ) : (
      <>The extra is the interest over {inputs.tenure} months.</>
    );

  return (
    <div className="min-h-dvh bg-canvas pb-28 sm:pb-16">
      <header className="bg-canvas">
        <div className="app-shell flex h-16 items-center justify-between gap-3 sm:h-[72px]">
          <Link href="/" className="flex min-h-11 min-w-11 items-center gap-2.5 focus-visible:outline-none">
            <Logomark className="size-[26px] shrink-0" />
            <span className="truncate text-[16px] font-semibold tracking-[-0.01em] text-ink">
              ArthaCheck
            </span>
          </Link>
          <div className="flex items-center gap-2">
            {session.sampleLoan && (
              <span className="hidden rounded-full bg-amber-tint px-3 py-1.5 text-[12px] font-medium text-amber-ink sm:block">
                Sample data
              </span>
            )}
            <PrivacyPill active={session.audit !== null} shortLabel="On this device" />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <motion.main
        variants={screenVariants(reduceMotion)}
        initial="initial"
        animate="animate"
        transition={screenTransition(reduceMotion)}
        className="app-shell pt-2"
      >
        <CheckProgress active="cost" />
        <div className="mt-3 hidden sm:block">
          <CheckSteps
            id={id}
            active="cost"
            done={{ cost: verified, risks: session.confirmed, budget: false }}
          />
        </div>

        {verified && result && result.trueApr !== null ? (
          <motion.div {...panelMotion(reduceMotion)} className="mt-9 grid gap-10 xl:mt-9 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] xl:gap-12">
            <div className="order-2 min-w-0 xl:order-1">
              <p className="text-[12px] font-medium tracking-[0.08em] text-muted-ink uppercase">
                Verdict
              </p>
              <h1 className="mt-2 font-serif text-[32px] leading-[1.1] tracking-[-0.02em] text-ink sm:text-[50px] sm:leading-[1.05]">
                {formatINR(result.totalInterestAndFees)} extra for{" "}
                {formatINR(result.netCash)} in hand.
              </h1>
              <p className="mt-3 text-[14px] leading-relaxed text-muted-ink sm:text-[16px]">
                <span className="tabular-figures">{formatINR(inputs.emi)}</span>{" "}
                <span className="sm:hidden">a month</span>
                <span className="hidden sm:inline">every month</span>
                {" for "}
                {inputs.tenure} months. {extraSentence}
              </p>

              <div className="mt-6">
                <ReceiptCard
                  inputs={inputs}
                  result={result}
                  fieldsReady={verified}
                  onEdit={() => router.push(`/?edit-check=${encodeURIComponent(id)}`)}
                  initialBreakdown={undefined}
                  budgetHref={checkBudgetHref(id)}
                  hideRouteActions
                />
              </div>

              <div className="mt-8 border-t border-hairline pt-6">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <h2 className="text-[12px] font-medium tracking-[0.08em] text-muted-ink uppercase">
                    Loan conditions
                  </h2>
                  <span
                    className={`inline-flex min-h-7 items-center rounded-pill px-2.5 text-[12px] font-medium ${conditionChipClass(conditions.tone)}`}
                  >
                    {conditions.statusLabel}
                  </span>
                </div>
                <p className="mt-2 max-w-[58ch] text-[13px] leading-relaxed text-muted-ink">
                  {conditions.detail}
                </p>
                <div className="mt-5 hidden items-center gap-5 sm:flex">
                  <Link
                    href={checkRisksHref(id)}
                    className="group inline-flex min-h-12 items-center rounded-[12px] bg-ink px-7 text-[15px] font-medium text-on-ink transition-colors hover:bg-ink-hover focus-visible:outline-none"
                  >
                    {conditions.label} <CtaArrow />
                  </Link>
                  <button
                    type="button"
                    onClick={() => router.push(`/?edit-check=${encodeURIComponent(id)}`)}
                    className="inline-flex min-h-11 items-center text-[14px] font-medium text-ink underline decoration-underline underline-offset-4 hover:decoration-ink focus-visible:outline-none"
                  >
                    Edit figures
                  </button>
                  <Link
                    href={COMPARE_ROUTE}
                    className="inline-flex min-h-11 items-center text-[14px] font-medium text-ink underline decoration-underline underline-offset-4 hover:decoration-ink focus-visible:outline-none"
                  >
                    Compare
                  </Link>
                </div>
              </div>
            </div>
            <div className="order-1 mt-4 min-w-0 xl:order-2 xl:mt-0 xl:self-start">
              <AprPanel
                result={result}
                fieldsReady={verified}
                inputs={inputs}
                advertisedRate={loan?.advertisedRate ?? null}
                variant="receipt"
              />
            </div>
          </motion.div>
        ) : session.audit && needsConfirmation ? (
          <motion.div {...panelMotion(reduceMotion)} className="mt-9">
            <div className="grid gap-8 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] xl:items-start xl:gap-12">
              <div className="min-w-0">
                <p className="text-[12px] font-medium tracking-[0.08em] text-muted-ink uppercase">
                  Verdict · awaiting confirmation
                </p>
                <h1 className="mt-2 max-w-[18ch] font-serif text-[32px] leading-[1.1] tracking-[-0.02em] text-ink sm:text-[50px] sm:leading-[1.05]">
                  One tap from your true cost.
                </h1>
                <p className="mt-3 max-w-[54ch] text-[14px] leading-relaxed text-muted-ink sm:text-[16px]">
                  We read the offer. Confirm the three required figures to unlock your True APR,
                  cash in hand and total payback. Nothing is calculated until then.
                </p>
                <p className="mt-4 inline-flex items-center gap-2 rounded-pill border border-hairline bg-surface px-3 py-1.5 text-[12px] font-medium text-amber-ink">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-amber" />
                  Confirmation required before the math runs
                </p>
              </div>
              <div className="min-w-0">
                <AprPanel
                  result={null}
                  fieldsReady={false}
                  inputs={inputs}
                  advertisedRate={loan?.advertisedRate ?? null}
                  variant="receipt"
                  emptyMessage="Confirm the three required figures to unlock your True APR, cash in hand and total payback."
                />
                <p className="mt-3 text-[12px] leading-relaxed text-muted-ink">
                  The card stays blank until confirmation. We do not estimate a rate from
                  unverified figures.
                </p>
              </div>
            </div>

            <div className="mt-10">
              <FieldReviewWorkspace
                key={session.reviewVersion}
                audit={session.audit}
                sourceType={session.audit.source_type}
                confirmation={confirmation}
                initialOverrides={{
                  principal: session.loan.principal,
                  emi: session.loan.emi,
                  tenure: session.loan.tenure,
                  deductions: session.loan.deductions,
                  advertised_rate: session.loan.advertisedRate,
                }}
                onConfirm={confirmFigures}
                onNeedsInfo={(message) =>
                  setConfirmation(defaultConfirmation("needs_info", message))
                }
                onOpenCitation={setSelectedCitation}
              />
            </div>
          </motion.div>
        ) : (
          <div className="mt-9 max-w-[62ch]">
            <p className="text-[12px] font-medium tracking-[0.08em] text-muted-ink uppercase">
              Verdict
            </p>
            <h1 className="mt-2 font-serif text-[32px] leading-[1.1] tracking-[-0.02em] text-ink sm:text-[50px] sm:leading-[1.05]">
              These figures need attention first.
            </h1>
            <p className="mt-3 text-[14px] leading-relaxed text-muted-ink sm:text-[15px]">
              {session.audit !== null
                ? "Some required figures still need confirmation before the math runs. Nothing is assumed."
                : "The sanctioned amount, monthly EMI and tenure are missing or invalid. Nothing is assumed."}{" "}
              <Link
                href={
                  session.audit !== null
                    ? `/?edit-check=${encodeURIComponent(id)}`
                    : "/"
                }
                className="text-ink underline underline-offset-4"
              >
                {session.audit !== null ? "Review figures →" : "Enter figures →"}
              </Link>
            </p>
            <div className="mt-6">
              <Link
                href={checkBudgetHref(id)}
                className="inline-flex min-h-11 items-center px-2 text-[13px] font-medium text-ink underline decoration-underline underline-offset-4 hover:decoration-ink focus-visible:outline-none"
              >
                Skip to affordability →
              </Link>
            </div>
          </div>
        )}
      </motion.main>

      {session.audit && selectedCitation && (
        <ClauseViewer
          target={selectedCitation}
          file={getAuditFile(id)}
          sourceLabel={session.audit.source_label}
          onClose={() => setSelectedCitation(null)}
        />
      )}

      {verified && result && result.trueApr !== null && <CostStickyBar id={id} />}
    </div>
  );
}
