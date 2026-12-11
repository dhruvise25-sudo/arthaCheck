"""Independent checks on scrubbed lender disclosures."""
import re
from decimal import Decimal, ROUND_HALF_UP

from app.services.loan_math import emi_for_rate, solve_true_apr


def paise(value):
    return int((Decimal(str(value)) * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def tax(quote, amount, principal=None, separate_tax=None):
    line = (quote or "").lower()
    separate = re.search(r"gst\s*[:=]?\s*(?:₹|rs\.?|inr)\s*([\d,.]+)", line)
    raw = separate[1].replace(",", "").rstrip(".") if separate else ""
    disclosed = paise(raw) if re.fullmatch(r"\d+(?:\.\d+)?", raw) else None
    if re.search(r"exempt|no gst|gst free", line):
        return "exempt", 0
    if re.search(r"incl(?:usive|uding)?\.?\s*(?:of\s*)?gst|gst[- ]inclusive", line):
        return "inclusive", 0
    if separate_tax is not None:
        return "exclusive", paise(separate_tax)
    formula = re.search(r"([\d.]+)\s*%\s*\+\s*18\s*%\s*gst", line)
    if formula and principal and re.fullmatch(r"\d+(?:\.\d+)?", formula[1]):
        base = Decimal(str(principal)) * Decimal(formula[1]) / 100
        if abs(paise(base * Decimal("1.18")) - paise(amount)) <= 1:
            return "inclusive", 0
        if abs(paise(base) - paise(amount)) > 1:
            return "unspecified", 0
    if disclosed is not None:
        return "exclusive", disclosed
    if re.search(r"(?:excl(?:usive|uding)?\.?|plus|\+|additional)\s*(?:of\s*)?(?:18\s*%\s*)?gst|gst[- ]extra", line):
        return "exclusive", (paise(amount) * 18 + 50) // 100
    return "unspecified", 0


def inspect_offer(text, fields, spans, read, percent):
    findings = []
    def evidence(quote):
        if not quote or quote not in text:
            return None
        pages = {s.page for s in spans if quote in s.text}
        return {"snippet": quote[:200], "page": next(iter(pages)) if len(pages) == 1 else None}

    def check(title, disclosed, computed, quote, method, tolerance=0.01, question=None):
        status = "insufficient_information"
        if disclosed is not None and computed is not None:
            status = "verified" if abs(disclosed - computed) <= tolerance + 1e-9 else "potential_discrepancy"
        findings.append(dict(title=title, status=status, disclosed=disclosed, computed=computed,
                             evidence=evidence(quote), method=method,
                             question=None if status == "verified" else question or f"Can you confirm the basis for {title.lower()}?"))

    principal = fields.principal.value
    emi = fields.emi.value
    months = fields.tenure.value
    rate = fields.advertised_rate.value
    core = [principal, emi, months]
    template = not any(core) and re.search(r"key facts statement|\bkfs\b", text, re.I) and len(re.findall(r"loan amount|sanctioned amount|tenure|tenor|\bemi\b", text, re.I)) >= 2
    state = "template" if template else "complete" if all(core) else "partial"
    fees = []
    for name, label in (("processing_fee", "Processing fee"), ("bundled_insurance", "Insurance"),
                        ("stamp_duty", "Stamp duty"), ("other_charges", "Other charges")):
        field = getattr(fields, name)
        if field.value is None:
            continue
        source = field.source.quote if field.source else None
        quote = next((line.strip() for line in text.splitlines() if source and source in line), None)
        separate = None
        if name == "processing_fee":
            _, separate = read(text, r"gst on (?:the )?processing fee")
        treatment, extra = tax(quote or source, field.value, principal, separate)
        fees.append(dict(category=label, amount=field.value, treatment=treatment, tax=extra / 100,
                         evidence=evidence(quote)))
        if name == "bundled_insurance" and field.value:
            optionality = re.search(r"\b(optional|compulsory|mandatory)\b", quote or "", re.I)
            check("Bundled insurance", field.value, None, quote,
                  f"{field.value / principal:.2%} of principal" if principal else "Premium disclosed",
                  question="Is the insurance optional or compulsory?" if not optionality else "Can I choose my insurer?")
            if optionality:
                findings[-1]["method"] += " · " + optionality[0]
    total_quote, total = read(text, r"total (?:upfront )?(?:deductions|charges|fees)")
    full_quote, full = read(text, r"fees and charges\s*\(INR\)")
    if full is not None:
        if total is not None and total != full:
            check("Conflicting deduction totals", total, full, total_quote, "Compare the upfront subtotal with the aggregate fees row.")
        total_quote, total = full_quote, full
    net_quote, net = read(text, r"net disburs(?:ed|al|ement|ment)|cash credited")
    itemised = sum(paise(f["amount"]) + paise(f["tax"]) for f in fees) / 100 if fees else None
    check("Itemised deductions", total, itemised, total_quote, "Sum of identified charges and exclusive tax")
    deductions = total if total is not None else itemised
    proceeds = (paise(principal) - paise(deductions)) / 100 if principal and deductions is not None else None
    check("Net disbursal", net, proceeds, net_quote, "Principal less deductions")
    regular = (all(core) and min(core) > 0 and int(months) == months and months <= 1200
               and re.search(r"monthly|per month", text, re.I)
               and not re.search(r"moratorium|irregular|floating|balloon|multiple disbur|quarterly|step[- ]up", text, re.I))
    apr_quote, apr = read(text, r"\bAPR\b|annual percentage rate", percent)
    apr_line = next((line for line in text.splitlines() if apr_quote and apr_quote in line), "")
    nominal = re.search(r"nominal|monthly irr\s*(?:×|x|\*)\s*12", apr_line, re.I)
    cash = net if net is not None else proceeds
    computed = None
    if regular and cash and 0 < cash <= principal:
        computed = solve_true_apr(paise(principal), paise(emi), int(months), paise(principal)-paise(cash)).apr
    check("APR (%)", apr, computed if nominal else None, apr_quote,
          "Monthly IRR × 12, nominal convention required. Tolerance 0.05 percentage points.", .05)
    expected = emi_for_rate(principal, rate, int(months)) if regular and rate is not None and 0 <= rate <= 100 else None
    check("Monthly EMI", emi, expected, fields.emi.source.quote if fields.emi.source else None,
          "Level instalments at advertised annual rate. Tolerance ₹1.", 1)
    # A standalone PDF label such as "(12 EMIs + Fee)" contains a count,
    # while its table representation also carries the actual currency amount.
    repayment_rows = [line for line in text.splitlines()
                      if not re.search(r"\d+\s*EMIs?", line, re.I)
                      or re.search(r"(?:₹|INR|Rs\.?)\s*\d", line, re.I)]
    repayment_quote, repayment = read("\n".join(repayment_rows), r"total (?:repayment|amount payable|payback)")
    includes_fees = re.search(r"\+\s*(?:upfront\s*)?(?:fees?|deductions?)", repayment_quote or "", re.I)
    expected_total = paise(emi) * int(months) if regular else None
    method = "EMI × months"
    if includes_fees:
        method += " plus upfront charges"
        expected_total = expected_total + paise(deductions) if expected_total is not None and deductions is not None else None
    check("Total repayment", repayment, expected_total / 100 if expected_total is not None else None,
          repayment_quote, method + ". Tolerance ₹1.", 1)
    exits = {}
    for label, pattern in {"Foreclosure": "foreclos", "Part payment": r"part[- ]?payment|pre[- ]?payment",
                           "Lock-in": "lock[- ]?in", "Cooling-off": "cooling[- ]?off"}.items():
        exits[label] = next((line[:180] for line in text.splitlines() if re.search(pattern, line, re.I)), None)
    if not regular:
        for row in findings:
            if row["title"] in {"APR (%)", "Monthly EMI", "Total repayment"}:
                row["method"] = "Requires complete, level monthly payments without floating rates or irregular schedules."
    original = {key: getattr(fields, key).value for key in ("principal", "tenure", "emi", "advertised_rate")}
    original["deductions"] = total
    return dict(state=state, findings=findings, fees=fees, exits=exits, nominalApr=computed,
                disclosed=original, confirmed=None)
