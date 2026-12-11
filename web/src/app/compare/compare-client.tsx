"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "motion/react";
import { KfsDiffPanel, type OfferValues } from "@/components/loan-xray/kfs-diff-panel";
import { Logomark } from "@/components/loan-xray/logomark";
import { PrivacyPill } from "@/components/loan-xray/privacy-pill";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import {
  checkRisksHref,
  createCheckSession,
  latestCheckId,
  loadCheckSession,
  loadCompareDraft,
  saveCompareDraft,
  type OfferDraftValues,
} from "@/lib/check-session";
import {
  panelMotion,
  screenTransition,
  screenVariants,
  useReducedMotionSafe,
} from "@/lib/motion-presets";

function offerFromLoan(loan: {
  advertisedRate?: number | null;
  principal: number | null;
  emi: number | null;
  tenure: number | null;
  deductions: number | null;
}): OfferDraftValues | null {
  if (loan.principal === null && loan.emi === null && loan.tenure === null) return null;
  return {
    principal: loan.principal,
    emi: loan.emi,
    tenure: loan.tenure,
    deductions: loan.deductions,
    advertisedRate: loan.advertisedRate,
    foreclosurePenalty: null,
  };
}

/** Compare destination: A/B offers with persisted drafts. */
export function CompareScreen() {
  const reduceMotion = useReducedMotionSafe();
  const router = useRouter();
  const [seed, setSeed] = React.useState<{
    left?: OfferDraftValues | null;
    right?: OfferDraftValues | null;
    edited?: { left: boolean; right: boolean } | null;
    prefilledA?: boolean;
    ready: boolean;
    backId: string | null;
  }>({ ready: false, backId: null });

  React.useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- SSR/hydration parity requires null-first render + mount hydration */
    const draft = loadCompareDraft();
    const backId = latestCheckId();
    if (draft) {
      setSeed({ left: draft.left, right: draft.right, edited: { left: draft.editedLeft, right: draft.editedRight }, ready: true, backId });
      return;
    }
    const session = backId ? loadCheckSession(backId) : null;
    const prefill = session ? offerFromLoan(session.loan) : null;
    setSeed({
      left: prefill ?? undefined,
      right: undefined,
      edited: prefill ? { left: true, right: false } : undefined,
      prefilledA: prefill !== null,
      ready: true,
      backId,
    });
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const handleCheckLoanB = React.useCallback((offer: OfferValues, edited: boolean) => {
    const session = createCheckSession(
      {
        principal: offer.principal,
        emi: offer.emi,
        tenure: offer.tenure,
        deductions: offer.deductions,
      },
      { sampleLoan: !edited },
    );
    router.push(checkRisksHref(session.id));
  }, [router]);

  return (
    <div className="min-h-dvh bg-canvas pb-24 sm:pb-16">
      <header className="bg-canvas">
        <div className="app-shell flex h-16 items-center justify-between gap-3 sm:h-[72px]">
          <Link href="/" className="flex min-h-11 min-w-11 items-center gap-2.5 focus-visible:outline-none">
            <Logomark className="size-[26px] shrink-0" />
            <span className="truncate text-[16px] font-semibold tracking-[-0.01em] text-ink">
              ArthaCheck
            </span>
          </Link>
          <div className="flex items-center gap-2">
            <PrivacyPill active={false} shortLabel="On this device" />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <motion.main
        variants={screenVariants(reduceMotion)}
        initial="initial"
        animate="animate"
        transition={screenTransition(reduceMotion)}
        className="app-shell max-w-[960px] pt-2 pb-16"
      >
        <motion.div {...panelMotion(reduceMotion)}>
          {seed.backId ? (
            <Link
              href={`/check/${seed.backId}/cost`}
              className="inline-flex min-h-11 items-center gap-1.5 text-[13px] font-medium text-ink underline decoration-underline underline-offset-4 hover:decoration-ink focus-visible:outline-none"
            >
              <span aria-hidden="true">←</span> Back to your loan
            </Link>
          ) : (
            <Link
              href="/"
              className="inline-flex min-h-11 items-center gap-1.5 text-[13px] font-medium text-ink underline decoration-underline underline-offset-4 hover:decoration-ink focus-visible:outline-none"
            >
              <span aria-hidden="true">←</span> Back to start
            </Link>
          )}
          {!seed.ready ? (
            <div className="mt-6 min-h-[240px]" aria-busy="true" />
          ) : (
            <div className="mt-4">
              <KfsDiffPanel
                initialLeft={seed.left}
                initialRight={seed.right}
                initialEdited={seed.edited}
                onDraftChange={(draft) =>
                  saveCompareDraft({
                    version: 1,
                    left: draft.left,
                    right: draft.right,
                    editedLeft: draft.editedLeft,
                    editedRight: draft.editedRight,
                    updatedAt: Date.now(),
                  })
                }
                onCheckLoanB={handleCheckLoanB}
                leftTagline={seed.prefilledA ? "your current offer" : "type or upload"}
                rightTagline="type or upload"
              />
            </div>
          )}
        </motion.div>
      </motion.main>
    </div>
  );
}
