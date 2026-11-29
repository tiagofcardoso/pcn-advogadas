"""Pydantic schemas for Metrics, Daily Briefing (09h00), and Lawyer Performance."""

from datetime import date
from typing import Literal

from pydantic import BaseModel, Field


class MetricsFilterRequest(BaseModel):
    query: str | None = Field(None, description="Termo de pesquisa (ex: 'negativa')")
    task_type_id: str | None = None
    lawyer_id: str | None = None
    client_id: str | None = None
    start_date: date | None = None
    end_date: date | None = None


class TaskTypeMetric(BaseModel):
    task_type_id: str
    task_type_name: str
    task_count: int
    total_seconds: int
    total_hours: float
    average_minutes_per_task: float


class LawyerMetric(BaseModel):
    lawyer_id: str
    lawyer_name: str
    completed_task_count: int
    total_seconds: int
    total_hours: float


class MetricsSummaryResponse(BaseModel):
    total_tasks: int
    completed_tasks: int
    total_duration_seconds: int
    total_duration_hours: float
    average_duration_minutes: float
    by_task_type: list[TaskTypeMetric]
    by_lawyer: list[LawyerMetric]


# ── Relatório Diário PCN (09h00 · Europe/Lisbon) ──


class DailyAttentionTaskItem(BaseModel):
    id: str
    title: str
    client_name: str
    lawyer_name: str | None = None
    due_date: str | None = None
    entity: str | None = None
    reasons: list[str] = Field(default_factory=list)
    urgency_rank: int = 1


class DailyLawyerSummaryRow(BaseModel):
    lawyer_id: str
    lawyer_name: str
    in_execution_count: int = 0
    waiting_count: int = 0
    completed_count: int = 0
    logged_seconds: int = 0


class DailyStatusCountRow(BaseModel):
    status_label: str
    count: int = 0


class DailyReportResponse(BaseModel):
    report_date: date
    previous_workday: date
    generated_at_iso: str
    scheduled_release_time: str = "09:00"
    timezone: str = "Europe/Lisbon"
    is_today_release_ready: bool = True
    overdue_count: int = 0
    unassigned_count: int = 0
    waiting_count: int = 0
    completed_count: int = 0
    attention_tasks: list[DailyAttentionTaskItem] = Field(default_factory=list)
    lawyer_previous_day_summary: list[DailyLawyerSummaryRow] = Field(default_factory=list)
    workflow_status_distribution: list[DailyStatusCountRow] = Field(default_factory=list)


# ── Gestão de Assiduidade & Avaliação de Desempenho ──


class LawyerPerformanceRow(BaseModel):
    lawyer_id: str
    lawyer_name: str
    role: str = "lawyer"
    tasks_started: int = 0
    tasks_completed: int = 0
    logged_seconds: int = 0
    logged_hours: float = 0.0


class MonthlyEvolutionPoint(BaseModel):
    month_key: str  # YYYY-MM
    month_label: str
    by_lawyer: list[LawyerPerformanceRow] = Field(default_factory=list)


class MonthlyAutoDigest(BaseModel):
    month_key: str  # YYYY-MM (mês anterior consolidado)
    month_label: str
    first_business_day_of_current_month: date
    is_first_business_day_today: bool = False
    top_lawyer_by_tasks: str | None = None
    top_lawyer_by_hours: str | None = None
    rows: list[LawyerPerformanceRow] = Field(default_factory=list)


class PerformanceReportResponse(BaseModel):
    period: Literal["daily", "weekly", "monthly"]
    start_date: date
    end_date: date
    rows: list[LawyerPerformanceRow] = Field(default_factory=list)
    monthly_auto_digest: MonthlyAutoDigest
    monthly_evolution: list[MonthlyEvolutionPoint] = Field(default_factory=list)
