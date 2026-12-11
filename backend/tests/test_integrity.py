from app.services.audit import _deterministic_fields, _labelled_value, PERCENT
from app.services.integrity import inspect_offer
from app.services.pii import scrub_pii


def report(extra):
    text = scrub_pii("Loan amount Rs 100000\nMonthly EMI Rs 9000\nTenure 12 months\n" + extra).text
    fields = _deterministic_fields(text, (), "pasted_text")
    return inspect_offer(text, fields, (), _labelled_value, PERCENT)


def finding(result, title):
    return next(row for row in result["findings"] if row["title"] == title)


def test_inclusive():
    result = report("Processing fee Rs 2000 inclusive of GST\nTotal deductions Rs 2360")
    assert finding(result, "Itemised deductions")["status"] == "potential_discrepancy"
    assert result["fees"][0]["tax"] == 0


def test_exclusive():
    result = report("Processing fee Rs 2000.50 plus GST")
    assert finding(result, "Itemised deductions")["computed"] == 2360.59


def test_wrong_apr():
    result = report("Processing fee Rs 0\nAPR (nominal) 3%")
    assert finding(result, "APR (%)")["status"] == "potential_discrepancy"


def test_missing_zero():
    assert report("")["nominalApr"] is None
    assert report("Processing fee Rs 0")["nominalApr"] is not None


def test_insurance():
    row = finding(report("Insurance Rs 10000"), "Bundled insurance")
    assert "10.00%" in row["method"] and "optional" in row["question"]


def test_irregular():
    assert report("Moratorium 3 months\nProcessing fee Rs 0")["nominalApr"] is None


def test_privacy():
    result = scrub_pii("Customer ID: xy99\nAddress: 42 Hill St\nProposal No. 3342\nx@y.com")
    assert all(value not in result.text for value in ["xy99", "Hill", "3342", "@"])


def test_template_and_partial():
    for extra, expected in [("", "template"), ("Rs 10000", "partial")]:
        text = "Key Facts Statement\nTenure: ___\nEMI: ___\nLoan amount: " + extra
        fields = _deterministic_fields(text, (), "pasted_text")
        assert inspect_offer(text, fields, (), _labelled_value, PERCENT)["state"] == expected


def test_already_taxed_table_and_unqualified_fee():
    assert report("Processing fee (1.50% + 18% GST) | Rs 1770")["fees"][0]["tax"] == 0
    assert report("Processing fee Rs 1500")["fees"][0]["tax"] == 0


def test_unknown_apr_convention():
    result = report("Processing fee Rs 0\nAPR 3%")
    assert finding(result, "APR (%)")["status"] == "insufficient_information"


def test_repayment_includes_fees_only_when_labelled():
    result = report("Processing fee Rs 1500\nTotal amount payable (12 EMIs + Fee)\nTotal amount payable (12 EMIs + Fee) Rs 109500")
    assert finding(result, "Total repayment")["status"] == "verified"


def test_stacked_fee_table():
    result = report("Upfront Deductions from Disbursal:\n• Loan Processing & Admin Fee (1% + 18% GST)\n"
                    "• Technical Valuation, Legal & CERSAI Charges\n• Insurance\n₹1180\n₹200\n₹3000")
    assert finding(result, "Itemised deductions")["computed"] == 4380
    assert finding(result, "Bundled insurance")["disclosed"] == 3000
