"""Pydantic schemas for Fee Notes (Notas de Honorários)."""

from datetime import datetime
from decimal import Decimal
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from pcn.domain.enums import FeeNoteStatus
from pcn.schemas.client import ClientRead


class FeeNoteLineInput(BaseModel):
    task_id: str | None = None
    date: datetime | str | None = None
    description: str = Field(min_length=1, max_length=500)
    lawyer_name: str | None = Field(default=None, max_length=150)
    hours_label: str | None = Field(default=None, max_length=50)
    duration_seconds: int = Field(default=0, ge=0)
    documented_expenses: Decimal = Field(default=Decimal("0.00"), ge=0)
    undocumented_expenses: Decimal = Field(default=Decimal("0.00"), ge=0)
    amount: Decimal = Field(default=Decimal("0.00"), ge=0)


class FeeNoteItemCreate(BaseModel):
    task_id: str | None = None
    date: datetime
    description: str = Field(min_length=2, max_length=500)
    lawyer_name: str | None = None
    hours_label: str | None = None
    duration_seconds: int = 0
    documented_expenses: Decimal = Field(default=Decimal("0.00"), ge=0)
    undocumented_expenses: Decimal = Field(default=Decimal("0.00"), ge=0)
    amount: Decimal = Field(ge=0)


class FeeNoteItemRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    fee_note_id: str
    task_id: str | None = None
    date: datetime
    description: str
    lawyer_name: str | None = None
    hours_label: str | None = None
    duration_seconds: int
    documented_expenses: Decimal = Decimal("0.00")
    undocumented_expenses: Decimal = Decimal("0.00")
    amount: Decimal
    position: int


class FeeNoteCreate(BaseModel):
    note_id: str | None = None
    client_id: str
    notes: str | None = None
    vat_rate: Decimal | None = None
    withholding_rate: Decimal | None = None
    task_ids: list[str] = Field(default_factory=list)
    task_prices: dict[str, Decimal] = Field(default_factory=dict)
    meta: dict[str, Any] | None = None
    lines: list[FeeNoteLineInput] | None = None


class FeeNoteUpdate(BaseModel):
    notes: str | None = None
    status: FeeNoteStatus | None = None
    vat_rate: Decimal | None = None
    withholding_rate: Decimal | None = None
    task_ids: list[str] | None = None
    task_prices: dict[str, Decimal] | None = None
    meta: dict[str, Any] | None = None
    lines: list[FeeNoteLineInput] | None = None


class FeeNotePriceItemRequest(BaseModel):
    task_id: str
    amount: Decimal = Field(ge=0)


class FeeNoteRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    client_id: str
    reference_code: str
    status: FeeNoteStatus
    subtotal: Decimal
    vat_rate: Decimal
    vat_amount: Decimal
    withholding_rate: Decimal
    withholding_amount: Decimal
    total: Decimal
    issued_at: datetime | None = None
    paid_at: datetime | None = None
    notes: str | None = None
    meta: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime

    client: ClientRead | None = None
    items: list[FeeNoteItemRead] = Field(default_factory=list)


class UnbilledTaskItem(BaseModel):
    id: str
    completed_at: datetime | None = None
    title: str
    description: str | None = None
    task_type_name: str
    pricing_mode: str = "hourly"
    fixed_fee: Decimal | None = None
    lawyer_name: str
    total_duration_seconds: int
    fee_amount: Decimal | None = None
