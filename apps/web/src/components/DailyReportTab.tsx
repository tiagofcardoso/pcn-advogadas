"use client";

import React, { useEffect, useState } from "react";
import { Task, UserProfile } from "@/lib/types";
import {
  V6_STATUS_LIST,
  formatIsoDatePt,
  getTaskV6Status,
  getV6BadgeClass,
  isWaitingStatus,
} from "@/lib/v6Helpers";
import { getDailyReportApi } from "@/lib/api";
import { RefreshCw, Clock, AlertTriangle } from "lucide-react";

interface DailyReportTabProps {
  authToken?: string | null;
  apiConnected?: boolean;
  tasks: Task[];
  usersList: UserProfile[];
  onOpenTaskDetails?: (task: Task) => void;
}

function getPreviousBusinessDayIso(refIso: string): string {
  const d = new Date(`${refIso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return d.toISOString().slice(0, 10);
}

function addDaysIso(refIso: string, delta: number): string {
  const d = new Date(`${refIso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function formatHoursMinutes(seconds: number): string {
  const sec = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

export default function DailyReportTab({
  authToken,
  apiConnected,
  tasks,
  usersList,
  onOpenTaskDetails,
}: DailyReportTabProps) {
  const getLisbonClock = () => {
    try {
      const now = new Date();
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Lisbon",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hour12: false,
      }).formatToParts(now);
      const y = parts.find((p) => p.type === "year")?.value || "2026";
      const m = parts.find((p) => p.type === "month")?.value || "01";
      const d = parts.find((p) => p.type === "day")?.value || "01";
      const h = parseInt(parts.find((p) => p.type === "hour")?.value || "9", 10);
      return { todayIso: `${y}-${m}-${d}`, hour: h };
    } catch {
      const now = new Date();
      return {
        todayIso: now.toISOString().slice(0, 10),
        hour: now.getHours(),
      };
    }
  };

  const clock = getLisbonClock();
  const is9amReached = clock.hour >= 9;
  const defaultEffectiveDate = is9amReached
    ? clock.todayIso
    : getPreviousBusinessDayIso(clock.todayIso);

  const [selectedDate, setSelectedDate] =
    useState<string>(defaultEffectiveDate);
  const [serverData, setServerData] = useState<any | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  const fetchReport = async (targetDate: string) => {
    if (!authToken || !apiConnected) return;
    setIsRefreshing(true);
    try {
      const data = await getDailyReportApi(authToken, targetDate);
      if (data) setServerData(data);
    } catch {
      // Fallback to local computed view seamlessly
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    fetchReport(selectedDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authToken, apiConnected, selectedDate, tasks.length]);

  const activeTasks = React.useMemo(
    () => tasks.filter((t) => t.status !== "archived"),
    [tasks]
  );

  const prevWorkdayIso =
    serverData?.previous_workday || getPreviousBusinessDayIso(selectedDate);
  const tomorrowIso = addDaysIso(selectedDate, 1);

  // Local reactive fallback + live Task link resolution
  const computed = React.useMemo(() => {
    let overdue = 0;
    let unassigned = 0;
    let waiting = 0;
    let completed = 0;

    const attention: Array<{
      task?: Task;
      id: string;
      title: string;
      client_name: string;
      lawyer_name?: string;
      due_date?: string;
      entity?: string;
      reasons: string[];
      rank: number;
    }> = [];

    for (const t of activeTasks) {
      const st = getTaskV6Status(t);
      if (st === "Concluída") {
        completed += 1;
        continue;
      }
      if (st === "Cancelada") continue;

      const noOwner =
        t.status === "pool" ||
        !t.assigned_to ||
        !t.lawyer_name ||
        t.lawyer_name === "—";
      if (noOwner) unassigned += 1;

      if (isWaitingStatus(st)) waiting += 1;

      const due = t.due_date ? t.due_date.slice(0, 10) : undefined;
      const isOverdue = Boolean(due && due < selectedDate);
      const isToday = Boolean(due && due === selectedDate);
      const isTomorrow = Boolean(due && due === tomorrowIso);

      if (isOverdue) overdue += 1;

      const reasons: string[] = [];
      let rank = 99;
      if (isOverdue) {
        reasons.push("Prazo ultrapassado");
        rank = Math.min(rank, 1);
      }
      if (isToday) {
        reasons.push("Termina hoje");
        rank = Math.min(rank, 2);
      }
      if (isTomorrow) {
        reasons.push("Termina amanhã");
        rank = Math.min(rank, 3);
      }
      if (noOwner) {
        reasons.push("Sem responsável atribuído");
        rank = Math.min(rank, 4);
      }

      if (reasons.length > 0) {
        attention.push({
          task: t,
          id: t.id,
          title: t.title,
          client_name: t.client_name,
          lawyer_name: noOwner ? undefined : t.lawyer_name,
          due_date: due,
          entity: t.entity,
          reasons,
          rank,
        });
      }
    }

    attention.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return (a.due_date || "9999-12-31").localeCompare(
        b.due_date || "9999-12-31"
      );
    });

    const lawyers = usersList.filter((u) => u.role !== "master");
    const lawyerSummary = lawyers.map((u) => {
      const mine = activeTasks.filter(
        (t) =>
          t.assigned_to === u.id ||
          (t.lawyer_name &&
            u.name.toLowerCase().includes(t.lawyer_name.toLowerCase()))
      );
      const workedPrev = mine.filter((t) => {
        const compD = t.completed_at ? t.completed_at.slice(0, 10) : "";
        const updD = t.updated_at ? t.updated_at.slice(0, 10) : "";
        const startD = t.start_date ? t.start_date.slice(0, 10) : "";
        return (
          compD === prevWorkdayIso ||
          updD === prevWorkdayIso ||
          startD === prevWorkdayIso
        );
      });

      const inExecution = workedPrev.filter((t) => {
        const st = getTaskV6Status(t);
        return st === "Em curso" || st === "Pausada";
      }).length;
      const inWait = workedPrev.filter((t) =>
        isWaitingStatus(getTaskV6Status(t))
      ).length;
      const comp = workedPrev.filter(
        (t) =>
          getTaskV6Status(t) === "Concluída" ||
          (t.completed_at || "").slice(0, 10) === prevWorkdayIso
      ).length;
      const sec = workedPrev.reduce(
        (acc, t) => acc + (t.total_duration_seconds || 0),
        0
      );

      return {
        lawyer_id: u.id,
        lawyer_name: u.name,
        in_execution_count: inExecution,
        waiting_count: inWait,
        completed_count: comp,
        logged_seconds: sec,
      };
    });

    return {
      overdue,
      unassigned,
      waiting,
      completed,
      attention,
      lawyerSummary,
    };
  }, [activeTasks, selectedDate, tomorrowIso, prevWorkdayIso, usersList]);

  const kpiOverdue = serverData?.overdue_count ?? computed.overdue;
  const kpiUnassigned = serverData?.unassigned_count ?? computed.unassigned;
  const kpiWaiting = serverData?.waiting_count ?? computed.waiting;
  const kpiCompleted = serverData?.completed_count ?? computed.completed;

  const attentionList = React.useMemo(() => {
    if (Array.isArray(serverData?.attention_tasks)) {
      return serverData.attention_tasks.map((item: any) => ({
        ...item,
        task: activeTasks.find((t) => t.id === item.id),
      }));
    }
    return computed.attention;
  }, [serverData, computed.attention, activeTasks]);

  const lawyerRows = Array.isArray(serverData?.lawyer_previous_day_summary) &&
    serverData.lawyer_previous_day_summary.length > 0
    ? serverData.lawyer_previous_day_summary
    : computed.lawyerSummary;

  return (
    <div className="space-y-5">
      {/* Cabeçalho Editorial V5.2 — Relatório Diário PCN · 09h00 */}
      <div className="bg-[#EFE9DC] border border-[#DFD2BA] rounded-[14px] p-5 border-b-[3px] border-b-[#9E7B3B]">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="text-[11px] uppercase tracking-[0.14em] font-semibold text-[#6e5c4f]">
              PCN ADVOGADAS · CONFIDENCIAL · DIREÇÃO
            </div>
            <h2 className="font-serif-v6 text-[28px] text-[#28202a] leading-tight mt-0.5 mb-1">
              Relatório Diário PCN · 09h00
            </h2>
            <p className="text-xs text-[#5d534a] flex flex-wrap items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-[#8a6829]" />
              <span>
                Segunda a sexta-feira · Europe/Lisbon · Edição de{" "}
                <strong>{formatIsoDatePt(selectedDate)}</strong> (consolidada às
                09h00)
              </span>
              {!is9amReached && selectedDate !== clock.todayIso && (
                <button
                  type="button"
                  onClick={() => setSelectedDate(clock.todayIso)}
                  className="underline font-semibold text-[#59083e] ml-1 cursor-pointer"
                >
                  Pré-visualizar hoje ({formatIsoDatePt(clock.todayIso)})
                </button>
              )}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-xs text-[#5d534a] flex items-center gap-1.5">
              <span>Data:</span>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) =>
                  e.target.value && setSelectedDate(e.target.value)
                }
                className="border border-[#d5c8b2] rounded-[7px] px-2.5 py-1.5 bg-white text-[#28202a] text-xs font-semibold"
              />
            </label>

            <button
              type="button"
              onClick={() => fetchReport(selectedDate)}
              className="v6-btn bg-white!"
              title="Atualizar dados do relatório"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`}
              />
              <span>Atualizar</span>
            </button>
          </div>
        </div>
      </div>

      {/* 1. QUADROS SUPERIORES DA VERSÃO 5.2 */}
      <div className="v6-grid-4">
        <div className="v6-card v6-metric">
          <div>
            <div className="label">Atrasadas</div>
            <div className="num text-[#9d2842]!">{kpiOverdue}</div>
            <div className="foot">Prazo ultrapassado</div>
          </div>
          <div className="v6-circle">!</div>
        </div>

        <div className="v6-card v6-metric">
          <div>
            <div className="label">Sem responsável</div>
            <div className="num">{kpiUnassigned}</div>
            <div className="foot">Por atribuir a advogada</div>
          </div>
          <div className="v6-circle">◎</div>
        </div>

        <div className="v6-card v6-metric">
          <div>
            <div className="label">Em espera</div>
            <div className="num">{kpiWaiting}</div>
            <div className="foot">A aguardar cliente / entidade / terceiros</div>
          </div>
          <div className="v6-circle">⏳</div>
        </div>

        <div className="v6-card v6-metric">
          <div>
            <div className="label">Concluídas</div>
            <div className="num">{kpiCompleted}</div>
            <div className="foot">Trabalho finalizado</div>
          </div>
          <div className="v6-circle">✓</div>
        </div>
      </div>

      {/* 2. TAREFAS QUE EXIGEM ATENÇÃO */}
      <div className="v6-card space-y-3">
        <div className="v6-section-head mb-0!">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#9d2842]" />
            <div>
              <h3>Tarefas que Exigem Atenção</h3>
              <p>
                Tarefas com prazo ultrapassado, que terminam hoje (
                {formatIsoDatePt(selectedDate)}) ou amanhã (
                {formatIsoDatePt(tomorrowIso)}), ou ainda sem responsável atribuído
              </p>
            </div>
          </div>
          <span className="v6-badge urgent">{attentionList.length} item(ns)</span>
        </div>

        {attentionList.length === 0 ? (
          <div className="py-5 text-center text-xs text-[#776f73] bg-[#FAF8F5] rounded-lg border border-[#ede6df]">
            Nenhuma tarefa com prazo crítico ou sem responsável neste momento.
          </div>
        ) : (
          <div className="divide-y divide-[#eee6e2]">
            {attentionList.map((item: any) => (
              <div
                key={item.id}
                onClick={() => item.task && onOpenTaskDetails?.(item.task)}
                className={`py-2.5 px-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs rounded-md transition-colors ${
                  item.task ? "hover:bg-[#FAF6F2] cursor-pointer" : ""
                }`}
              >
                <div>
                  <strong className="text-[#28202a]">{item.client_name}</strong>
                  <span className="text-[#28202a]"> · {item.title}</span>
                  <span className="text-[#776f73]">
                    {" "}
                    ·{" "}
                    {item.lawyer_name
                      ? item.lawyer_name
                      : "Sem responsável"}{" "}
                    · prazo{" "}
                    {item.due_date ? formatIsoDatePt(item.due_date) : "—"}{" "}
                    {item.entity ? `· entidade ${item.entity}` : ""}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                  {(item.reasons || []).map((r: string) => (
                    <span
                      key={r}
                      className={
                        r === "Prazo ultrapassado"
                          ? "v6-badge urgent"
                          : r === "Sem responsável atribuído"
                          ? "v6-badge wait"
                          : "v6-badge gold"
                      }
                    >
                      {r}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. LINHA DE BAIXO: RESUMO POR ADVOGADA (Dia Anterior) + ESTADO ATUAL DO FLUXO DE TAREFAS */}
      <div className="v6-grid-2">
        <div className="v6-card">
          <div className="v6-section-head">
            <div>
              <h3>Resumo por Advogada</h3>
              <p>
                Tendo por base as tarefas trabalhadas no dia útil anterior (
                <strong>{formatIsoDatePt(prevWorkdayIso)}</strong>)
              </p>
            </div>
          </div>

          <div className="v6-table-wrap">
            <table className="v6-table">
              <thead>
                <tr>
                  <th>Advogada</th>
                  <th>Em Execução</th>
                  <th>Em Espera</th>
                  <th>Concluídas</th>
                  <th>Tempo Registado</th>
                </tr>
              </thead>
              <tbody>
                {lawyerRows.map((row: any) => (
                  <tr key={row.lawyer_id}>
                    <td>
                      <strong>{row.lawyer_name}</strong>
                    </td>
                    <td>{row.in_execution_count}</td>
                    <td>{row.waiting_count}</td>
                    <td>{row.completed_count}</td>
                    <td className="font-mono font-bold text-[#59083e]">
                      {formatHoursMinutes(row.logged_seconds)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="v6-card">
          <div className="v6-section-head">
            <div>
              <h3>Estado Atual do Fluxo de Tarefas</h3>
              <p>Distribuição global das tarefas ativas por estado operacional</p>
            </div>
          </div>

          <div className="v6-list">
            {V6_STATUS_LIST.map((st) => {
              const serverMatch = Array.isArray(
                serverData?.workflow_status_distribution
              )
                ? serverData.workflow_status_distribution.find(
                    (x: any) => x.status_label === st
                  )
                : null;
              const count =
                serverMatch !== undefined && serverMatch !== null
                  ? serverMatch.count
                  : activeTasks.filter((t) => getTaskV6Status(t) === st).length;
              return (
                <div
                  key={st}
                  className="v6-item flex justify-between items-center"
                >
                  <strong>{st}</strong>
                  <span className={getV6BadgeClass(st)}>
                    {count} tarefa(s)
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
