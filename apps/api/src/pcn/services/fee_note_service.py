"""Fee Note (Nota de Honorários) management service (Exclusive to Patrícia / Admin)."""

import io
import json
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from pcn.core.clock import system_clock
from pcn.core.config import Settings, get_settings
from pcn.core.errors import NotFound, PermissionDenied
from pcn.domain.enums import ADMIN_ROLES, AuditAction, FeeNoteStatus
from pcn.domain.fees import calculate_service_fee, compute_totals, money
from pcn.exporters.fee_note_xlsx import FeeNoteExcelBuilder
from pcn.models.audit_log import AuditLog
from pcn.models.fee_note import FeeNote, FeeNoteItem
from pcn.models.task import Task
from pcn.models.user import User
from pcn.repositories.client_repository import ClientRepository
from pcn.repositories.fee_note_repository import FeeNoteItemRepository, FeeNoteRepository
from pcn.repositories.task_repository import TaskRepository
from pcn.schemas.fee_note import (
    FeeNoteCreate,
    FeeNoteLineInput,
    FeeNotePriceItemRequest,
    FeeNoteUpdate,
    UnbilledTaskItem,
)

_ALLOWED_NOTE_META_KEYS = frozenset(
    {
        "subject",
        "period",
        "provisions_received",
        "credits_payments",
        "apply_vat",
    }
)


def _parse_item_date(val: datetime | str | None, fallback: datetime) -> datetime:
    if isinstance(val, datetime):
        return val if val.tzinfo else val.replace(tzinfo=UTC)
    if isinstance(val, str) and val.strip():
        raw = val.strip()
        try:
            if len(raw) == 10:
                return datetime.fromisoformat(f"{raw}T12:00:00+00:00")
            parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
        except ValueError:
            return fallback
    return fallback


def _merge_note_meta(fee_note: FeeNote, patch: dict[str, Any] | None) -> dict[str, Any]:
    current = dict(fee_note.meta)
    if patch and isinstance(patch, dict):
        for k, v in patch.items():
            if k in _ALLOWED_NOTE_META_KEYS:
                current[k] = v
    fee_note.metadata_json = json.dumps(current, ensure_ascii=False)
    return current


def _stamp_task_billed(task: Task, ref_code: str, billed_iso: str | None) -> None:
    meta = dict(task.meta)
    if billed_iso:
        meta["billed_at"] = billed_iso
        meta["billed_ref"] = ref_code
    else:
        meta.pop("billed_at", None)
        meta.pop("billed_ref", None)
    task.metadata_json = json.dumps(meta, ensure_ascii=False)


