"""Metrics, Daily Briefing (09h00), and Lawyer Performance service."""

import calendar
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from pcn.core.clock import system_clock
from pcn.domain.deadlines import first_business_day_of_month, previous_business_day
from pcn.domain.enums import TaskStatus, UserRole
from pcn.models.task import Task
from pcn.models.task_time_session import TaskTimeSession
from pcn.models.user import User
from pcn.repositories.task_repository import TaskRepository
from pcn.schemas.metrics import (
    DailyAttentionTaskItem,
    DailyLawyerSummaryRow,
    DailyReportResponse,
    DailyStatusCountRow,
    LawyerMetric,
    LawyerPerformanceRow,
    MetricsFilterRequest,
    MetricsSummaryResponse,
    MonthlyAutoDigest,
    MonthlyEvolutionPoint,
    PerformanceReportResponse,
    TaskTypeMetric,
)

_WAITING_V6_LABELS = frozenset(
    {
        "A aguardar",
        "A aguardar cliente",
        "A aguardar entidade",
        "A aguardar terceiros",
    }
)

_WORKFLOW_STATUS_ORDER = (
    "Por iniciar",
    "Em curso",
    "Pausada",
    "A aguardar",
    "A aguardar cliente",
    "A aguardar entidade",
    "A aguardar terceiros",
    "Redistribuída",
    "Concluída",
    "Cancelada",
)

_PT_MONTHS = (
    "",
    "Janeiro",
    "Fevereiro",
    "Março",
    "Abril",
    "Maio",
    "Junho",
    "Julho",
    "Agosto",
    "Setembro",
    "Outubro",
    "Novembro",
    "Dezembro",
)


def _lisbon_now() -> datetime:
    now_utc = system_clock.now()
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=UTC)
    try:
        return now_utc.astimezone(ZoneInfo("Europe/Lisbon"))
    except ZoneInfoNotFoundError:
        return now_utc


def _resolve_v6_status(task: Task) -> str:
    meta_st = str(task.meta.get("v6_status") or "").strip()
    if task.status == TaskStatus.COMPLETED:
        return "Concluída"
    if task.status == TaskStatus.IN_PROGRESS:
        return "Em curso"
    if task.status == TaskStatus.PAUSED:
        if meta_st in _WAITING_V6_LABELS or meta_st == "Cancelada":
            return meta_st
        return "Pausada"
    if meta_st in _WORKFLOW_STATUS_ORDER:
        return meta_st
    return "Por iniciar"


def _to_date(dt: datetime | str | None) -> date | None:
    if dt is None:
        return None
    if isinstance(dt, datetime):
        return dt.date()
    if isinstance(dt, str) and len(dt) >= 10:
        try:
            return date.fromisoformat(dt[:10])
        except ValueError:
            return None
    return None


