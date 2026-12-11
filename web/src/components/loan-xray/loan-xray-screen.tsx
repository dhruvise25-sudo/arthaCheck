"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { useRouter } from "next/navigation";
import {
  expandMotion,
  pressMotion,
  screenTransition,
  screenVariants,
  useReducedMotionSafe,
} from "@/lib/motion-presets";
import { StartScreen, type StartIntent } from "./start-screen";
import { EMPTY_MANUAL_VALUES, SAMPLE_MANUAL_VALUES, type ManualValues } from "./manual-form";
import { Logomark } from "./logomark";
import { PrivacyPill } from "./privacy-pill";
import { RbiAuditPanel } from "./rbi-audit-panel";
import { ClauseViewer } from "./clause-viewer";
import { calculateReceipt, type ReceiptInputs } from "@/lib/receipt";
import { canCalculateLoan, enteredField } from "@/lib/values";
import { auditBudgetHref } from "@/lib/routes";
import {
  auditDocumentApi,
  computeFinanceApi,
  confirmAuditApi,
  localFallbackEnabled,
} from "@/lib/api-client";
import { auditResponseFlags, toLoanResult } from "@/lib/m8-adapters";
import {
  checkCostHref,
  createCheckSession,
  defaultConfirmation,
  INITIAL_CONFIRMATION,
  isCheckId,
  loadCheckSession,
  loanInputsEqual,
  loanInputsFromAuditFields,
  sanitizeAuditForSession,
  saveCheckSession,
  type ConfirmationState,
  type EntryMethod,
} from "@/lib/check-session";
import {
  unconfirmedRequiredFields,
  type CitationTarget,
} from "@/lib/field-review";
import { REQUIRED_FIELD_NAMES, type ReviewFieldName } from "@/lib/review-fields";
import { financeRequestKey, selectCurrentValue, type KeyedValue } from "@/lib/finance-freshness";
import type { AuditResponse, OcrSpan, SourceType } from "@/lib/m8-types";
import { saveAuditSession } from "@/lib/audit-session";
import { rememberAuditFile } from "@/lib/audit-file-store";
import { FieldReviewWorkspace } from "./verification-card";
import { ThemeToggle } from "@/components/ui/theme-toggle";

type View = "entry" | "audit";

function extractFigure(text: string, pattern: RegExp): number | null {
  const match = pattern.exec(text);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(value) && value > 0 ? value : null;
}

const EMI_PATTERN = /(?:EMI|equated monthly instal(?:l)?ment)[^\d]{0,16}(?:Rs\.?|₹)?\s*([\d,]+)/i;
const PRINCIPAL_PATTERN = /(?:sanctioned amount|loan amount)[^\d]{0,16}(?:Rs\.?|₹)?\s*([\d,]+)/i;
const AUDIT_FIELD_FOR_MANUAL: Record<keyof ManualValues, ReviewFieldName | null> = {
  amount: "principal",
  emi: "emi",
  tenure: "tenure",
  deductions: "deductions",
  advertisedRate: "advertised_rate",
};

