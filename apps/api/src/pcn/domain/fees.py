"""Fee note monetary calculations and Pricing Strategy Pattern (Decimal, ROUND_HALF_UP)."""

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal, Protocol

CENT = Decimal("0.01")
PricingMode = Literal["hourly", "fixed"]


def money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


class PricingStrategy(Protocol):
    """Strategy Pattern (Refactoring.Guru) for task fee calculation."""

    def calculate(self, duration_seconds: int, rounding_minutes: int = 0) -> Decimal: ...


@dataclass(frozen=True, slots=True)
class HourlyPricingStrategy:
    hourly_rate: Decimal

    def calculate(self, duration_seconds: int, rounding_minutes: int = 0) -> Decimal:
        sec = max(0, int(duration_seconds or 0))
        if sec == 0 or self.hourly_rate <= Decimal("0"):
            return Decimal("0.00")
        if rounding_minutes > 0:
            step = rounding_minutes * 60
            sec = ((sec + step - 1) // step) * step
        hours = Decimal(sec) / Decimal(3600)
        return money(hours * self.hourly_rate)


@dataclass(frozen=True, slots=True)
class FixedFeePricingStrategy:
    fixed_fee: Decimal

    def calculate(self, duration_seconds: int, rounding_minutes: int = 0) -> Decimal:
        _ = (duration_seconds, rounding_minutes)
        return money(max(Decimal("0"), self.fixed_fee))


def resolve_pricing_strategy(
    pricing_mode: str | None,
    hourly_rate: Decimal | float | int | None,
    fixed_fee: Decimal | float | int | None = None,
) -> PricingStrategy:
    if pricing_mode == "fixed" and fixed_fee is not None:
        return FixedFeePricingStrategy(Decimal(str(fixed_fee)))
    rate = Decimal(str(hourly_rate)) if hourly_rate is not None else Decimal("0")
    return HourlyPricingStrategy(rate)


def calculate_service_fee(
    duration_seconds: int,
    *,
    pricing_mode: str | None = "hourly",
    hourly_rate: Decimal | float | int | None = 0,
    fixed_fee: Decimal | float | int | None = None,
    rounding_minutes: int = 0,
) -> Decimal:
    strategy = resolve_pricing_strategy(pricing_mode, hourly_rate, fixed_fee)
    return strategy.calculate(duration_seconds, rounding_minutes=rounding_minutes)


@dataclass(frozen=True, slots=True)
class FeeNoteTotals:
    subtotal: Decimal
    vat_amount: Decimal
    withholding_amount: Decimal
    total: Decimal


def compute_totals(
    amounts: Iterable[Decimal], *, vat_rate: Decimal, withholding_rate: Decimal
) -> FeeNoteTotals:
    """total = subtotal + VAT − IRS withholding (retenção na fonte)."""
    subtotal = money(sum(amounts, Decimal("0")))
    vat = money(subtotal * vat_rate)
    withholding = money(subtotal * withholding_rate)
    return FeeNoteTotals(subtotal, vat, withholding, money(subtotal + vat - withholding))
