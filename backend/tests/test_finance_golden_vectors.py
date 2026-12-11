"""Golden-vector parity tests shared with the TypeScript UI engines.

The vectors in docs/finance-golden-vectors.json were exported from the audited
pre-M7 TypeScript engines. Python services must reproduce them exactly.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.services.loan_math import (
    DeductionBreakdown,
    calculate_loan,
    emi_for_rate,
    net_disbursal,
    solve_true_apr,
)
from app.services.scheme_math import SchemeComparisonInput, compare_schemes
from app.services.survival_math import ShockMode, SurvivalInputs, calculate_survival

VECTORS_PATH = Path(__file__).resolve().parents[2] / "docs" / "finance-golden-vectors.json"
DATA = json.loads(VECTORS_PATH.read_text(encoding="utf-8"))
VECTORS = {item["id"]: item for item in DATA["vectors"]}


def vec(vector_id: str) -> dict:
    return VECTORS[vector_id]


SURVIVAL_KEYS = {
    "existingEmis": "existing_emis",
    "newEmi": "new_emi",
    "plannedSavings": "planned_savings",
    "includePlannedSavings": "include_planned_savings",
    "incomeChangePercent": "income_change_percent",
    "unexpectedExpense": "unexpected_expense",
    "shockMode": "shock_mode",
    "effectiveSalary": "effective_salary",
    "plannedSurplus": "planned_surplus",
    "realWorldSurplus": "real_world_surplus",
    "shockSurplus": "shock_surplus",
    "upiLeakage": "upi_leakage",
    "incomeMissing": "income_missing",
    "shockBuffer": "shock_buffer",
    "zone": "foir_zone",
    "label": "foir_status_label",
}


def snake_keys(payload: dict) -> dict:
    return {SURVIVAL_KEYS.get(key, key): value for key, value in payload.items()}


def survival_for(overrides: dict | None = None) -> object:
    base = dict(
        salary=40_000,
        expenses=24_000,
        existing_emis=3_000,
        new_emi=5_000,
        planned_savings=4_000,
        include_planned_savings=False,
        income_change_percent=0,
        unexpected_expense=0,
        shock_mode="emergency_5000",
    )
    base.update(snake_keys(overrides or {}))
    return calculate_survival(SurvivalInputs(**base))  # type: ignore[arg-type]


def test_net_disbursal_itemised_vector() -> None:
    vector = vec("net-disbursal-itemised")
    breakdown = DeductionBreakdown(
        gst_treatment="exclusive",
        processing_fee=vector["inputs"]["breakdown"]["processingFee"],
        bundled_insurance=vector["inputs"]["breakdown"]["bundledInsurance"],
        stamp_duty=vector["inputs"]["breakdown"]["stampDuty"],
        other=vector["inputs"]["breakdown"]["other"],
    )
    result = net_disbursal(vector["inputs"]["principal"], breakdown)
    expected = vector["expected"]
    assert result.gst == expected["gst"]
    assert result.total_deductions == expected["specified"]
    assert result.net_cash == expected["netCash"]


@pytest.mark.parametrize(
    "vector_id",
    ["apr-sample", "apr-zero-fee", "apr-zero-interest", "apr-fee-heavy"],
)
def test_true_apr_vectors(vector_id: str) -> None:
    vector = vec(vector_id)
    inputs = vector["inputs"]
    solved = solve_true_apr(inputs["principal"], inputs["emi"], inputs["tenure"], inputs["deductions"])
    assert solved.ok is True
    assert solved.apr == pytest.approx(vector["expected"]["apr"], rel=0, abs=1e-7)


def test_sample_loan_full_result_vector() -> None:
    vector = vec("apr-sample")
    inputs = vector["inputs"]
    result = calculate_loan(
        principal=inputs["principal"],
        emi=inputs["emi"],
        tenure=inputs["tenure"],
        deductions=inputs["deductions"],
    )
    expected = vector["expected"]
    assert result.net_cash == expected["netCash"]
    assert result.total_payback == expected["totalPayback"]
    assert result.total_interest_and_fees == expected["totalInterestAndFees"]
    assert result.true_apr == pytest.approx(expected["apr"], rel=0, abs=1e-7)
    assert f"{result.true_apr:.1f}" == f"{expected['apr1d']:.1f}"
    from app.services.loan_math import cost_per_hundred

    assert cost_per_hundred(result) == pytest.approx(expected["costPerHundred"], rel=0, abs=1e-9)


def test_emi_for_rate_vectors() -> None:
    vector = vec("emi-for-rate")
    for inputs, expected in zip(vector["inputs"], vector["expected"]):
        assert emi_for_rate(inputs["principal"], inputs["annualPercent"], inputs["months"]) == expected


def test_foir_boundary_vectors() -> None:
    vector = vec("foir-boundaries")
    for inputs, expected in zip(vector["inputs"], vector["expected"]):
        result = calculate_survival(
            SurvivalInputs(
                salary=inputs["salary"],
                expenses=0,
                existing_emis=inputs["existingEmis"],
                new_emi=inputs["newEmi"],
            )
        )
        assert result.foir == pytest.approx(expected["foir"], rel=0, abs=1e-9)
        assert result.foir_zone == expected["zone"]
        assert result.foir_status_label == expected["label"]


def test_survival_golden_and_exclusion_vectors() -> None:
    golden = vec("survival-golden")
    result = survival_for(golden["inputs"])
    expected = golden["expected"]
    assert result.foir == pytest.approx(expected["foir"], rel=0, abs=1e-9)
    assert result.upi_leakage == expected["upiLeakage"]
    assert result.planned_surplus == expected["plannedSurplus"]
    assert result.real_world_surplus == expected["realWorldSurplus"]
    assert result.shock_surplus == expected["shockSurplus"]

    excluded = vec("survival-savings-excluded")
    off = survival_for()
    assert off.savings_applied == 0
    for key, expected_value in snake_keys(excluded["expected"]).items():
        assert getattr(off, key) == expected_value

    pay_drop = vec("survival-pay-drop")
    result = survival_for(pay_drop["inputs"])
    assert result.shock_buffer == pay_drop["expected"]["shockBuffer"]
    assert result.shock_surplus == pay_drop["expected"]["shockSurplus"]


def test_stress_extremes_and_zero_income_vectors() -> None:
    extremes = vec("stress-extremes")
    result = survival_for(extremes["inputs"])
    for key, expected_value in snake_keys(extremes["expected"]).items():
        assert getattr(result, key) == expected_value

    zero = vec("zero-income")
    result = survival_for(zero["inputs"])
    for key, expected_value in snake_keys(zero["expected"]).items():
        assert getattr(result, key) == expected_value


def test_save_instead_vector() -> None:
    from app.services.survival_math import months_to_save_for_purchase

    vector = vec("save-instead")
    assert months_to_save_for_purchase(vector["inputs"]["principal"], vector["inputs"]["emi"]) == vector["expected"]["months"]
    # UI hides the module at exactly ₹1L even though the arithmetic is defined.
    assert vector["expected"]["boundaryAt100000"] == 20


@pytest.mark.parametrize("purpose", ["business", "vending", "home"])
def test_scheme_comparison_vectors(purpose: str) -> None:
    vector = vec("scheme-comparison")
    rows = compare_schemes(
        SchemeComparisonInput(
            principal=vector["inputs"]["principal"],
            tenure=vector["inputs"]["tenure"],
            apr=vector["inputs"]["apr"],
            purpose=purpose,  # type: ignore[arg-type]
            new_activity="yes",
            has_official_document="yes",
        )
    )
    expected_rows = vector["expected"][purpose]
    assert [row.scheme_id for row in rows] == [row["id"] for row in expected_rows]
    assert [row.status for row in rows] == [row["status"] for row in expected_rows]
    assert [row.monthly_saving for row in rows] == [row["saving"] for row in expected_rows]


def test_shock_warning_never_states_a_actual_bounce() -> None:
    from app.services.survival_math import SHOCK_BUFFER_NOTE

    negative = survival_for({"include_planned_savings": True})
    assert negative.shock_warning.startswith("This is a simulated shortfall, not a missed payment")
    positive = survival_for({"salary": 80_000, "expenses": 10_000, "new_emi": 2_000, "existing_emis": 1_000})
    assert positive.shock_warning == SHOCK_BUFFER_NOTE
    assert "will bounce" not in negative.shock_warning
