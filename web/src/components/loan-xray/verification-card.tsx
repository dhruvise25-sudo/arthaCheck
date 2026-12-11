"use client";

import { IntegrityPanel } from "./integrity-report";

import * as React from "react";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { Check, FileText, Pencil } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { ConfirmationState } from "@/lib/check-session";
import {
  checkPopMotion,
  pressMotion,
  progressFillMotion,
  riseChild,
  staggerParent,
} from "@/lib/motion-presets";
import {
  citationTargetFromField,
  derivedComponentLabel,
  derivedComponents,
  draftForField,
  formatComponentValue,
  formatReviewValue,
  hasEditedDraft,
  parseReviewInput,
  reviewConfidenceLabel,
  type CitationTarget,
} from "@/lib/field-review";
import {
  FIELD_LABELS,
  REQUIRED_FIELD_NAMES,
  REVIEW_GROUPS,
  type ReviewFieldName,
} from "@/lib/review-fields";
import type { AuditResponse, ExtractedField, SourceType } from "@/lib/m8-types";

function parseCorrection(raw: string): number | null | "invalid" {
  const cleaned = raw.replace(/[₹,%,\s]/g, "");
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : "invalid";
}

export function FieldReviewWorkspace({
  audit,
  sourceType,
  confirmation,
  initialOverrides,
  onConfirm,
  onNeedsInfo,
  onOpenCitation,
}: {
  audit: AuditResponse;
  sourceType: SourceType;
  confirmation?: ConfirmationState;
  /** Values edited on Start after extraction. They prefill the review so the
   *  user confirms what they actually see, without rewriting provenance. */
  initialOverrides?: Partial<Record<ReviewFieldName, number | null>>;
  onConfirm: (next: AuditResponse) => void | Promise<void>;
  onNeedsInfo?: (message: string) => void;
  onOpenCitation: (target: CitationTarget) => void;
}) {
  const fieldsByName = audit.fields as unknown as Record<string, ExtractedField>;
  const [drafts, setDrafts] = React.useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.keys(FIELD_LABELS).map((name) => {
        const fieldName = name as ReviewFieldName;
        const override = initialOverrides?.[fieldName];
        const base = draftForField(fieldsByName[fieldName]);
        return [name, override !== undefined && override !== null ? String(override) : base];
      }),
    ),
  );
  const [selected, setSelected] = React.useState<ReviewFieldName>("principal");
  const [localError, setLocalError] = React.useState<string | null>(null);
  const reduceMotion = useReducedMotion();
  const busy = confirmation?.status === "submitting";
  const succeeded = confirmation?.status === "success";
  const statusMessage =
    localError ??
    confirmation?.message ??
    (confirmation?.status === "needs_info"
      ? "Some required figures still need your attention."
      : null);

  const selectedField = fieldsByName[selected];
  const selectedTarget = citationTargetFromField(selected, selectedField, sourceType);
  const selectedComponents = derivedComponents(selectedField?.source);

  // Required-field progress (display only — gating unchanged in confirm()).
  // A field counts as ready when its draft parses to a positive number.
  const requiredReady = REQUIRED_FIELD_NAMES.filter((name) => {
    const parsed = parseCorrection(drafts[name] ?? "");
    return typeof parsed === "number" && parsed > 0;
  }).length;
  const requiredTotal = REQUIRED_FIELD_NAMES.length;

  const confirm = async () => {
    if (busy || succeeded) return;
    setLocalError(null);
    const missing = REQUIRED_FIELD_NAMES.filter((name) => {
      const parsed = parseCorrection(drafts[name] ?? "");
      return typeof parsed !== "number" || parsed <= 0;
    });
    if (missing.length > 0) {
      const message = `Enter the sanctioned amount, monthly EMI and tenure before calculating. Still missing: ${missing
        .map((name) => FIELD_LABELS[name])
        .join(", ")}. Nothing is assumed.`;
      setLocalError(message);
      onNeedsInfo?.(message);
      return;
    }
    if (Object.values(drafts).some((raw) => parseCorrection(raw) === "invalid")) {
      const message =
        "Use a positive number in each field you edit. Blank optional fields stay blank.";
      setLocalError(message);
      onNeedsInfo?.(message);
      return;
    }
    const fields = { ...audit.fields } as unknown as Record<string, ExtractedField>;
    for (const name of Object.keys(FIELD_LABELS) as ReviewFieldName[]) {
      const parsed = parseCorrection(drafts[name] ?? "");
      const current = fields[name];
      fields[name] = {
        ...current,
        value: parsed === "invalid" ? current.value : parsed,
        // A blank optional field stays a missing `verify` field: it is never
        // turned into a zero or used as if it had been read from the KFS.
        confidence: parsed === null ? "verify" : "high",
        requires_confirmation: parsed === null,
      };
    }
    const requiredRemaining = REQUIRED_FIELD_NAMES.filter((name) => {
      const field = fields[name];
      return !field || field.value === null || field.value <= 0;
    });
    const next: AuditResponse = {
      ...audit,
      fields: fields as unknown as AuditResponse["fields"],
      needs_verification: requiredRemaining,
      math_ready: requiredRemaining.length === 0,
    };
    try {
      await onConfirm(next);
    } catch (cause) {
      // The parent normally owns API errors and writes the session state. This
      // fallback keeps an unexpected rejection observable rather than silent.
      setLocalError(
        cause instanceof Error ? cause.message : "These figures could not be confirmed.",
      );
    }
  };

  if (audit.integrity?.state === "template") {
    return <section className="surface-card p-6"><h2 className="font-serif text-3xl">Unfilled KFS Template Detected</h2><p>Upload a completed statement to verify loan amounts and repayment terms.</p></section>;
  }

  return (
    <motion.section
      aria-labelledby="review-heading"
      aria-busy={busy}
      data-testid="verification-card"
      data-confirmation-state={confirmation?.status ?? "editing"}
      className="surface-card overflow-hidden"
      variants={staggerParent(reduceMotion)}
      initial="initial"
      animate="animate"
    >
      {audit.integrity && <IntegrityPanel report={audit.integrity} />}
      <div className="border-b border-hairline px-5 py-6 sm:px-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="review-heading" className="font-serif text-[32px] leading-[1.1] text-ink sm:text-[38px]">
              Check what we read.
            </h2>
            <p className="mt-2 max-w-[62ch] text-[13px] leading-relaxed text-label">
              Every figure below came from {audit.source_label}. Edit anything that looks wrong,
              then confirm. Confirmation unlocks your True APR and cost — we do not calculate until
              the three required figures are confirmed, and nothing is guessed.
            </p>
          </div>
          <span className="rounded-pill border border-hairline bg-sandbox px-3 py-1.5 text-[11px] font-medium text-muted-ink">
            {audit.source_label}
          </span>
        </div>
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={requiredTotal}
          aria-valuenow={requiredReady}
          aria-label={`${requiredReady} of ${requiredTotal} required figures ready`}
          className="mt-4"
        >
          <div className="flex items-center justify-between gap-3">
            <p className="text-[12px] font-medium text-amber-ink" aria-live="polite">
              {requiredReady} of {requiredTotal} required ready — confirm to unlock the True APR.
            </p>
            <p className="tabular-figures shrink-0 text-[11px] text-muted-ink">
              {requiredReady}/{requiredTotal}
            </p>
          </div>
          <div
            aria-hidden="true"
            className="mt-2 h-1 overflow-hidden rounded-full bg-sandbox"
          >
            <motion.div
              className="h-full w-full origin-left rounded-full bg-mint"
              initial={false}
              {...progressFillMotion(reduceMotion, requiredReady / requiredTotal)}
            />
          </div>
        </div>
        <p className="mt-3 text-[11px] leading-relaxed text-muted-ink">
          Only the three loan figures can block the calculation. Detected personal data was
          redacted locally — redaction, not guaranteed anonymization.
        </p>
      </div>

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 px-5 py-1 sm:px-7">
          {REVIEW_GROUPS.map((group) => (
            <motion.div
              key={group.title}
              variants={riseChild(reduceMotion)}
              className="border-b border-divider py-5 last:border-b-0"
            >
              <h3 className="text-[13px] font-semibold text-ink">{group.title}</h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-ink">{group.note}</p>
              <div className="mt-3 space-y-2">
                {group.fields.map((name) => {
                  const field = fieldsByName[name];
                  const raw = drafts[name] ?? "";
                  const edited = hasEditedDraft(field, raw);
                  const state = reviewConfidenceLabel(field);
                  const target = citationTargetFromField(name, field, sourceType);
                  return (
                    <motion.div
                      key={name}
                      variants={riseChild(reduceMotion)}
                      className="rounded-[12px] border border-hairline bg-field px-3.5 py-3 sm:px-4"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <label htmlFor={`review-${name}`} className="text-[12px] font-medium text-label">
                          {FIELD_LABELS[name]}
                        </label>
                        <span
                          data-testid={`field-state-${name}`}
                          className={`inline-flex items-center gap-1 rounded-pill px-2 py-0.5 text-[10px] font-medium tracking-[0.02em] ${
                            state === "Verify"
                              ? "bg-amber-tint text-amber-ink"
                              : state === "Confident"
                                ? "bg-mint/20 text-mint-ink"
                                : "bg-sandbox text-muted-ink"
                          }`}
                        >
                          {state === "Confident" && !reduceMotion ? (
                            <motion.span
                              key={`check-${name}`}
                              {...checkPopMotion(reduceMotion)}
                              className="flex items-center"
                              aria-hidden="true"
                            >
                              <Check className="size-2.5" />
                            </motion.span>
                          ) : state === "Confident" ? (
                            <Check className="size-2.5" aria-hidden="true" />
                          ) : null}
                          {state}
                        </span>
                        {edited && (
                          <span
                            data-testid={`field-edited-${name}`}
                            className="inline-flex items-center gap-1 rounded-pill border border-hairline bg-surface px-2 py-0.5 text-[10px] font-medium text-ink"
                          >
                            <Pencil className="size-2.5" aria-hidden="true" /> Edited
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
                        <Input
                          id={`review-${name}`}
                          data-testid={`field-input-${name}`}
                          inputMode="decimal"
                          value={raw}
                          placeholder="—"
                          disabled={busy || succeeded}
                          onChange={(event) =>
                            setDrafts((current) => ({ ...current, [name]: event.target.value }))
                          }
                          onFocus={() => setSelected(name)}
                          className="h-12 rounded-[12px] border-border-strong bg-surface px-3 text-[15px] tabular-figures focus-visible:border-ink focus-visible:ring-2 focus-visible:ring-ink/15 disabled:cursor-not-allowed disabled:opacity-60"
                        />
                        <div className="min-w-0 sm:w-[44%]">
                          {derivedComponents(field?.source).length > 0 ? (
                            <button
                              type="button"
                              data-testid={`field-source-${name}`}
                              onClick={() => setSelected(name)}
                              className="inline-flex min-h-12 w-full items-center gap-1.5 rounded-[12px] px-1 text-left text-[11px] font-medium text-ink underline decoration-hairline underline-offset-4 hover:decoration-ink focus-visible:outline-none"
                            >
                              <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">View components</span>
                            </button>
                          ) : (
                          <button
                            type="button"
                            data-testid={`field-source-${name}`}
                            onClick={() => {
                              setSelected(name);
                              onOpenCitation(target);
                            }}
                            className="inline-flex min-h-12 w-full items-center gap-1.5 rounded-[12px] px-1 text-left text-[11px] font-medium text-ink underline decoration-hairline underline-offset-4 hover:decoration-ink focus-visible:outline-none"
                          >
                            <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">
                              {target.clauseQuote ? "View source" : "No quote captured"}
                            </span>
                            {field?.source?.page ? (
                              <span className="tabular-figures shrink-0 text-muted-ink no-underline">
                                p.{field.source.page}
                              </span>
                            ) : null}
                          </button>
                          )}
                          {derivedComponents(field?.source).length > 0 ? (
                            <ul className="mt-1 space-y-0.5" aria-label="Derived total components">
                              {derivedComponents(field?.source).map((component) => (
                                <li
                                  key={component.field}
                                  className="flex items-baseline justify-between gap-2 text-[11px] text-muted-ink"
                                >
                                  <span
                                    className="min-w-0 flex-1 truncate"
                                    title={component.quote ?? undefined}
                                  >
                                    {derivedComponentLabel(component.field)}
                                    {component.quote ? ` — “${component.quote}”` : ""}
                                  </span>
                                  <span className="tabular-figures shrink-0 text-label">
                                    {formatComponentValue(component.field, component.value)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          ) : (
                          <p className="truncate text-[11px] text-muted-ink" title={target.clauseQuote || undefined}>
                            {target.clauseQuote ? `“${target.clauseQuote}”` : "No source quote was captured."}
                          </p>
                          )}
                        </div>
                      </div>
                      <p className="mt-1 text-[11px] text-muted-ink">
                        Extracted:{" "}
                        <span className="tabular-figures text-label">
                          {formatReviewValue(name, field?.value ?? null)}
                        </span>
                      </p>
                    </motion.div>
                  );
                })}
              </div>
            </motion.div>
          ))}
        </div>

        <aside className="hidden border-l border-hairline bg-field/40 px-5 py-6 lg:block">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={selected}
              initial={reduceMotion ? { opacity: 1 } : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
              transition={reduceMotion ? { duration: 0 } : { duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}
              style={{ transformOrigin: "top left" }}
              className="sticky top-6"
            >
            <h3 className="text-[14px] font-semibold text-ink">Source evidence</h3>
            <p className="mt-1 text-[12px] leading-relaxed text-label">{FIELD_LABELS[selected]}</p>
            <p className="tabular-figures mt-3 font-serif text-[30px] leading-none text-ink">
              {formatReviewValue(selected, parseReviewInput(drafts[selected] ?? ""))}
            </p>
            <p className="mt-2 text-[11px] text-muted-ink">
              {selectedField?.source?.page
                ? `Page ${selectedField.source.page}`
                : "No page was captured"}
            </p>
            {selectedComponents.length > 0 ? (
              <>
                <p className="eyebrow mt-4">Derived total</p>
                <p className="mt-2 text-[12px] leading-relaxed text-label">
                  Calculated from these items — there is no single line to highlight:
                </p>
                <ul className="mt-2 space-y-1.5">
                  {selectedComponents.map((component) => (
                    <li key={component.field} className="text-[12px] leading-relaxed text-label">
                      <span className="tabular-figures font-medium text-ink">
                        {formatComponentValue(component.field, component.value)}
                      </span>{" "}
                      {derivedComponentLabel(component.field)}
                      {component.quote ? (
                        <span className="block truncate text-[11px] text-muted-ink" title={component.quote}>
                          “{component.quote}”
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <motion.blockquote
                  key={selectedTarget.clauseQuote ?? "no-quote"}
                  initial={false}
                  animate={{ opacity: 1 }}
                  layout={!reduceMotion}
                  style={{ transformOrigin: "left center" }}
                  className="mt-4 border-l-2 border-ink/20 pl-4 font-serif text-[17px] leading-[1.4] text-ink"
                >
                  {selectedTarget.clauseQuote
                    ? `“${selectedTarget.clauseQuote}”`
                    : "No exact quote was captured for this field."}
                </motion.blockquote>
                <motion.button
                  type="button"
                  onClick={() => onOpenCitation(selectedTarget)}
                  {...pressMotion(reduceMotion)}
                  className="mt-5 inline-flex min-h-12 w-full items-center justify-center rounded-[14px] bg-ink px-4 text-[13px] font-medium text-on-ink transition-colors hover:bg-ink-hover focus-visible:outline-none"
                >
                  Highlight in document
                </motion.button>
                <p className="mt-3 text-[11px] leading-relaxed text-muted-ink">
                  {selectedTarget.clauseQuote
                    ? "Opens the attached offer with the cited clause marked. Pasted offers show the quote only."
                    : "This field has no source quote to highlight."}
                </p>
              </>
            )}
            </motion.div>
          </AnimatePresence>
        </aside>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-hairline px-5 py-5 sm:px-7">
        <motion.button
          type="button"
          onClick={confirm}
          disabled={busy || succeeded}
          aria-describedby="confirm-help"
          data-testid="confirm-extracted-fields"
          {...pressMotion(reduceMotion)}
          className="inline-flex min-h-12 items-center justify-center rounded-[14px] bg-ink px-5 text-[13px] font-medium text-on-ink transition-colors hover:bg-ink-hover focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45"
        >
          {busy
            ? "Confirming…"
            : succeeded
              ? "Confirmed"
              : confirmation?.status === "error"
                ? "Try confirmation again"
                : "Confirm and see my loan cost"}
        </motion.button>
        <p id="confirm-help" className="max-w-[42ch] text-[11px] leading-relaxed text-muted-ink">
          Confirmation saves these figures and opens the shared cost result. Corrections stay on
          this device until you confirm; the mathematics remain deterministic.
        </p>
      </div>
      <div aria-live="polite" className="px-5 pb-5 sm:px-7">
        {statusMessage ? (
          <p
            role={confirmation?.status === "error" || confirmation?.status === "needs_info" ? "alert" : "status"}
            data-testid="confirmation-status"
            className={`rounded-[12px] px-4 py-3 text-[12px] leading-relaxed ${
              confirmation?.status === "error" || confirmation?.status === "needs_info"
                ? "bg-shock-tint text-danger"
                : confirmation?.status === "success"
                  ? "bg-mint-tint text-mint-ink"
                  : "bg-sandbox text-label"
            }`}
          >
            {statusMessage}
          </p>
        ) : busy ? (
          <p role="status" data-testid="confirmation-status" className="rounded-[12px] bg-sandbox px-4 py-3 text-[12px] leading-relaxed text-label">
            Saving your confirmed figures and calculating your loan cost…
          </p>
        ) : succeeded ? (
          <p role="status" data-testid="confirmation-status" className="rounded-[12px] bg-mint-tint px-4 py-3 text-[12px] leading-relaxed text-mint-ink">
            Confirmed. Opening your loan cost…
          </p>
        ) : null}
      </div>
    </motion.section>
  );
}