export function LoanXRayScreen() {
  const router = useRouter();
  const [view, setView] = React.useState<View>("entry");
  const [intent, setIntent] = React.useState<StartIntent>("numbers");
  const [values, setValues] = React.useState<ManualValues>(EMPTY_MANUAL_VALUES);
  const [sampleLoaded, setSampleLoaded] = React.useState(false);
  const [auditResponse, setAuditResponse] = React.useState<AuditResponse | null>(null);
  const [auditError, setAuditError] = React.useState<string | null>(null);
  const [auditing, setAuditing] = React.useState(false);
  const auditInFlight = React.useRef(false);
  const [remoteLoan, setRemoteLoan] = React.useState<
    KeyedValue<ReturnType<typeof toLoanResult>> | null
  >(null);
  const [auditFile, setAuditFile] = React.useState<File | null>(null);
  const [auditEmi, setAuditEmi] = React.useState<number | null>(null);
  const [auditPrincipal, setAuditPrincipal] = React.useState<number | null>(null);
  const [selectedCitation, setSelectedCitation] = React.useState<CitationTarget | null>(null);
  const [findingsOpen, setFindingsOpen] = React.useState(false);
  const [reviewVersion, setReviewVersion] = React.useState(0);
  const [uncertainRequired, setUncertainRequired] = React.useState<ReviewFieldName[]>([]);
  const [entryMethod, setEntryMethod] = React.useState<EntryMethod>("numbers");
  const [confirmation, setConfirmation] =
    React.useState<ConfirmationState>(INITIAL_CONFIRMATION);
  const [scrubbed, setScrubbed] = React.useState(false);
  // Session sync: mirrors eligible in-memory loan state into the opaque
  // tab-scoped check session so /check/[id]/* destinations can render it.
  const mountCheckId = React.useRef<string | null>(null);
  const reduceMotion = useReducedMotionSafe();

  const fields = React.useMemo(
    () => ({
      principal: enteredField(values.amount),
      emi: enteredField(values.emi),
      tenure: enteredField(values.tenure),
    }),
    [values.amount, values.emi, values.tenure],
  );
  const fieldsReady = canCalculateLoan(fields);

  const inputs: ReceiptInputs = React.useMemo(
    () => ({
      principal: values.amount ?? 0,
      emi: values.emi ?? 0,
      tenure: values.tenure ?? 0,
      deductions: values.deductions ?? 0,
    }),
    [values.amount, values.emi, values.tenure, values.deductions],
  );

  // Only principal, EMI and tenure can block the math. Optional fees and rate
  // never do, and a missing required value is never silently assumed.
  const verified = Boolean(fieldsReady && uncertainRequired.length === 0);
  const localResult = React.useMemo(
    () => (verified ? calculateReceipt(inputs) : null),
    [verified, inputs],
  );
  const loanKey = React.useMemo(
    () => financeRequestKey([inputs.principal, inputs.emi, inputs.tenure, inputs.deductions]),
    [inputs.principal, inputs.emi, inputs.tenure, inputs.deductions],
  );
  // The verified local engine renders the current inputs immediately. A
  // backend result is promoted only while its request key still matches, so a
  // slower response for older inputs can never replace newer figures.
  const result = verified ? selectCurrentValue(localResult, remoteLoan, loanKey) : null;
  const resultValid = Boolean(verified && result && result.trueApr !== null);

  // Authoritative figures come from the Python service. The verified local
  // engine renders immediately; a backend result is promoted only while its
  // request key still matches the current inputs.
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
      // The Python engine works in whole rupees (golden vectors). Keep paise
      // in the review UI, but normalise at this boundary so precise EMIs still
      // get an authoritative backend result instead of a schema rejection.
      const wholeRupeeEmi = Math.round(inputs.emi);
      computeFinanceApi({
        loan: {
          principal: inputs.principal,
          emi: wholeRupeeEmi,
          tenure: inputs.tenure,
          deductions: inputs.deductions,
        },
        survival: {
          salary: 0,
          expenses: 0,
          existing_emis: 0,
          new_emi: wholeRupeeEmi,
        },
      })
        .then((finance) => {
          if (!active) return;
          setRemoteLoan({ key, value: toLoanResult(finance.loan) });
        })
        .catch(() => {
          if (!active) return;
          setRemoteLoan(null);
          if (!localFallbackEnabled()) setRemoteLoan(null);
        });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [verified, inputs.principal, inputs.emi, inputs.tenure, inputs.deductions]);

  React.useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [view]);

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const editCheck = params.get("edit-check");
    if (editCheck && isCheckId(editCheck)) {
      const session = loadCheckSession(editCheck);
      if (session) {
        mountCheckId.current = session.id;
        const frame = window.requestAnimationFrame(() => {
          setValues((current) => ({
            ...current,
            amount: session.loan.principal ?? current.amount,
            emi: session.loan.emi ?? current.emi,
            tenure: session.loan.tenure ?? current.tenure,
            deductions: session.loan.deductions ?? current.deductions,
            advertisedRate: session.loan.advertisedRate ?? current.advertisedRate,
          }));
          setSampleLoaded(session.sampleLoan);
          if (session.audit) {
            setAuditResponse(session.audit);
            setUncertainRequired(session.uncertain);
            setReviewVersion(session.reviewVersion);
            setEntryMethod(session.entryMethod);
            setConfirmation(
              session.confirmation.status === "submitting"
                ? defaultConfirmation("editing")
                : session.confirmation,
            );
          }
          setIntent("numbers");
          setView("entry");
        });
        return () => window.cancelAnimationFrame(frame);
      }
    }
    if (params.get("edit") !== "1") return;
    const emi = Number(params.get("emi") ?? NaN);
    const principal = Number(params.get("principal") ?? NaN);
    const tenure = Number(params.get("tenure") ?? NaN);
    const deductions = Number(params.get("deductions") ?? NaN);
    // Legacy financial query (?edit=1&emi=…): migrate once into an opaque
    // tab-scoped session so a refresh recovers the figures without leaving
    // them in the address bar. Opaque ?edit-check=… stays as-is.
    if ([emi, principal, tenure, deductions].some((n) => Number.isFinite(n) && n > 0)) {
      const session = createCheckSession({
        principal: Number.isFinite(principal) && principal > 0 ? principal : null,
        emi: Number.isFinite(emi) && emi > 0 ? emi : null,
        tenure: Number.isFinite(tenure) && tenure > 0 ? tenure : null,
        deductions: Number.isFinite(deductions) && deductions >= 0 ? deductions : null,
      });
      mountCheckId.current = session.id;
      window.history.replaceState(null, "", `/?edit-check=${encodeURIComponent(session.id)}`);
    } else {
      window.history.replaceState(null, "", window.location.pathname);
    }
    const frame = window.requestAnimationFrame(() => {
      setValues((current) => ({
        ...current,
        amount: Number.isFinite(principal) && principal > 0 ? principal : current.amount,
        emi: Number.isFinite(emi) && emi > 0 ? emi : current.emi,
        tenure: Number.isFinite(tenure) && tenure > 0 ? tenure : current.tenure,
        deductions:
          Number.isFinite(deductions) && deductions >= 0 ? deductions : current.deductions,
      }));
      setIntent("numbers");
      setView("entry");
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // Mirrors eligible loan state into the mount check session (no visual change).
  // Confirmation is only preserved while the confirmed snapshot still matches;
  // editing any figure invalidates it instead of silently reusing the old result.
  React.useEffect(() => {
    const hasFigures =
      values.amount !== null ||
      values.emi !== null ||
      values.tenure !== null ||
      values.deductions !== null ||
      values.advertisedRate !== null;
    if (!hasFigures) return;
    if (!mountCheckId.current) {
      mountCheckId.current = createCheckSession().id;
    }
    const id = mountCheckId.current;
    const existing = loadCheckSession(id);
    if (!existing) return;
    const loan = {
      principal: values.amount,
      emi: values.emi,
      tenure: values.tenure,
      deductions: values.deductions,
      advertisedRate: values.advertisedRate,
    };
    const stillConfirmed =
      confirmation.status === "success" &&
      uncertainRequired.length === 0 &&
      loanInputsEqual(loan, existing.confirmedLoan);
    saveCheckSession({
      ...existing,
      loan,
      uncertain: uncertainRequired,
      reviewVersion,
      confirmed: stillConfirmed,
      confirmedLoan: stillConfirmed ? existing.confirmedLoan : null,
      confirmation:
        stillConfirmed || confirmation.status !== "success"
          ? confirmation
          : defaultConfirmation("editing"),
      entryMethod: auditResponse ? entryMethod : "numbers",
      audit: sanitizeAuditForSession(auditResponse),
      insurancePremium:
        typeof auditResponse?.fields.bundled_insurance?.value === "number"
          ? auditResponse.fields.bundled_insurance.value
          : existing.insurancePremium,
      sampleLoan: sampleLoaded,
    });
  }, [
    values.amount,
    values.emi,
    values.tenure,
    values.deductions,
    values.advertisedRate,
    sampleLoaded,
    auditResponse,
    uncertainRequired,
    reviewVersion,
    entryMethod,
    confirmation,
  ]);

  const handleFieldChange = (key: keyof ManualValues, value: number | null) => {    setValues((current) => ({ ...current, [key]: value }));
    const fieldName = AUDIT_FIELD_FOR_MANUAL[key];
    if (fieldName && REQUIRED_FIELD_NAMES.includes(fieldName)) {
      setUncertainRequired((current) => current.filter((name) => name !== fieldName));
    }
  };

  const handleTrySample = () => {
    setValues(SAMPLE_MANUAL_VALUES);
    setSampleLoaded(true);
    setIntent("numbers");
    setView("entry");
    window.scrollTo({ top: 0, behavior: "auto" });
  };

  const handleClearSample = () => {
    setValues(EMPTY_MANUAL_VALUES);
    setSampleLoaded(false);
  };

  const handleSeeCost = () => {
    if (!mountCheckId.current) {
      mountCheckId.current = createCheckSession().id;
    }
    const id = mountCheckId.current;
    // Manual entry is validated on this screen, so it is confirmed by the
    // explicit "See what this costs" action — no document review gate.
    const loan = {
      principal: values.amount,
      emi: values.emi,
      tenure: values.tenure,
      deductions: values.deductions,
      advertisedRate: values.advertisedRate,
    };
    const existing = loadCheckSession(id);
    if (existing) {
      const success = defaultConfirmation("success", null);
      saveCheckSession({
        ...existing,
        loan,
        uncertain: [],
        confirmed: true,
        confirmedLoan: loan,
        confirmation: success,
        entryMethod: existing.audit ? existing.entryMethod : "numbers",
      });
      setConfirmation(success);
    }
    router.push(checkCostHref(id));
  };

  const handleCompare = () => {
    router.push("/compare");
  };

  const handleAudit = async (
    text: string,
    sourceLabel: string,
    file: File | null,
    sourceType: SourceType,
    redactedImageBase64?: string,
    ocrSpans?: OcrSpan[],
  ) => {
    if (auditInFlight.current) return;
    auditInFlight.current = true;
    if (!mountCheckId.current) {
      mountCheckId.current = createCheckSession().id;
    }
    // Keep the original bytes only for this tab so citation highlights survive
    // the move to the shared cost/risks routes. Never persisted.
    rememberAuditFile(mountCheckId.current, file);
    // No sample figures are substituted for a missing extraction. An unknown
    // value stays unknown until the user confirms or enters it.
    const emi = values.emi ?? extractFigure(text, EMI_PATTERN);
    const principal = values.amount ?? extractFigure(text, PRINCIPAL_PATTERN);
    if (sourceLabel.startsWith("Sample KFS")) {
      setValues(SAMPLE_MANUAL_VALUES);
      setSampleLoaded(true);
    }
    setAuditError(null);
    setAuditing(true);
    setAuditFile(file);
    setAuditEmi(emi);
    setAuditPrincipal(principal);
    setSelectedCitation(null);
    setFindingsOpen(false);
    setEntryMethod(sourceType === "pasted_text" ? "paste" : "upload");
    setConfirmation(defaultConfirmation("editing"));
    setReviewVersion((current) => current + 1);
    try {
      const response = await auditDocumentApi({
        source_label: sourceLabel,
        source_type: sourceType,
        text,
        redacted_image_base64: redactedImageBase64,
        image_mime_type: redactedImageBase64 ? "image/png" : undefined,
        ocr_spans: ocrSpans,
      });
      setAuditResponse(response);
      const fieldsByName = response.fields as unknown as Record<string, {
        confidence: string;
        value: number | null;
      }>;
      const high = (name: string, fallback: number | null) =>
        fieldsByName[name]?.confidence === "high" && fieldsByName[name]?.value !== null
          ? fieldsByName[name].value
          : fallback;
      setValues((current) => ({
        ...current,
        amount: high("principal", current.amount),
        emi: high("emi", current.emi),
        tenure: high("tenure", current.tenure),
        deductions: high("deductions", current.deductions),
        advertisedRate: high("advertised_rate", current.advertisedRate),
      }));
      setUncertainRequired(unconfirmedRequiredFields(response.fields));
      setView("audit");
    } catch (cause) {
      setAuditResponse(null);
      setAuditError(
        cause instanceof Error
          ? cause.message
          : "The audit service could not be reached. No result was simulated.",
      );
      setView("entry");
    } finally {
      auditInFlight.current = false;
      setAuditing(false);
    }
  };

  const applyConfirmedAudit = async (next: AuditResponse) => {
    const previous = auditResponse;
    if (!previous) {
      setConfirmation(
        defaultConfirmation(
          "error",
          "The extracted figures are no longer available. Upload the offer again.",
        ),
      );
      return;
    }
    setConfirmation(defaultConfirmation("submitting"));
    try {
      const confirmed = await confirmAuditApi({ previous, fields: next.fields });
      const loan = loanInputsFromAuditFields(confirmed.fields);
      const uncertain = unconfirmedRequiredFields(confirmed.fields);
      const success = defaultConfirmation(
        uncertain.length === 0 ? "success" : "needs_info",
        uncertain.length === 0
          ? "Confirmed. Opening your loan cost…"
          : "Some required figures are still missing. Nothing is calculated until they are confirmed.",
      );
      setAuditResponse(confirmed);
      setValues((current) => ({
        ...current,
        amount: loan.principal ?? current.amount,
        emi: loan.emi ?? current.emi,
        tenure: loan.tenure ?? current.tenure,
        deductions: loan.deductions ?? current.deductions,
        advertisedRate: loan.advertisedRate ?? current.advertisedRate,
      }));
      setUncertainRequired(uncertain);
      setReviewVersion((current) => current + 1);
      setConfirmation(success);
      if (uncertain.length > 0) return;

      if (!mountCheckId.current) {
        mountCheckId.current = createCheckSession().id;
      }
      const id = mountCheckId.current;
      const existing = loadCheckSession(id);
      if (existing) {
        saveCheckSession({
          ...existing,
          loan,
          uncertain,
          reviewVersion: existing.reviewVersion + 1,
          confirmed: true,
          confirmedLoan: loan,
          confirmation: success,
          entryMethod,
          audit: sanitizeAuditForSession(confirmed),
          insurancePremium:
            typeof confirmed.fields.bundled_insurance?.value === "number"
              ? confirmed.fields.bundled_insurance.value
              : existing.insurancePremium,
        });
      }
      router.push(checkCostHref(id));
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

  const goBudget = () => {
    if (auditResponse) saveAuditSession(auditResponse);
    window.location.assign(
      auditBudgetHref(auditEmi ?? 0, auditPrincipal ?? 0, result?.trueApr ?? null, {
        tenure: values.tenure,
        deductions: values.deductions,
        findings: auditResponse
          ? auditResponse.flags.map((flag) => ({ family: flag.family, status: flag.status }))
          : [],
        insurancePremium:
          auditResponse?.fields.bundled_insurance.value ??
          null,
      }),
    );
  };

  return (
    <div className="min-h-dvh bg-canvas">
      <header className="bg-canvas">
        <div className="app-shell flex h-16 items-center justify-between gap-3 sm:h-[72px]">
          <div className="flex min-w-0 items-center gap-2.5">
            <Logomark className="size-[26px] shrink-0" />
            <span className="truncate text-[16px] font-semibold tracking-[-0.01em] text-ink">
              ArthaCheck
            </span>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <PrivacyPill active={scrubbed} shortLabel="On this device" />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <AnimatePresence mode="popLayout" initial={false}>
        {view === "entry" && (
          <motion.main
            key="entry"
            variants={screenVariants(reduceMotion)}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={screenTransition(reduceMotion)}
          >
            <StartScreen
              intent={intent}
              onIntentChange={setIntent}
              values={values}
              onFieldChange={handleFieldChange}
              sampleLoaded={sampleLoaded}
              onClearSample={handleClearSample}
              onTrySample={handleTrySample}
              onCompare={handleCompare}
              onSeeCost={handleSeeCost}
              verified={verified}
              resultValid={resultValid}
              auditing={auditing}
              auditError={auditError}
              result={result}
              inputs={inputs}
              onAudit={handleAudit}
              onScrubStateChange={setScrubbed}
            />
          </motion.main>
        )}

        {view === "audit" && auditResponse && (
          <motion.main
            key="audit"
            variants={screenVariants(reduceMotion)}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={screenTransition(reduceMotion)}
            className="app-shell pt-5 pb-28 sm:pt-6 xl:pb-12"
          >
            {auditResponse.integrity?.state === "template" && (
              <button className="mb-4 min-h-12 underline" onClick={() => setView("entry")}>Choose another document</button>
            )}
            <FieldReviewWorkspace
              key={reviewVersion}
              audit={auditResponse}
              sourceType={auditResponse.source_type}
              confirmation={confirmation}
              onConfirm={applyConfirmedAudit}
              onNeedsInfo={(message) =>
                setConfirmation(defaultConfirmation("needs_info", message))
              }
              onOpenCitation={setSelectedCitation}
            />

            {auditResponse.integrity?.state !== "template" && <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-hairline pt-6">
              <motion.button
                type="button"
                data-testid="toggle-findings"
                onClick={() => setFindingsOpen((current) => !current)}
                {...pressMotion(reduceMotion)}
                className="inline-flex min-h-12 items-center rounded-[14px] border border-hairline bg-surface px-5 text-[13px] font-medium text-ink transition-colors hover:bg-sandbox focus-visible:outline-none"
              >
                {findingsOpen ? "Hide audit findings" : "Review RBI audit findings"}
              </motion.button>
              <p className="max-w-[46ch] text-[12px] leading-relaxed text-muted-ink">
                {findingsOpen
                  ? "Findings reflect the cited clause text, not your corrections above."
                  : "Check the figures above first. The findings stay here until you need them."}
              </p>
            </div>}

            <AnimatePresence initial={false}>
              {findingsOpen && (
                <motion.div
                  key="findings"
                  {...expandMotion(reduceMotion)}
                  style={{ transformOrigin: "top center" }}
                  className="overflow-hidden"
                >
                  <div className="mt-6">
                    <RbiAuditPanel
                      flags={auditResponseFlags(auditResponse)}
                      checks={auditResponse.deterministic_checks.map((check) => ({
                        ...check,
                        citationId: check.citation_id as never,
                      }))}
                      sourceLabel={auditResponse.source_label}
                      aiStatus={auditResponse.ai_status}
                      notes={auditResponse.notes}
                      emi={auditEmi}
                      hasSourceDocument={Boolean(auditFile)}
                      onBack={() => setView("entry")}
                      onOpenCitation={setSelectedCitation}
                      onBudget={goBudget}
                    />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <AnimatePresence>
              {selectedCitation && (
                <ClauseViewer
                  target={selectedCitation}
                  file={auditFile}
                  sourceLabel={auditResponse.source_label}
                  onClose={() => setSelectedCitation(null)}
                />
              )}
            </AnimatePresence>
          </motion.main>
        )}
      </AnimatePresence>
    </div>
  );
}
