"""Metrics, Daily Report (09h00), and Performance endpoints."""

from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from pcn.api.deps import require_admin
from pcn.core.database import get_session
from pcn.models.user import User
from pcn.schemas.metrics import (
    DailyReportResponse,
    MetricsFilterRequest,
    MetricsSummaryResponse,
    PerformanceReportResponse,
)
from pcn.services.metrics_service import MetricsService

router = APIRouter(prefix="/metrics", tags=["Relatórios e Métricas"])


@router.get("/summary", response_model=MetricsSummaryResponse)
async def get_metrics_summary(
    admin: Annotated[User, Depends(require_admin)],
    session: Annotated[AsyncSession, Depends(get_session)],
    q: str | None = Query(None, description="Pesquisa de termo (ex: 'negativa')"),
    task_type_id: str | None = None,
    lawyer_id: str | None = None,
    client_id: str | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> MetricsSummaryResponse:
    """Painel de métricas agregadas por tipo de tarefa e advogada, com suporte a pesquisa parcial."""
    filters = MetricsFilterRequest(
        query=q,
        task_type_id=task_type_id,
        lawyer_id=lawyer_id,
        client_id=client_id,
        start_date=start_date,
        end_date=end_date,
    )
    metric_svc = MetricsService(session)
    return await metric_svc.get_summary(filters)


@router.get("/daily-report", response_model=DailyReportResponse)
async def get_daily_report(
    admin: Annotated[User, Depends(require_admin)],
    session: Annotated[AsyncSession, Depends(get_session)],
    ref_date: date | None = Query(
        None, description="Data de referência do Relatório Diário PCN (YYYY-MM-DD)"
    ),
) -> DailyReportResponse:
    """Relatório Diário PCN (09h00 · Europe/Lisbon) exclusivo da Direção."""
    metric_svc = MetricsService(session)
    return await metric_svc.get_daily_report(ref_date=ref_date)


@router.get("/performance", response_model=PerformanceReportResponse)
async def get_performance_report(
    admin: Annotated[User, Depends(require_admin)],
    session: Annotated[AsyncSession, Depends(get_session)],
    period: Literal["daily", "weekly", "monthly"] = Query("monthly"),
    ref_date: date | None = Query(None, description="Data âncora (YYYY-MM-DD)"),
) -> PerformanceReportResponse:
    """Avaliação de Desempenho por Advogada (Diário, Semanal, Mensal + Súmula do 1.º dia útil)."""
    metric_svc = MetricsService(session)
    return await metric_svc.get_performance_report(period=period, ref_date=ref_date)
