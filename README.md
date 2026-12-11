# ArthaCheck

A web application that helps people understand loans before taking them.

[Try it here](https://arthacheck.vercel.app)

![Loan X-Ray with sample figures](docs/screenshots/loan-xray-sample.png)
![Loan truth receipt](docs/screenshots/loan-truth-receipt.png)
![Pocket Reality budget screen](docs/screenshots/pocket-reality-budget.png)

> Screenshots use the built-in synthetic sample offer. No personal data.

## The problem

Suppose you take a loan of ₹1,00,000 and agree to pay ₹5,000 every month for two years.

The lender deducts ₹5,200 in fees and other charges. You receive ₹94,800, but you still have to repay ₹1,20,000.

So what is the actual cost of this loan? Is there anything in the loan document that you should know about? Can you still afford the EMI if your income drops?

These are the questions ArthaCheck tries to answer.

## How it works

You can upload a loan document, paste a loan offer or enter the numbers manually.

The application reads the document, extracts the important information and lets you verify it against the original document. It then calculates the actual borrowing cost, checks for potentially problematic loan conditions and helps you understand how the loan affects your monthly finances.

AI is used to understand the document. Financial calculations are performed using mathematical functions written in Python and TypeScript, not by an AI model.

Two screens cover the two questions. **Loan X-Ray** shows a receipt (sanctioned amount, cash in hand, deducted amount, total payback, true rate), checks the document against a fixed set of rules, and can compare two offers side by side. **Pocket Reality** takes salary, bills and existing EMIs, then shows whether the EMI fits: FOIR (the share of income already committed to EMIs), month-end balances for a planned, a real-world and a shock month, and sliders to simulate an income dip or a surprise bill.

## Reading versus calculating

These are deliberately separate.

**Reading the document** happens mostly in the browser. Digital PDFs are opened with PDF.js locally, word by word, so every finding can point back to its highlighted line. Photos and screenshots go through OCR in the browser, and regions containing detected personal details are blacked out before anything leaves the device. A text scrubber removes detected patterns (PAN, Aadhaar, phone and account-number shapes) from pasted and extracted text — it catches what matches its patterns, which is not the same as guaranteed anonymization, so the server runs the same checks again before any external call.

An AI model (Gemini) is used only to read clauses into a fixed format with a confidence label. If no API key is configured, the app reports that semantic review is unavailable instead of guessing.

**Calculating** is done by plain Python functions with no AI involved. They are tested against fixed golden vectors. The browser carries a mirrored copy of the same logic in TypeScript, used only as a labelled fallback when the backend is unreachable.

## Architecture

```
┌─────────────┐   same-origin    ┌──────────────────┐
│  web/       │   /api/backend/* │  backend/        │
│  Next.js 16 │ ───────────────▶ │  FastAPI         │
│  App Router │                  │  deterministic   │
│  + Tailwind │   in-browser PII │  math + strict   │
│  shadcn/ui  │   scrub + OCR    │  Gemini / Supa-  │
│  motion     │                  │  base (optional) │
└─────────────┘                  └──────────────────┘
```

| Layer | Location | Responsibility |
| :--- | :--- | :--- |
| UI | `web/src/app`, `web/src/components` | Next.js App Router, Tailwind, shadcn/ui, `motion/react` |
| Client math fallback | `web/src/lib/*.ts` | Audited pure mirrors with golden-vector parity; labelled, never an LLM |
| Ingestion & privacy | `web/src/lib/{pii-scrubber,image-pii,pdf-text}.ts` | Local regex scrub, local OCR + redaction, PDF.js text + citations |
| API & orchestration | `backend/app/main.py`, `backend/app/services/audit.py` | Merged audit JSON; no arithmetic in routes |
| Pure finance | `backend/app/services/{loan_math,survival_math,scheme_math,finance_service}.py` | Net disbursal, IRR/APR, FOIR, survival, scheme EMI delta |
| Document AI | `backend/app/services/{ingestion,regulatory,gemini,pii}.py` | PyMuPDF/pdfplumber coordinates, RBI checks, strict Gemini structured output |
| Data (optional) | `backend/supabase/migrations/`, `backend/app/services/data_store.py` | Anonymized benchmarks, sourced scheme rules, expiring sanitized snapshots |

Next.js serves the two interactive screens and deploys to Vercel. TypeScript catches type errors early and lets the browser carry the checked fallback copy of the finance logic. FastAPI plus Pydantic gives a small Python API where every request is validated (whole rupees, no strings or missing fields) before any calculation runs. PyMuPDF and pdfplumber locate words inside PDFs on the server side, which is what backs citations for uploaded documents. Supabase is optional and stores only benchmarks, scheme rules and expiring snapshots.

## Quick start

Requirements: Node 22+, Python 3.11+.

```bash
# Frontend dependencies (from the repository root of this checkout)
cd web && npm ci && cd ..

# Backend dependencies
cd backend && python -m venv .venv && .venv/bin/pip install -r requirements.txt
# test-only extras:
.venv/bin/pip install "pytest>=8.3" "httpx>=0.28" "hypothesis>=6.112"
cd ..

# Terminal 1 — FastAPI on http://localhost:8000
cd backend && .venv/bin/python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

# Terminal 2 — Next.js on http://localhost:3000
cd web && npm run dev
```

Open http://localhost:3000. The Next.js rewrite `/api/backend/* →
http://localhost:8000/api/*` is configured from `BACKEND_API_URL`
(see `web/.env.example`).

If the backend is not running, the UI falls back to its explicitly labelled
local TypeScript mirror (golden-vector parity verified). Set
`NEXT_PUBLIC_FINANCE_FALLBACK=false` to disable that fallback.

### Optional services

- **Gemini clause auditing:** copy `backend/.env.example` to `backend/.env` and
  set `GEMINI_API_KEY`. Never commit `.env`. Without a key the app reports
  `semantic_unavailable`; no result is simulated.
- **Supabase:** set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, then apply
  `backend/supabase/migrations/0001_v2_schema.sql` and
  `0002_rls_hardening.sql`. Without credentials the data API reports
  `supabase_configured: false` and stores nothing.
- **Hosted vernacular TTS:** set `NEXT_PUBLIC_TTS_ENDPOINT`; otherwise the
  device voice is used and labelled honestly.

Every variable, default and failure mode is documented in
[`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md).

## Verification (current counts)

```bash
cd web
npm ci
npx next typegen   # generate route types first on a clean checkout
npm run typecheck   # tsc --noEmit, clean
npm run lint        # eslint, clean
npm test            # 141 tests across 28 files, passing
npm run build       # production build, clean

cd ../backend
.venv/bin/python -m pytest -q          # 109 tests, passing
.venv/bin/pip install pip-audit && .venv/bin/pip-audit -r requirements.txt --desc  # no known vulnerabilities
```

Representative flows (sample offer → receipt → budget deep-link) are verified
against the production build with Playwright; `web/scripts/verify-*.mjs`
harnesses cover KFS Diff headers, privacy labelling, finance consistency,
motion, trust passes, lender questions and the downloadable audit summary.
`web/scripts/bench-*.mjs` and `backend/scripts/bench_pipeline.py` record
repeatable local latency before/after numbers.

### Measured engineering improvements (synthetic, not live-model accuracy)

The extraction harness (`backend/scripts/eval_extraction.py`, 18 synthetic
KFS fixtures) scores the deterministic pipeline at 162/162 fields and 10/10
flags, with every shown value either quoted verbatim or backed by listed
fee evidence — **these are synthetic-fixture scores, not live-model
accuracy**, which is intentionally not measured here (the live check is a
connectivity smoke test only). Browser-measured scan latency on the same
fixtures: warmed image scans p50 ~810ms vs ~1310ms cold (~38% faster from
Tesseract worker reuse); PDF scans ~330ms; the audit API itself answers in
~1ms. Per-audit telemetry (stages, attempts, token use when reported,
missing and rejected fields) is logged with counts and model names only —
never document text, quotes, identifiers or keys.

## Privacy & security

- Personal details are scrubbed in the browser before any upload, and the
  backend re-checks server-side. The scrubber removes detected patterns; it
  cannot guarantee every identifier is caught, so raw document text is never
  stored and external calls receive only sanitized material.
- Uploaded files are processed in memory and never saved to disk. The only
  thing ever stored is sanitized snapshots (Supabase, when configured), which
  expire automatically.
- Shared verdict images never show salary figures.
- Security policy and reporting: [`SECURITY.md`](SECURITY.md). Latest review:
  [`docs/SECURITY_AUDIT.md`](docs/SECURITY_AUDIT.md).

## Known limitations

- The configured model is `gemini-3.5-flash-lite` (see `backend/.env.example`
  and `render.yaml`), with automatic fallback across Flash-Lite models within
  the attempt budget when the preferred model is unavailable. Live-verified
  with `gemini-3.5-flash-lite`. Without a key the app reports
  `semantic_unavailable`; no result is simulated.
- Scanned documents depend on OCR quality: poor photos give poor word boxes,
  and citation highlights are only as accurate as the OCR coordinates. If
  local OCR cannot start, the upload is refused rather than sent raw.
- All money is whole rupees — paise are not modelled. An EMI quoted with
  paise (e.g. ₹4,848.66) is rounded half-up at the compute boundary, so the
  displayed APR can differ slightly from an exact-paise calculation.
- A shock-month shortfall is a simulation, not a missed payment. Lenders
  report actual missed payments to credit bureaus, and that record is what
  can lower a score.
- Hosted Hindi/Kannada/Tamil TTS needs a provider endpoint; device voice is
  the labelled fallback.
- The data layer is optional at runtime and never stores raw documents.
- The in-process rate limiter is per instance; a shared store is needed before
  relying on it as a hard cap under horizontal scaling.
- This is decision support, not financial, legal or credit advice. It never
  claims eligibility or approval.

## Documentation

Start with [`docs/README.md`](docs/README.md) — the index of specifications,
operations guides and reference material. Contributor workflow:
[`CONTRIBUTING.md`](CONTRIBUTING.md). Release history:
[`CHANGELOG.md`](CHANGELOG.md).

## Deployment (live)

- **Frontend (Vercel):** https://arthacheck.vercel.app — deployed from the
  `web/` directory (project Root Directory = `web`).
- **Backend (Render):** FastAPI service deployed from the repository-root
  `render.yaml` blueprint (`rootDir: backend`).

Full procedure, secrets handling, rollback and verification:
[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Experimental V2 verification · 11 December 2026

The financial integrity report compares lender disclosures with itemised charges, cash received, regular monthly instalments and total repayment. Extra GST requires evidence. The report uses paise for reconciliation with ₹0.01 tolerance, ₹1 for EMI and repayment, and 0.05 percentage points for nominal APR. APR uses monthly IRR multiplied by twelve. Unknown conventions and unsupported schedules remain inconclusive. Regulatory references require a separate applicability review.

### Offline evaluation

The clean baseline passed 109 Python and 188 web tests. The experimental build passed 121 Python and 191 web tests, lint and the Next.js production build. Six synthetic scenarios passed covering inclusive and exclusive GST, incorrect nominal APR, missing versus zero fees, insurance optionality and irregular repayment.

The named eight-lender benchmark is pending (0/8). The separate local evaluation used the fictional repository sample and four numbered case PDFs through digital extraction and the offline audit service. All five were populated. Principal, EMI, months and advertised rate matched the 20 manually checked values. Blank detection was exercised synthetically only.

| Case | Principal | EMI | Months | Rate | Verified checks |
| --- | ---: | ---: | ---: | ---: | --- |
| Repository sample | 100000 | 5000 | 24 | 14% | Floating schedule, no independent APR verdict |
| 1 | 4500000 | 39472 | 240 | 8.65% | Net proceeds 4305000 |
| 2 | 100000 | 9002 | 12 | 14.5% | Net proceeds 98230, EMI and total 109794 |
| 3 | 300000 | 10174 | 36 | 13.5% | Net proceeds 296460 |
| 4 | 200000 | 23538 | 9 | 14% | Net proceeds 197640, EMI within ₹1 and total 214202 |

Initial errors included four missed tenures, a stacked fee column and two false repayment discrepancies. The final run resolved those cases. No discrepancy sensitivity estimate is available from this small set. The four local files are outside the repository.

### Demo

1. Upload the sample KFS, expand insurance evidence and explain the floating-rate limitation. Use the synthetic nominal APR test for discrepancy detection.
2. Compare two illustrative ₹100000 loans over 24 months. Enter 12% with ₹4707 EMI and ₹6000 deductions, then 14% with ₹4801 EMI and zero deductions. Borrowing costs are ₹18968 and ₹15224.
3. Load the Pocket Reality small-business sample. A 10% receipts decline changes a ₹5000 surplus to a ₹5000 deficit with operating costs fixed. The normal additional EMI cap is ₹17500.