class MetricsService:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session
        self.task_repo = TaskRepository(session)

    async def get_summary(self, filters: MetricsFilterRequest) -> MetricsSummaryResponse:
        """Computes consolidated metrics grouped by Task Type and by Lawyer with partial text search."""
        query = select(Task).options(selectinload(Task.task_type), selectinload(Task.assignee))

        if filters.query:
            term = f"%{filters.query.strip()}%"
            query = query.where((Task.title.ilike(term)) | (Task.description.ilike(term)))
        if filters.task_type_id:
            query = query.where(Task.task_type_id == filters.task_type_id)
        if filters.lawyer_id:
            query = query.where(Task.assigned_to == filters.lawyer_id)
        if filters.client_id:
            query = query.where(Task.client_id == filters.client_id)
        if filters.start_date:
            query = query.where(func.date(Task.created_at) >= filters.start_date)
        if filters.end_date:
            query = query.where(func.date(Task.created_at) <= filters.end_date)

        result = await self.session.execute(query)
        tasks = result.scalars().all()

        total_tasks = len(tasks)
        completed_tasks = sum(1 for t in tasks if t.status == TaskStatus.COMPLETED)
        total_seconds = sum(t.total_duration_seconds for t in tasks)
        total_hours = round(total_seconds / 3600.0, 2)
        avg_minutes = round((total_seconds / 60.0) / total_tasks, 1) if total_tasks > 0 else 0.0

        type_groups: dict[str, list[Task]] = defaultdict(list)
        for t in tasks:
            type_groups[t.task_type_id].append(t)

        by_task_type: list[TaskTypeMetric] = []
        for type_id, group in type_groups.items():
            type_name = group[0].task_type.name if group[0].task_type else "Outros"
            t_seconds = sum(t.total_duration_seconds for t in group)
            t_count = len(group)
            by_task_type.append(
                TaskTypeMetric(
                    task_type_id=type_id,
                    task_type_name=type_name,
                    task_count=t_count,
                    total_seconds=t_seconds,
                    total_hours=round(t_seconds / 3600.0, 2),
                    average_minutes_per_task=round((t_seconds / 60.0) / t_count, 1)
                    if t_count > 0
                    else 0.0,
                )
            )
        by_task_type.sort(key=lambda m: m.total_seconds, reverse=True)

        lawyer_groups: dict[str, list[Task]] = defaultdict(list)
        for t in tasks:
            if t.assigned_to:
                lawyer_groups[t.assigned_to].append(t)

        by_lawyer: list[LawyerMetric] = []
        for l_id, group in lawyer_groups.items():
            l_name = group[0].assignee.name if group[0].assignee else "Desconhecido"
            l_completed = sum(1 for t in group if t.status == TaskStatus.COMPLETED)
            l_seconds = sum(t.total_duration_seconds for t in group)
            by_lawyer.append(
                LawyerMetric(
                    lawyer_id=l_id,
                    lawyer_name=l_name,
                    completed_task_count=l_completed,
                    total_seconds=l_seconds,
                    total_hours=round(l_seconds / 3600.0, 2),
                )
            )
        by_lawyer.sort(key=lambda m: m.total_seconds, reverse=True)

        return MetricsSummaryResponse(
            total_tasks=total_tasks,
            completed_tasks=completed_tasks,
            total_duration_seconds=total_seconds,
            total_duration_hours=total_hours,
            average_duration_minutes=avg_minutes,
            by_task_type=by_task_type,
            by_lawyer=by_lawyer,
        )

    async def get_daily_report(self, ref_date: date | None = None) -> DailyReportResponse:
        """Builds Relatório Diário PCN (09h00 · Europe/Lisbon)."""
        await self.task_repo.checkpoint_active_sessions()
        now_lx = _lisbon_now()
        is_ready = now_lx.hour >= 9
        effective_date = ref_date or (
            now_lx.date() if is_ready else previous_business_day(now_lx.date() + timedelta(days=0))
        )
        # Even before 09h00, if explicit ref_date is omitted and today is the first access,
        # keep today's date when >=09h00 or previous business day edition before 09h00.
        if ref_date is not None:
            effective_date = ref_date
        prev_workday = previous_business_day(effective_date)
        tomorrow = effective_date + timedelta(days=1)

        tasks_res = await self.session.execute(
            select(Task)
            .where(Task.status != TaskStatus.ARCHIVED)
            .options(
                selectinload(Task.client),
                selectinload(Task.assignee),
                selectinload(Task.time_sessions),
            )
        )
        tasks = list(tasks_res.scalars().all())

        users_res = await self.session.execute(
            select(User)
            .where(User.is_active.is_(True), User.role != UserRole.MASTER)
            .order_by(User.name.asc())
        )
        lawyers = list(users_res.scalars().all())

        overdue_count = 0
        unassigned_count = 0
        waiting_count = 0
        completed_count = 0

        status_counts: dict[str, int] = {st: 0 for st in _WORKFLOW_STATUS_ORDER}
        attention_items: list[DailyAttentionTaskItem] = []

        for t in tasks:
            v6_st = _resolve_v6_status(t)
            status_counts[v6_st] = status_counts.get(v6_st, 0) + 1

            if v6_st == "Concluída":
                completed_count += 1
                continue
            if v6_st == "Cancelada":
                continue

            is_unassigned = t.assigned_to is None or t.status == TaskStatus.POOL
            if is_unassigned:
                unassigned_count += 1

            if v6_st in _WAITING_V6_LABELS:
                waiting_count += 1

            due_d = _to_date(t.due_date)
            is_overdue = due_d is not None and due_d < effective_date
            is_due_today = due_d is not None and due_d == effective_date
            is_due_tomorrow = due_d is not None and due_d == tomorrow

            if is_overdue:
                overdue_count += 1

            reasons: list[str] = []
            rank = 99
            if is_overdue:
                reasons.append("Prazo ultrapassado")
                rank = min(rank, 1)
            if is_due_today:
                reasons.append("Termina hoje")
                rank = min(rank, 2)
            if is_due_tomorrow:
                reasons.append("Termina amanhã")
                rank = min(rank, 3)
            if is_unassigned:
                reasons.append("Sem responsável atribuído")
                rank = min(rank, 4)

            if reasons:
                attention_items.append(
                    DailyAttentionTaskItem(
                        id=t.id,
                        title=t.title,
                        client_name=t.client.name if t.client else "Cliente",
                        lawyer_name=t.assignee.name if t.assignee else None,
                        due_date=due_d.isoformat() if due_d else None,
                        entity=str(t.meta.get("entity") or "") or None,
                        reasons=reasons,
                        urgency_rank=rank,
                    )
                )

        attention_items.sort(key=lambda item: (item.urgency_rank, item.due_date or "9999-12-31"))

        # Resumo por Advogada — baseado nas tarefas trabalhadas no dia útil anterior (prev_workday)
        lawyer_rows: list[DailyLawyerSummaryRow] = []
        for lw in lawyers:
            lw_tasks = [t for t in tasks if t.assigned_to == lw.id]
            in_exec = 0
            in_wait = 0
            comp = 0
            sec_prev_day = 0

            for t in lw_tasks:
                sessions_on_prev = [
                    s for s in (t.time_sessions or []) if _to_date(s.started_at) == prev_workday
                ]
                session_sec = sum(int(s.duration_seconds or 0) for s in sessions_on_prev)

                touched_prev = (
                    len(sessions_on_prev) > 0
                    or _to_date(t.completed_at) == prev_workday
                    or _to_date(t.updated_at) == prev_workday
                    or _to_date(t.meta.get("start_date")) == prev_workday
                )
                if not touched_prev:
                    continue

                v6_st = _resolve_v6_status(t)
                if _to_date(t.completed_at) == prev_workday or v6_st == "Concluída":
                    comp += 1
                elif v6_st in _WAITING_V6_LABELS:
                    in_wait += 1
                elif v6_st in ("Em curso", "Pausada"):
                    in_exec += 1

                if session_sec > 0:
                    sec_prev_day += session_sec
                elif len(t.time_sessions or []) == 0 and _to_date(t.updated_at) == prev_workday:
                    sec_prev_day += int(t.total_duration_seconds or 0)

            lawyer_rows.append(
                DailyLawyerSummaryRow(
                    lawyer_id=lw.id,
                    lawyer_name=lw.name,
                    in_execution_count=in_exec,
                    waiting_count=in_wait,
                    completed_count=comp,
                    logged_seconds=sec_prev_day,
                )
            )

        workflow_rows = [
            DailyStatusCountRow(status_label=st, count=status_counts.get(st, 0))
            for st in _WORKFLOW_STATUS_ORDER
        ]

        return DailyReportResponse(
            report_date=effective_date,
            previous_workday=prev_workday,
            generated_at_iso=now_lx.isoformat(),
            scheduled_release_time="09:00",
            timezone="Europe/Lisbon",
            is_today_release_ready=is_ready,
            overdue_count=overdue_count,
            unassigned_count=unassigned_count,
            waiting_count=waiting_count,
            completed_count=completed_count,
            attention_tasks=attention_items,
            lawyer_previous_day_summary=lawyer_rows,
            workflow_status_distribution=workflow_rows,
        )

    def _aggregate_lawyer_window(
        self,
        lawyers: list[User],
        tasks: list[Task],
        sessions: list[TaskTimeSession],
        start_d: date,
        end_d: date,
    ) -> list[LawyerPerformanceRow]:
        sessions_by_user: dict[str, int] = defaultdict(int)
        first_session_by_task: dict[str, date] = {}

        for s in sessions:
            sd = _to_date(s.started_at)
            if sd is None:
                continue
            if s.task_id not in first_session_by_task or sd < first_session_by_task[s.task_id]:
                first_session_by_task[s.task_id] = sd
            if start_d <= sd <= end_d:
                sessions_by_user[s.user_id] += int(s.duration_seconds or 0)

        rows: list[LawyerPerformanceRow] = []
        for lw in lawyers:
            lw_tasks = [t for t in tasks if t.assigned_to == lw.id]
            started_count = 0
            completed_count = 0
            fallback_manual_sec = 0

            for t in lw_tasks:
                # Started date: explicit meta start_date -> earliest time session -> created_at (if active/done)
                explicit_start = _to_date(t.meta.get("start_date"))
                sess_start = first_session_by_task.get(t.id)
                inferred_start = explicit_start or sess_start
                if inferred_start is None and t.status in (
                    TaskStatus.IN_PROGRESS,
                    TaskStatus.PAUSED,
                    TaskStatus.COMPLETED,
                ):
                    inferred_start = _to_date(t.created_at)

                if inferred_start and start_d <= inferred_start <= end_d:
                    started_count += 1

                comp_d = _to_date(t.completed_at) or (
                    _to_date(t.updated_at) if t.status == TaskStatus.COMPLETED else None
                )
                if t.status == TaskStatus.COMPLETED and comp_d and start_d <= comp_d <= end_d:
                    completed_count += 1

                # Include manual task duration when no timer session rows exist for this task
                if t.id not in first_session_by_task and (t.total_duration_seconds or 0) > 0:
                    ref_d = comp_d or _to_date(t.updated_at) or _to_date(t.created_at)
                    if ref_d and start_d <= ref_d <= end_d:
                        fallback_manual_sec += int(t.total_duration_seconds or 0)

            total_sec = sessions_by_user.get(lw.id, 0) + fallback_manual_sec
            rows.append(
                LawyerPerformanceRow(
                    lawyer_id=lw.id,
                    lawyer_name=lw.name,
                    role=lw.role.value,
                    tasks_started=started_count,
                    tasks_completed=completed_count,
                    logged_seconds=total_sec,
                    logged_hours=round(total_sec / 3600.0, 2),
                )
            )

        rows.sort(
            key=lambda r: (r.tasks_completed, r.logged_seconds, r.tasks_started),
            reverse=True,
        )
        return rows

    async def get_performance_report(
        self,
        period: Literal["daily", "weekly", "monthly"] = "monthly",
        ref_date: date | None = None,
    ) -> PerformanceReportResponse:
        """Compiles Lawyer Performance (Started, Completed, Hours) + 1st-Business-Day Monthly Digest."""
        await self.task_repo.checkpoint_active_sessions()
        today = _lisbon_now().date()
        anchor = ref_date or today

        if period == "daily":
            start_d = anchor
            end_d = anchor
        elif period == "weekly":
            start_d = anchor - timedelta(days=anchor.weekday())
            end_d = start_d + timedelta(days=6)
        else:
            last_day = calendar.monthrange(anchor.year, anchor.month)[1]
            start_d = date(anchor.year, anchor.month, 1)
            end_d = date(anchor.year, anchor.month, last_day)

        users_res = await self.session.execute(
            select(User)
            .where(User.is_active.is_(True), User.role != UserRole.MASTER)
            .order_by(User.name.asc())
        )
        lawyers = list(users_res.scalars().all())

        tasks_res = await self.session.execute(
            select(Task).where(Task.status != TaskStatus.ARCHIVED)
        )
        tasks = list(tasks_res.scalars().all())

        sessions_res = await self.session.execute(select(TaskTimeSession))
        sessions = list(sessions_res.scalars().all())

        current_rows = self._aggregate_lawyer_window(lawyers, tasks, sessions, start_d, end_d)

        # Previous calendar month consolidated on 1st business day of current month
        first_bday_current = first_business_day_of_month(today.year, today.month)
        if today.month == 1:
            prev_y, prev_m = today.year - 1, 12
        else:
            prev_y, prev_m = today.year, today.month - 1
        prev_start = date(prev_y, prev_m, 1)
        prev_end = date(prev_y, prev_m, calendar.monthrange(prev_y, prev_m)[1])
        prev_rows = self._aggregate_lawyer_window(lawyers, tasks, sessions, prev_start, prev_end)

        top_by_tasks = (
            max(prev_rows, key=lambda r: (r.tasks_completed, r.tasks_started)).lawyer_name
            if prev_rows and any(r.tasks_completed > 0 or r.tasks_started > 0 for r in prev_rows)
            else None
        )
        top_by_hours = (
            max(prev_rows, key=lambda r: r.logged_seconds).lawyer_name
            if prev_rows and any(r.logged_seconds > 0 for r in prev_rows)
            else None
        )

        auto_digest = MonthlyAutoDigest(
            month_key=f"{prev_y:04d}-{prev_m:02d}",
            month_label=f"{_PT_MONTHS[prev_m]} de {prev_y}",
            first_business_day_of_current_month=first_bday_current,
            is_first_business_day_today=(today == first_bday_current),
            top_lawyer_by_tasks=top_by_tasks,
            top_lawyer_by_hours=top_by_hours,
            rows=prev_rows,
        )

        # Lightweight 6-month comparative evolution (zero storage overhead)
        evolution: list[MonthlyEvolutionPoint] = []
        y_cursor, m_cursor = anchor.year, anchor.month
        months_to_build: list[tuple[int, int]] = []
        for _ in range(6):
            months_to_build.append((y_cursor, m_cursor))
            if m_cursor == 1:
                y_cursor -= 1
                m_cursor = 12
            else:
                m_cursor -= 1
        months_to_build.reverse()

        for yy, mm in months_to_build:
            m_s = date(yy, mm, 1)
            m_e = date(yy, mm, calendar.monthrange(yy, mm)[1])
            m_rows = self._aggregate_lawyer_window(lawyers, tasks, sessions, m_s, m_e)
            evolution.append(
                MonthlyEvolutionPoint(
                    month_key=f"{yy:04d}-{mm:02d}",
                    month_label=f"{_PT_MONTHS[mm][:3]} {yy}",
                    by_lawyer=m_rows,
                )
            )

        return PerformanceReportResponse(
            period=period,
            start_date=start_d,
            end_date=end_d,
            rows=current_rows,
            monthly_auto_digest=auto_digest,
            monthly_evolution=evolution,
        )