class FeeNoteService:
    def __init__(self, session: AsyncSession, settings: Settings | None = None) -> None:
        self.session = session
        self.settings = settings or get_settings()
        self.fee_note_repo = FeeNoteRepository(session)
        self.item_repo = FeeNoteItemRepository(session)
        self.task_repo = TaskRepository(session)
        self.client_repo = ClientRepository(session)

    def _verify_admin(self, user: User) -> None:
        if not user or not user.is_active:
            raise PermissionDenied("Utilizador não autenticado.")
        if user.role not in ADMIN_ROLES:
            raise PermissionDenied("Notas de honorários são exclusivas da Direção.")

    async def _audit(
        self, action: AuditAction, actor_id: str, note_id: str, meta: str | None = None
    ) -> None:
        self.session.add(
            AuditLog(
                actor_id=actor_id,
                action=action,
                entity="fee_note",
                entity_id=note_id,
                metadata_json=meta,
            )
        )

    async def list_unbilled_tasks(
        self, user: User, client_id: str | None = None
    ) -> list[UnbilledTaskItem]:
        """Lists completed, unbilled tasks (optionally filtered by client)."""
        self._verify_admin(user)
        if client_id:
            tasks = await self.task_repo.list_unbilled_completed_tasks(client_id)
        else:
            all_completed = await self.task_repo.list_direction_tasks()
            tasks = [
                t for t in all_completed if t.status.value == "completed" and t.fee_note_id is None
            ]

        items: list[UnbilledTaskItem] = []
        for t in tasks:
            if t.meta.get("billed_at"):
                continue
            tt = t.task_type
            p_mode = getattr(tt, "pricing_mode", "hourly") if tt else "hourly"
            f_fee = (
                Decimal(str(tt.fixed_fee))
                if tt and getattr(tt, "fixed_fee", None) is not None
                else None
            )
            suggested = (
                Decimal(str(t.fee_amount))
                if t.fee_amount is not None
                else calculate_service_fee(
                    t.total_duration_seconds or 0,
                    pricing_mode=p_mode,
                    hourly_rate=getattr(tt, "hourly_rate", 120.0) if tt else 120.0,
                    fixed_fee=f_fee,
                )
            )
            items.append(
                UnbilledTaskItem(
                    id=t.id,
                    completed_at=t.completed_at,
                    title=t.title,
                    description=t.description,
                    task_type_name=t.meta.get("custom_service_label")
                    or (tt.name if tt else "Geral"),
                    pricing_mode=p_mode,
                    fixed_fee=f_fee,
                    lawyer_name=t.assignee.name if t.assignee else "Não atribuído",
                    total_duration_seconds=t.total_duration_seconds or 0,
                    fee_amount=suggested,
                )
            )
        return items

    async def list_fee_notes(self, user: User, client_id: str | None = None) -> list[FeeNote]:
        self._verify_admin(user)
        notes = await self.fee_note_repo.list_by_client(client_id)
        return list(notes)

    def _recompute_note_totals(self, fee_note: FeeNote) -> None:
        meta = fee_note.meta
        apply_vat = meta.get("apply_vat", True)
        effective_vat_rate = (
            Decimal(str(fee_note.vat_rate)) if apply_vat is not False else Decimal("0.0000")
        )
        withholding_rate = Decimal(str(fee_note.withholding_rate))

        fee_amounts = [Decimal(str(it.amount or 0)) for it in fee_note.items]
        doc_exp = money(
            sum((Decimal(str(it.documented_expenses or 0)) for it in fee_note.items), Decimal("0"))
        )
        undoc_exp = money(
            sum(
                (Decimal(str(it.undocumented_expenses or 0)) for it in fee_note.items),
                Decimal("0"),
            )
        )
        provisions = money(max(Decimal("0"), Decimal(str(meta.get("provisions_received") or 0))))
        credits = money(max(Decimal("0"), Decimal(str(meta.get("credits_payments") or 0))))

        base_totals = compute_totals(
            fee_amounts, vat_rate=effective_vat_rate, withholding_rate=withholding_rate
        )
        fee_note.subtotal = base_totals.subtotal
        fee_note.vat_amount = base_totals.vat_amount
        fee_note.withholding_amount = base_totals.withholding_amount
        fee_note.total = money(base_totals.total + doc_exp + undoc_exp - provisions - credits)

    async def _apply_lines_or_tasks(
        self,
        fee_note: FeeNote,
        *,
        client_id: str,
        lines: list[FeeNoteLineInput] | None,
        task_ids: list[str] | None,
        task_prices: dict[str, Decimal] | None,
    ) -> None:
        note_id = str(fee_note.id)
        now = system_clock.now()
        is_issued = fee_note.status in (FeeNoteStatus.ISSUED, FeeNoteStatus.PAID)
        billed_iso = (fee_note.issued_at or now).isoformat() if is_issued else None

        # Track previously linked tasks so removed tasks are cleanly released
        prev_tasks = (
            (await self.session.execute(select(Task).where(Task.fee_note_id == note_id)))
            .scalars()
            .all()
        )
        prev_task_map = {t.id: t for t in prev_tasks}

        # Delete existing items in a single SQL query and populate relationship cleanly
        await self.session.execute(delete(FeeNoteItem).where(FeeNoteItem.fee_note_id == note_id))
        await self.session.flush()
        refreshed = await self.fee_note_repo.get_with_items(note_id)
        if refreshed is not None:
            fee_note = refreshed

        kept_task_ids: set[str] = set()

        if lines is not None:
            for pos, ln in enumerate(lines, start=1):
                linked_task: Task | None = None
                if ln.task_id:
                    linked_task = await self.task_repo.get_by_id_with_relations(ln.task_id)
                amount = money(Decimal(str(ln.amount or 0)))
                doc_e = money(Decimal(str(ln.documented_expenses or 0)))
                undoc_e = money(Decimal(str(ln.undocumented_expenses or 0)))

                if linked_task and linked_task.client_id == client_id:
                    kept_task_ids.add(linked_task.id)
                    linked_task.fee_amount = float(amount)
                    linked_task.fee_note_id = note_id
                    if is_issued:
                        _stamp_task_billed(linked_task, fee_note.reference_code, billed_iso)

                item = FeeNoteItem(
                    fee_note_id=note_id,
                    task_id=linked_task.id if linked_task else None,
                    date=_parse_item_date(
                        ln.date,
                        (linked_task.completed_at or linked_task.updated_at or now)
                        if linked_task
                        else now,
                    ),
                    description=ln.description.strip()[:500],
                    lawyer_name=ln.lawyer_name
                    or (
                        linked_task.assignee.name if linked_task and linked_task.assignee else None
                    ),
                    hours_label=ln.hours_label,
                    duration_seconds=ln.duration_seconds
                    or (linked_task.total_duration_seconds if linked_task else 0)
                    or 0,
                    documented_expenses=doc_e,
                    undocumented_expenses=undoc_e,
                    amount=amount,
                    position=pos,
                )
                fee_note.items.append(item)
        else:
            if task_ids is not None and len(task_ids) > 0:
                tasks_to_bill = []
                for t_id in task_ids:
                    t = await self.task_repo.get_by_id_with_relations(t_id)
                    if t and t.client_id == client_id:
                        tasks_to_bill.append(t)
            elif task_ids is not None and len(task_ids) == 0:
                tasks_to_bill = []
            else:
                all_client_tasks = await self.task_repo.list_direction_tasks(client_id=client_id)
                tasks_to_bill = [
                    t
                    for t in all_client_tasks
                    if (t.fee_note_id is None or t.fee_note_id == note_id)
                    and not t.meta.get("billed_at")
                ]

            for pos, task in enumerate(tasks_to_bill, start=1):
                kept_task_ids.add(task.id)
                if task_prices and task.id in task_prices:
                    amount = money(Decimal(str(task_prices[task.id])))
                    task.fee_amount = float(amount)
                elif task.fee_amount is not None:
                    amount = money(Decimal(str(task.fee_amount)))
                else:
                    tt = task.task_type
                    amount = calculate_service_fee(
                        task.total_duration_seconds or 0,
                        pricing_mode=getattr(tt, "pricing_mode", "hourly") if tt else "hourly",
                        hourly_rate=getattr(tt, "hourly_rate", 120.0) if tt else 120.0,
                        fixed_fee=getattr(tt, "fixed_fee", None) if tt else None,
                    )

                hours_str = (
                    f"{(task.total_duration_seconds / 3600):.2f} h"
                    if (task.total_duration_seconds or 0) > 0
                    else None
                )
                item = FeeNoteItem(
                    fee_note_id=note_id,
                    task_id=task.id,
                    date=task.completed_at or task.updated_at or now,
                    description=f"{task.title}{' — ' + task.description if task.description else ''}"[
                        :500
                    ],
                    lawyer_name=task.assignee.name if task.assignee else None,
                    hours_label=hours_str,
                    duration_seconds=task.total_duration_seconds or 0,
                    documented_expenses=Decimal(str(task.meta.get("documented_expenses") or 0)),
                    undocumented_expenses=Decimal(str(task.meta.get("undocumented_expenses") or 0)),
                    amount=amount,
                    position=pos,
                )
                fee_note.items.append(item)
                task.fee_note_id = note_id
                if is_issued:
                    _stamp_task_billed(task, fee_note.reference_code, billed_iso)

        # Detach any task that was removed from this note so it isn't orphaned
        for old_id, old_task in prev_task_map.items():
            if old_id not in kept_task_ids:
                old_task.fee_note_id = None
                _stamp_task_billed(old_task, "", None)

    async def create_draft(self, user: User, data: FeeNoteCreate) -> FeeNote:
        """Creates or updates a fee note draft (or specific note_id) with tasks/lines and prices."""
        self._verify_admin(user)
        client = await self.client_repo.get_by_id_or_name(data.client_id)
        if not client:
            all_clients = await self.client_repo.list_all(limit=1)
            client = all_clients[0] if all_clients else None
        if not client:
            raise NotFound("Cliente não encontrado.")

        vat_rate = (
            Decimal(str(data.vat_rate))
            if data.vat_rate is not None
            else Decimal(str(self.settings.DEFAULT_VAT_RATE))
        )
        withholding_rate = (
            Decimal(str(data.withholding_rate))
            if data.withholding_rate is not None
            else Decimal(str(self.settings.DEFAULT_WITHHOLDING_RATE))
        )

        fee_note: FeeNote | None = None
        if data.note_id:
            fee_note = await self.fee_note_repo.get_with_items(data.note_id)

        if not fee_note:
            existing = await self.fee_note_repo.get_latest_by_client(client.id)
            if existing and existing.status == FeeNoteStatus.DRAFT:
                fee_note = existing

        if fee_note:
            note_id = str(fee_note.id)
            fee_note.vat_rate = vat_rate
            fee_note.withholding_rate = withholding_rate
            if data.notes is not None:
                fee_note.notes = data.notes
        else:
            ref_code = await self.fee_note_repo.next_reference_code(self.settings.FEE_NOTE_PREFIX)
            fee_note = FeeNote(
                client_id=client.id,
                reference_code=ref_code,
                status=FeeNoteStatus.DRAFT,
                vat_rate=vat_rate,
                withholding_rate=withholding_rate,
                notes=data.notes,
            )
            await self.fee_note_repo.add(fee_note)
            await self.session.flush()
            note_id = str(fee_note.id)

        if data.meta is not None:
            _merge_note_meta(fee_note, data.meta)

        await self._apply_lines_or_tasks(
            fee_note,
            client_id=client.id,
            lines=data.lines,
            task_ids=data.task_ids if data.lines is None else None,
            task_prices=data.task_prices,
        )
        self._recompute_note_totals(fee_note)

        await self._audit(AuditAction.TASK_TRANSITION, user.id, note_id, "Fee note saved/updated")
        await self.session.commit()
        loaded = await self.fee_note_repo.get_with_items(note_id)
        return loaded or fee_note

    async def update_fee_note(self, user: User, note_id: str, data: FeeNoteUpdate) -> FeeNote:
        """Updates a draft OR post-issuance archived fee note while preserving task billing locks."""
        self._verify_admin(user)
        fee_note = await self.fee_note_repo.get_with_items(note_id)
        if not fee_note:
            raise NotFound("Nota de honorários não encontrada.")

        was_issued = fee_note.status in (FeeNoteStatus.ISSUED, FeeNoteStatus.PAID)

        if data.notes is not None:
            fee_note.notes = data.notes
        if data.vat_rate is not None:
            fee_note.vat_rate = Decimal(str(data.vat_rate))
        if data.withholding_rate is not None:
            fee_note.withholding_rate = Decimal(str(data.withholding_rate))
        if data.status is not None:
            fee_note.status = data.status
            if data.status == FeeNoteStatus.ISSUED and not fee_note.issued_at:
                fee_note.issued_at = system_clock.now()
            elif data.status == FeeNoteStatus.PAID and not fee_note.paid_at:
                fee_note.paid_at = system_clock.now()
        if data.meta is not None:
            _merge_note_meta(fee_note, data.meta)

        if data.lines is not None or data.task_ids is not None or data.task_prices is not None:
            await self._apply_lines_or_tasks(
                fee_note,
                client_id=fee_note.client_id,
                lines=data.lines,
                task_ids=data.task_ids,
                task_prices=data.task_prices,
            )

        self._recompute_note_totals(fee_note)

        audit_detail = "Issued fee note rectified" if was_issued else "Draft fee note updated"
        await self._audit(AuditAction.TASK_TRANSITION, user.id, fee_note.id, audit_detail)
        await self.session.commit()
        loaded = await self.fee_note_repo.get_with_items(fee_note.id)
        return loaded or fee_note

    async def update_item_price(
        self, user: User, note_id: str, data: FeeNotePriceItemRequest
    ) -> FeeNote:
        """Patrícia enters or edits the price for an individual task item (draft or archived)."""
        self._verify_admin(user)
        fee_note = await self.fee_note_repo.get_with_items(note_id)
        if not fee_note:
            fee_note = await self.fee_note_repo.get_latest_by_client(note_id)
        if not fee_note:
            raise NotFound("Nota de honorários não encontrada.")

        task = await self.task_repo.get_by_id_with_relations(data.task_id)
        if task:
            task.fee_amount = float(data.amount)

        target_item = next((it for it in fee_note.items if it.task_id == data.task_id), None)
        if target_item:
            target_item.amount = data.amount
            if task:
                target_item.duration_seconds = task.total_duration_seconds
                target_item.lawyer_name = task.assignee.name if task.assignee else None
        elif task:
            target_item = FeeNoteItem(
                fee_note_id=fee_note.id,
                task_id=task.id,
                date=task.completed_at or task.updated_at or system_clock.now(),
                description=f"{task.title}{' — ' + task.description if task.description else ''}"[
                    :500
                ],
                lawyer_name=task.assignee.name if task.assignee else None,
                duration_seconds=task.total_duration_seconds,
                amount=data.amount,
                position=len(fee_note.items) + 1,
            )
            await self.item_repo.add(target_item)
            fee_note.items.append(target_item)
            task.fee_note_id = fee_note.id
        else:
            raise NotFound("Item não encontrado nesta nota.")

        self._recompute_note_totals(fee_note)
        await self._audit(
            AuditAction.TASK_TRANSITION,
            user.id,
            fee_note.id,
            f"Item price updated ({data.task_id})",
        )
        await self.session.commit()
        return fee_note

    async def issue_fee_note(self, user: User, note_id: str) -> FeeNote:
        """Finalizes the fee note into an official issued document and locks tasks from re-billing."""
        self._verify_admin(user)
        fee_note = await self.fee_note_repo.get_with_items(note_id)
        if not fee_note:
            raise NotFound("Nota de honorários não encontrada.")

        now = system_clock.now()
        fee_note.status = FeeNoteStatus.ISSUED
        if not fee_note.issued_at:
            fee_note.issued_at = now

        billed_iso = fee_note.issued_at.isoformat()
        for it in fee_note.items:
            if it.task_id:
                t = await self.task_repo.get_by_id(it.task_id)
                if t:
                    t.fee_note_id = fee_note.id
                    _stamp_task_billed(t, fee_note.reference_code, billed_iso)

        await self._audit(AuditAction.FEE_NOTE_ISSUED, user.id, fee_note.id)
        await self.session.commit()
        loaded = await self.fee_note_repo.get_with_items(fee_note.id)
        return loaded or fee_note

    async def delete_fee_note(self, user: User, note_id: str, release_tasks: bool = False) -> None:
        """Deletes a fee note from the archive.

        For drafts or when release_tasks=True, tasks return to unbilled pool.
        For issued notes when release_tasks=False (archive cleanup), tasks keep billed_at
        so old completed work does not reappear as unbilled.
        """
        self._verify_admin(user)
        fee_note = await self.fee_note_repo.get_with_items(note_id)
        if not fee_note:
            raise NotFound("Nota de honorários não encontrada.")

        was_draft = fee_note.status == FeeNoteStatus.DRAFT
        should_release = was_draft or release_tasks
        ref_code = fee_note.reference_code
        billed_iso = (fee_note.issued_at or system_clock.now()).isoformat()

        linked_tasks = (
            (await self.session.execute(select(Task).where(Task.fee_note_id == fee_note.id)))
            .scalars()
            .all()
        )
        for t in linked_tasks:
            t.fee_note_id = None
            if should_release:
                _stamp_task_billed(t, "", None)
            else:
                _stamp_task_billed(t, ref_code, billed_iso)

        await self.fee_note_repo.delete(fee_note)
        await self._audit(
            AuditAction.TASK_TRANSITION,
            user.id,
            note_id,
            f"Deleted fee note {ref_code} (release_tasks={should_release})",
        )
        await self.session.commit()

    async def mark_as_paid(self, user: User, note_id: str) -> FeeNote:
        self._verify_admin(user)
        fee_note = await self.fee_note_repo.get_with_items(note_id)
        if not fee_note:
            raise NotFound("Nota de honorários não encontrada.")

        fee_note.status = FeeNoteStatus.PAID
        fee_note.paid_at = system_clock.now()
        await self._audit(AuditAction.FEE_NOTE_PAID, user.id, fee_note.id)
        await self.session.commit()
        return fee_note

    async def export_excel(
        self, user: User, note_id: str, include_internal_metrics: bool = False
    ) -> tuple[io.BytesIO, str]:
        """Generates the styled Excel file using FeeNoteExcelBuilder."""
        self._verify_admin(user)
        fee_note = await self.fee_note_repo.get_with_items(note_id)
        if not fee_note:
            fee_note = await self.fee_note_repo.get_latest_by_client(note_id)

        if not fee_note:
            client = await self.client_repo.get_by_id_or_name(note_id)
            if client:
                fee_note = await self.create_draft(user, FeeNoteCreate(client_id=client.id))

        if not fee_note:
            raise NotFound("Nota de honorários não encontrada.")

        items_payload = [
            {
                "date": it.date,
                "description": it.description,
                "lawyer_name": it.lawyer_name,
                "duration_seconds": it.duration_seconds,
                "amount": it.amount,
            }
            for it in fee_note.items
        ]

        buffer = FeeNoteExcelBuilder.build(
            reference_code=fee_note.reference_code,
            issued_at=fee_note.issued_at or system_clock.now(),
            client_name=fee_note.client.name,
            client_nif=fee_note.client.nif,
            client_process_ref=fee_note.client.process_reference,
            items=items_payload,
            subtotal=fee_note.subtotal,
            vat_rate=fee_note.vat_rate,
            vat_amount=fee_note.vat_amount,
            withholding_rate=fee_note.withholding_rate,
            withholding_amount=fee_note.withholding_amount,
            total=fee_note.total,
            notes=fee_note.notes,
            include_internal_metrics=include_internal_metrics,
            logo_path=self.settings.LOGO_PATH,
        )

        suffix = "Interno" if include_internal_metrics else "Cliente"
        filename = f"Nota_Honorarios_{fee_note.reference_code}_{suffix}.xlsx"
        return buffer, filename
