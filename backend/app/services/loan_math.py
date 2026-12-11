"""Net disbursal, deterministic IRR/True APR, EMI and repayment math.

Every function here is pure. The only consumer is the FastAPI layer and tests;
no LLM prompt, database trigger or React component performs these operations.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

from app.services.rounding import GST_RATE, format_percent_1, round_half_up


@dataclass(frozen=True)
class DeductionBreakdown:
    processing_fee: int = 0
    bundled_insurance: int = 0
    stamp_duty: int = 0
    other: int = 0
    gst_treatment: Literal["inclusive", "exclusive", "exempt", "unspecified"] = "unspecified"
    disclosed_gst: int | None = None


@dataclass(frozen=True)
class NetDisbursalResult:
    principal: int
    processing_fee: int
    gst: int
    bundled_insurance: int
    stamp_duty: int
    other: int
    total_deductions: int
    net_cash: int


@dataclass(frozen=True)
class AprResult:
    ok: bool
    apr: float | None = None
    error_code: str | None = None
    message: str | None = None


@dataclass(frozen=True)
class LoanResult:
    principal: int
    deductions: int
    net_cash: int
    total_payback: int
    total_interest_and_fees: int
    true_apr: float | None
    apr_error: str | None
    tenure: int
    emi: int
    foreclosure_penalty: int = 0


def gst_for(processing_fee: int) -> int:
    """GST is 18% of the processing fee only, rounded half-up to whole rupees."""
    if processing_fee <= 0:
        return 0
    return round_half_up(processing_fee * GST_RATE)


def net_disbursal(principal: int, breakdown: DeductionBreakdown) -> NetDisbursalResult:
    """Product §5 formula: P − (F_proc + additional GST + I_bundled + C_other)."""
    if principal < 0:
        raise ValueError("principal must be non-negative")
    gst = 0
    if breakdown.gst_treatment not in {"inclusive", "exempt"}:
        if breakdown.disclosed_gst is not None:
            if breakdown.disclosed_gst < 0:
                raise ValueError("GST must be non-negative")
            gst = breakdown.disclosed_gst
        elif breakdown.gst_treatment == "exclusive":
            gst = gst_for(breakdown.processing_fee)
    total = (
        breakdown.processing_fee
        + gst
        + breakdown.bundled_insurance
        + breakdown.stamp_duty
        + breakdown.other
    )
    return NetDisbursalResult(
        principal=principal,
        processing_fee=breakdown.processing_fee,
        gst=gst,
        bundled_insurance=breakdown.bundled_insurance,
        stamp_duty=breakdown.stamp_duty,
        other=breakdown.other,
        total_deductions=total,
        net_cash=max(0, principal - total),
    )


def present_value_factor(monthly_rate: float, tenure: int) -> float:
    if monthly_rate == 0:
        return float(tenure)
    return (1 - math.pow(1 + monthly_rate, -tenure)) / monthly_rate


def solve_true_apr(
    principal: int,
    emi: int,
    tenure: int,
    deductions: int = 0,
    *,
    max_iterations: int = 200,
) -> AprResult:
    """Solve NetDisbursal = Σ EMI/(1+r)^t by bisection; APR = r × 12 × 100.

    Returns a typed error instead of NaN for invalid or non-convergent inputs.
    """
    if principal <= 0:
        return AprResult(False, error_code="principal_invalid", message="Enter a loan amount greater than zero.")
    if emi <= 0:
        return AprResult(False, error_code="emi_invalid", message="Enter a monthly EMI greater than zero.")
    if tenure <= 0:
        return AprResult(False, error_code="tenure_invalid", message="Enter a tenure greater than zero months.")
    if deductions < 0:
        return AprResult(False, error_code="deductions_invalid", message="Upfront deductions cannot be negative.")
    if deductions >= principal:
        return AprResult(
            False,
            error_code="deductions_exceed_principal",
            message="Upfront deductions must be less than the loan amount.",
        )

    net_cash = principal - deductions
    total_payback = emi * tenure
    if total_payback < net_cash - 0.01:
        return AprResult(
            False,
            error_code="payback_below_principal",
            message="Total repayments are below the cash you receive. Check the EMI or tenure.",
        )
    if abs(total_payback - net_cash) <= 0.01:
        return AprResult(True, apr=0.0)

    def objective(monthly_rate: float) -> float:
        return emi * present_value_factor(monthly_rate, tenure) - net_cash

    low, high = 0.0, 1.0
    while objective(high) > 0 and high < 1e6:
        high *= 2
    if objective(high) > 0:
        return AprResult(False, error_code="solver_non_convergence", message="Could not compute an APR from these figures.")

    converged = False
    mid = 0.0
    for _ in range(max_iterations):
        mid = (low + high) / 2
        value = objective(mid)
        if abs(value) <= 1e-9 * max(1, net_cash) or high - low <= 1e-14:
            converged = True
            break
        if value > 0:
            low = mid
        else:
            high = mid

    if not converged:
        return AprResult(False, error_code="solver_non_convergence", message="Could not compute an APR from these figures.")
    apr = mid * 12 * 100
    if not math.isfinite(apr) or apr < 0:
        return AprResult(False, error_code="solver_non_convergence", message="Could not compute an APR from these figures.")
    return AprResult(True, apr=apr)


def emi_for_rate(principal: int, annual_percent: float, months: int) -> int | None:
    """EMI at a nominal annual rate; 0% amortises evenly. Whole-rupee output."""
    if principal <= 0 or months <= 0 or not math.isfinite(annual_percent) or annual_percent < 0:
        return None
    monthly_rate = annual_percent / 100 / 12
    # Below 1e-12 the annuity denominator underflows to zero; the 0% limit is
    # the correct deterministic answer and matches the TypeScript engine.
    if monthly_rate < 1e-12:
        emi = principal / months
    else:
        emi = (principal * monthly_rate) / (1 - math.pow(1 + monthly_rate, -months))
    return round_half_up(emi) if math.isfinite(emi) else None


def calculate_loan(
    principal: int,
    emi: int,
    tenure: int,
    deductions: int = 0,
    foreclosure_penalty: int = 0,
) -> LoanResult:
    """The single loan calculation entry point used by every screen."""
    net_cash = max(0, principal - deductions)
    total_payback = emi * tenure
    interest_and_fees = max(0, total_payback - net_cash)
    solved = solve_true_apr(principal, emi, tenure, deductions)
    return LoanResult(
        principal=principal,
        deductions=deductions,
        net_cash=net_cash,
        total_payback=total_payback,
        total_interest_and_fees=interest_and_fees,
        true_apr=solved.apr if solved.ok else None,
        apr_error=solved.error_code,
        tenure=tenure,
        emi=emi,
        foreclosure_penalty=foreclosure_penalty,
    )


def cost_per_hundred(result: LoanResult) -> float | None:
    if result.net_cash <= 0:
        return None
    return (result.total_interest_and_fees / result.net_cash) * 100


def format_apr(apr: float | None) -> str:
    return "—" if apr is None else f"{format_percent_1(apr)}%"
