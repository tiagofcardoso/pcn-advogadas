"use client";

import React, { useEffect, useState } from "react";
import { AttendanceRecord, Task, UserProfile } from "@/lib/types";
import {
  exportAttendanceCsv,
  formatIsoDatePt,
  getTaskV6Status,
} from "@/lib/v6Helpers";
import { getPerformanceMetricsApi } from "@/lib/api";
import {
  Plus,
  Trash2,
  Download,
  Calendar,
  Edit3,
  X,
  TrendingUp,
  Award,
  FileText,
} from "lucide-react";

interface AttendanceTabProps {
  authToken?: string | null;
  apiConnected?: boolean;
  tasks?: Task[];
  records: AttendanceRecord[];
  usersList: UserProfile[];
  onSaveRecord: (rec: AttendanceRecord, isEdit: boolean) => void;
  onDeleteRecord: (id: string) => void;
}

function formatHoursMin(sec: number): string {
  const clean = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(clean / 3600);
  const m = Math.floor((clean % 3600) / 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

export default function AttendanceTab({
  authToken,
  apiConnected,
  tasks = [],
  records,
  usersList,
  onSaveRecord,
  onDeleteRecord,
}: AttendanceTabProps) {
  const [sectionMode, setSectionMode] = useState<"attendance" | "performance">(
    "attendance"
  );
  const [perfPeriod, setPerfPeriod] = useState<"daily" | "weekly" | "monthly">(
    "monthly"
  );
  const [perfDate, setPerfDate] = useState<string>(
    new Date().toISOString().slice(0, 10)
  );
  const [perfServerData, setPerfServerData] = useState<any | null>(null);
  const [hiddenEvolutionMonths, setHiddenEvolutionMonths] = useState<string[]>(
    []
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = localStorage.getItem("pcn_hidden_perf_months");
      if (raw) setHiddenEvolutionMonths(JSON.parse(raw));
    } catch {}
  }, []);

  const toggleHideMonth = (monthKey: string) => {
    const next = hiddenEvolutionMonths.includes(monthKey)
      ? hiddenEvolutionMonths.filter((m) => m !== monthKey)
      : [...hiddenEvolutionMonths, monthKey];
    setHiddenEvolutionMonths(next);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("pcn_hidden_perf_months", JSON.stringify(next));
      } catch {}
    }
  };

  useEffect(() => {
    if (!authToken || !apiConnected || sectionMode !== "performance") return;
    getPerformanceMetricsApi(authToken, perfPeriod, perfDate)
      .then((res) => {
        if (res) setPerfServerData(res);
      })
      .catch(() => {});
  }, [authToken, apiConnected, sectionMode, perfPeriod, perfDate, tasks.length]);
  const collaborators = React.useMemo(() => {
    const lawyers = usersList.filter(
      (u) => u.role === "lawyer" || u.role === "admin_lawyer"
    );
    const defaultList = [
      { id: "usr_luana", name: "Luana de Sousa" },
      { id: "usr_ines", name: "Inês Ferreira de Oliveira" },
      { id: "usr_sofia", name: "Sofia" },
    ];
    const merged: { id: string; name: string }[] = [...defaultList];
    for (const l of lawyers) {
      if (l.id === "usr_patricia") continue;
      if (!merged.some((m) => m.id === l.id)) {
        merged.push({ id: l.id, name: l.name });
      }
    }
    return merged;
  }, [usersList]);

  const [selectedView, setSelectedView] = useState<string>("resumo_geral");
  const [selectedYear, setSelectedYear] = useState<number>(2026);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingRecord, setEditingRecord] = useState<AttendanceRecord | null>(
    null
  );

  const [formState, setFormState] = useState<{
    collaborator_id: string;
    start_date: string;
    end_date: string;
    absence_type: "Férias" | "Outra falta" | "Atraso";
    reason: string;
    full_days: number;
    partial_hours: number;
  }>({
    collaborator_id: "usr_luana",
    start_date: new Date().toISOString().slice(0, 10),
    end_date: new Date().toISOString().slice(0, 10),
    absence_type: "Férias",
    reason: "",
    full_days: 1,
    partial_hours: 0,
  });

  const openNewModal = (defaultCollabId?: string) => {
    const cId =
      defaultCollabId && defaultCollabId !== "resumo_geral"
        ? defaultCollabId
        : collaborators[0]?.id || "usr_luana";
    setEditingRecord(null);
    setFormState({
      collaborator_id: cId,
      start_date: new Date().toISOString().slice(0, 10),
      end_date: new Date().toISOString().slice(0, 10),
      absence_type: "Férias",
      reason: "",
      full_days: 1,
      partial_hours: 0,
    });
    setIsModalOpen(true);
  };

  const openEditModal = (rec: AttendanceRecord) => {
    setEditingRecord(rec);
    setFormState({
      collaborator_id: rec.collaborator_id,
      start_date: rec.start_date,
      end_date: rec.end_date,
      absence_type: rec.absence_type,
      reason: rec.reason,
      full_days: rec.full_days,
      partial_hours: rec.partial_hours,
    });
    setIsModalOpen(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const collab = collaborators.find((c) => c.id === formState.collaborator_id);
    const payload: AttendanceRecord = {
      id: editingRecord ? editingRecord.id : `att_${Date.now()}`,
      collaborator_id: formState.collaborator_id,
      collaborator_name: collab?.name || "Colaboradora",
      start_date: formState.start_date,
      end_date: formState.end_date || formState.start_date,
      absence_type: formState.absence_type,
      reason: formState.reason.trim() || formState.absence_type,
      full_days: Math.max(0, Number(formState.full_days) || 0),
      partial_hours: Math.max(0, Number(formState.partial_hours) || 0),
    };
    onSaveRecord(payload, !!editingRecord);
    setIsModalOpen(false);
    setEditingRecord(null);
  };

  // Summary calculations across all collaborators
  const generalStats = collaborators.map((c) => {
    const cRecs = records.filter(
      (r) =>
        r.collaborator_id === c.id &&
        (!selectedYear || r.start_date.startsWith(String(selectedYear)))
    );
    const feriasH = cRecs
      .filter((r) => r.absence_type === "Férias")
      .reduce(
        (acc, r) => acc + (Number(r.full_days) || 0) * 8 + (Number(r.partial_hours) || 0),
        0
      );
    const outrasH = cRecs
      .filter((r) => r.absence_type !== "Férias")
      .reduce(
        (acc, r) => acc + (Number(r.full_days) || 0) * 8 + (Number(r.partial_hours) || 0),
        0
      );
    const totalH = feriasH + outrasH;
    const equivDays = totalH / 8;
    return {
      ...c,
      records: cRecs,
      feriasH,
      outrasH,
      totalH,
      equivDays,
    };
  });

  const allTotals = generalStats.map((s) => s.totalH);
  const minTotalH = allTotals.length > 0 ? Math.min(...allTotals) : 0;
  const maxTotalH = allTotals.length > 0 ? Math.max(...allTotals) : 0;

  const activeCollab = collaborators.find((c) => c.id === selectedView);
  const activeCollabStats = generalStats.find((s) => s.id === selectedView);

  // Local performance aggregation fallback when offline/instant preview
  const computedPerf = React.useMemo(() => {
    const anchor = new Date(`${perfDate}T12:00:00Z`);
    let startIso = perfDate;
    let endIso = perfDate;

    if (perfPeriod === "weekly") {
      const day = anchor.getUTCDay();
      const diffToMon = day === 0 ? -6 : 1 - day;
      const mon = new Date(anchor);
      mon.setUTCDate(anchor.getUTCDate() + diffToMon);
      const sun = new Date(mon);
      sun.setUTCDate(mon.getUTCDate() + 6);
      startIso = mon.toISOString().slice(0, 10);
      endIso = sun.toISOString().slice(0, 10);
    } else if (perfPeriod === "monthly") {
      const y = anchor.getUTCFullYear();
      const m = anchor.getUTCMonth();
      const first = new Date(Date.UTC(y, m, 1));
      const last = new Date(Date.UTC(y, m + 1, 0));
      startIso = first.toISOString().slice(0, 10);
      endIso = last.toISOString().slice(0, 10);
    }

    const perfLawyers = usersList.filter((u) => u.role !== "master");
    const nonArchived = tasks.filter((t) => t.status !== "archived");

    const buildWindowRows = (sIso: string, eIso: string) =>
      perfLawyers
        .map((lw) => {
          const mine = nonArchived.filter(
            (t) =>
              t.assigned_to === lw.id ||
              (t.lawyer_name &&
                lw.name.toLowerCase().includes(t.lawyer_name.toLowerCase()))
          );
          let started = 0;
          let completed = 0;
          let sec = 0;

          for (const t of mine) {
            const stDate = (t.start_date || t.created_date || "").slice(0, 10);
            const compDate = (t.completed_at || t.updated_at || "").slice(0, 10);
            const isComp =
              t.status === "completed" || getTaskV6Status(t) === "Concluída";

            if (stDate && stDate >= sIso && stDate <= eIso) {
              started += 1;
            } else if (
              !stDate &&
              (t.status === "in_progress" || t.status === "paused" || isComp)
            ) {
              started += 1;
            }

            if (isComp && (!compDate || (compDate >= sIso && compDate <= eIso))) {
              completed += 1;
            }

            const refD = compDate || stDate || perfDate;
            if (refD >= sIso && refD <= eIso) {
              sec += t.total_duration_seconds || 0;
            }
          }
          return {
            lawyer_id: lw.id,
            lawyer_name: lw.name,
            role: lw.role,
            tasks_started: started,
            tasks_completed: completed,
            logged_seconds: sec,
            logged_hours: Math.round((sec / 3600) * 100) / 100,
          };
        })
        .sort(
          (a, b) =>
            b.tasks_completed - a.tasks_completed ||
            b.logged_seconds - a.logged_seconds
        );

    const rows = buildWindowRows(startIso, endIso);

    // Previous calendar month digest
    const now = new Date();
    const prevFirst = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const prevLast = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
    const prevRows = buildWindowRows(
      prevFirst.toISOString().slice(0, 10),
      prevLast.toISOString().slice(0, 10)
    );
    const prevMonthLabel = new Intl.DateTimeFormat("pt-PT", {
      month: "long",
      year: "numeric",
    }).format(prevFirst);

    return {
      start_date: startIso,
      end_date: endIso,
      rows,
      monthly_auto_digest: {
        month_key: prevFirst.toISOString().slice(0, 7),
        month_label: prevMonthLabel,
        first_business_day_of_current_month: `${now
          .toISOString()
          .slice(0, 7)}-01`,
        is_first_business_day_today: false,
        top_lawyer_by_tasks: prevRows[0]?.lawyer_name || null,
        top_lawyer_by_hours:
          [...prevRows].sort((a, b) => b.logged_seconds - a.logged_seconds)[0]
            ?.lawyer_name || null,
        rows: prevRows,
      },
      monthly_evolution: [],
    };
  }, [perfDate, perfPeriod, usersList, tasks]);

  const activePerf = perfServerData || computedPerf;
  const perfRows = activePerf?.rows || [];
  const digest = activePerf?.monthly_auto_digest;
  const evolutionList: any[] = Array.isArray(activePerf?.monthly_evolution)
    ? activePerf.monthly_evolution
    : [];

  const handleExportPerformanceCsv = () => {
    if (typeof window === "undefined") return;
    const periodLabel =
      perfPeriod === "daily"
        ? "Diario"
        : perfPeriod === "weekly"
        ? "Semanal"
        : "Mensal";
    const lines = [
      [
        "Período",
        "Início",
        "Fim",
        "Advogada",
        "Tarefas Iniciadas",
        "Tarefas Concluídas",
        "Horas Registadas",
      ].join(";"),
      ...perfRows.map((r: any) =>
        [
          periodLabel,
          activePerf.start_date,
          activePerf.end_date,
          `"${r.lawyer_name}"`,
          r.tasks_started,
          r.tasks_completed,
          formatHoursMin(r.logged_seconds),
        ].join(";")
      ),
    ];
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `PCN_Relatorio_Desempenho_${periodLabel}_${activePerf.start_date}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrintPerformanceReport = () => {
    if (typeof window === "undefined") return;
    const periodTitle =
      perfPeriod === "daily"
        ? "Relatório Diário de Desempenho"
        : perfPeriod === "weekly"
        ? "Relatório Semanal de Desempenho"
        : "Relatório Mensal de Desempenho";
    const html = `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="utf-8" />
  <title>PCN Advogadas — ${periodTitle}</title>
  <style>
    body { font-family: 'Aptos Light', Calibri, sans-serif; color: #28202a; padding: 36px; }
    h1 { color: #59083E; font-size: 22px; margin-bottom: 4px; }
    .sub { color: #6e6569; font-size: 12px; margin-bottom: 24px; border-bottom: 2px solid #C5A467; padding-bottom: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 24px; }
    th { background: #59083E; color: #fff; text-align: left; padding: 9px 10px; }
    td { padding: 8px 10px; border-bottom: 1px solid #e5ddd7; }
  </style>
</head>
<body>
  <h1>PCN ADVOGADAS — ${periodTitle.toUpperCase()}</h1>
  <div class="sub">Período: ${formatIsoDatePt(
    String(activePerf.start_date)
  )} a ${formatIsoDatePt(String(activePerf.end_date))}</div>
  <table>
    <thead>
      <tr>
        <th>Advogada</th>
        <th>Tarefas Iniciadas</th>
        <th>Tarefas Concluídas</th>
        <th>Tempo Registado</th>
      </tr>
    </thead>
    <tbody>
      ${perfRows
        .map(
          (r: any) => `<tr>
        <td><strong>${r.lawyer_name}</strong></td>
        <td>${r.tasks_started}</td>
        <td>${r.tasks_completed}</td>
        <td><strong>${formatHoursMin(r.logged_seconds)}</strong></td>
      </tr>`
        )
        .join("")}
    </tbody>
  </table>
  <script>window.onload = () => window.print();</script>
</body>
</html>`;
    const win = window.open("", "_blank");
    if (win) {
      win.document.write(html);
      win.document.close();
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-serif-v6 text-[31px] text-[#28202a] leading-tight">
            Assiduidade & Desempenho
          </h1>
          <p className="text-[#6e6569] text-sm mt-0.5">
            Mapa de assiduidade (8h/dia) e avaliação periódica de desempenho e horas por Advogada
          </p>
        </div>

        {sectionMode === "attendance" ? (
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="text-xs border border-[#dfd6d6] rounded-[7px] px-3 py-2 bg-white text-[#28202a]"
            >
              <option value={2026}>Ano 2026</option>
              <option value={2025}>Ano 2025</option>
            </select>

            <button
              type="button"
              onClick={() => exportAttendanceCsv(records, collaborators)}
              className="v6-btn gold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Mapa (.CSV / Excel)</span>
            </button>

            <button
              type="button"
              onClick={() => openNewModal(selectedView)}
              className="v6-btn primary"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+ Registar Ausência / Férias</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleExportPerformanceCsv}
              className="v6-btn gold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Relatório (Excel / CSV)</span>
            </button>

            <button
              type="button"
              onClick={handlePrintPerformanceReport}
              className="v6-btn primary"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Exportar Relatório PDF A4</span>
            </button>
          </div>
        )}
      </div>

      {/* Sub-separador Principal: Assiduidade vs Avaliação de Desempenho */}
      <div className="flex items-center gap-2 flex-wrap bg-[#F7F3EE] p-1.5 rounded-xl border border-[#e6dcd5] w-fit">
        <button
          type="button"
          onClick={() => setSectionMode("attendance")}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            sectionMode === "attendance"
              ? "bg-[#59083e] text-white shadow-xs"
              : "text-[#50454b] hover:bg-white/70"
          }`}
        >
          📋 Mapa de Assiduidade
        </button>
        <button
          type="button"
          onClick={() => setSectionMode("performance")}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            sectionMode === "performance"
              ? "bg-[#59083e] text-white shadow-xs"
              : "text-[#50454b] hover:bg-white/70"
          }`}
        >
          📈 Avaliação de Desempenho & Súmula Mensal
        </button>
      </div>

      {sectionMode === "attendance" && (
        <>
          {/* Sheet Selector Pills (Matching the 4 tabs of the Excel workbook) */}
          <div className="flex items-center gap-2 flex-wrap border-b border-[#e9e0dd] pb-3">
        <button
          type="button"
          onClick={() => setSelectedView("resumo_geral")}
          className={`px-4 py-2 rounded-full text-xs font-semibold transition-all cursor-pointer ${
            selectedView === "resumo_geral"
              ? "bg-[#59083e] text-white shadow-xs"
              : "bg-white text-[#50454b] border border-[#e1d5d9] hover:border-[#c5a467]"
          }`}
        >
          📊 Resumo Geral de Assiduidade
        </button>

        {collaborators.map((c, idx) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setSelectedView(c.id)}
            className={`px-4 py-2 rounded-full text-xs font-semibold transition-all cursor-pointer ${
              selectedView === c.id
                ? "bg-[#59083e] text-white shadow-xs"
                : "bg-white text-[#50454b] border border-[#e1d5d9] hover:border-[#c5a467]"
            }`}
          >
            👤 Colaboradora {idx + 1}: {c.name}
          </button>
        ))}
      </div>

      {/* VIEW 1: RESUMO GERAL DE ASSIDUIDADE (Sheet 4 of Excel) */}
      {selectedView === "resumo_geral" && (
        <div className="space-y-5">
          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {generalStats.map((s) => {
              const isMostAssiduous = s.totalH === minTotalH;
              const isLeastAssiduous = s.totalH === maxTotalH && maxTotalH > minTotalH;
              return (
                <div
                  key={s.id}
                  onClick={() => setSelectedView(s.id)}
                  className="v6-card cursor-pointer hover:border-[#c5a467] transition-all"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs text-[#776f73] uppercase tracking-wider">
                        Colaboradora
                      </p>
                      <h3 className="font-serif-v6 text-lg text-[#28202a] mt-0.5">
                        {s.name}
                      </h3>
                    </div>
                    <span
                      className="text-[11px] font-bold px-2.5 py-1 rounded-full"
                      style={{
                        backgroundColor: isMostAssiduous
                          ? "#D9EAD3"
                          : isLeastAssiduous
                          ? "#F4CCCC"
                          : "#FFF2CC",
                        color: isMostAssiduous
                          ? "#274E13"
                          : isLeastAssiduous
                          ? "#781F19"
                          : "#7F6000",
                      }}
                    >
                      {isMostAssiduous
                        ? "Mais assídua"
                        : isLeastAssiduous
                        ? "Menos assídua"
                        : "Intermédia"}
                    </span>
                  </div>

                  <div className="mt-4 pt-3 border-t border-[#f0eae6] grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <span className="text-[#776f73] block text-[11px]">Férias</span>
                      <strong className="text-[#28202a] text-sm">{s.feriasH} h</strong>
                    </div>
                    <div>
                      <span className="text-[#776f73] block text-[11px]">Outras faltas</span>
                      <strong className="text-[#28202a] text-sm">{s.outrasH} h</strong>
                    </div>
                    <div>
                      <span className="text-[#776f73] block text-[11px]">Equiv. (8h)</span>
                      <strong className="text-[#59083e] text-sm">
                        {s.equivDays.toFixed(2).replace(".", ",")} d
                      </strong>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Comparative Table matching Sheet "Resumo Geral" */}
          <div className="v6-card p-0 overflow-hidden">
            <div className="bg-[#59083E] text-white px-5 py-3.5 flex items-center justify-between">
              <div>
                <h2 className="font-serif-v6 text-base font-bold tracking-wide text-white m-0">
                  PCN ADVOGADAS — RESUMO GERAL DE ASSIDUIDADE ({selectedYear})
                </h2>
                <p className="text-[11px] text-[#e6d4e0] mt-0.5">
                  Comparação automática de horas de férias, outras faltas e indicador de assiduidade
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="bg-[#EAD1DC] text-[#28202a] font-bold border-b border-[#d8c3cd]">
                    <th className="py-3 px-4">Colaboradora</th>
                    <th className="py-3 px-4 text-center">Férias (h)</th>
                    <th className="py-3 px-4 text-center">Outras faltas (h)</th>
                    <th className="py-3 px-4 text-center">Total ausências (h)</th>
                    <th className="py-3 px-4 text-center">Equiv. dias (8h)</th>
                    <th className="py-3 px-4 text-center">Assiduidade</th>
                    <th className="py-3 px-4 text-right">Ficha Individual</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0eae6]">
                  {generalStats.map((s) => {
                    const isMostAssiduous = s.totalH === minTotalH;
                    const isLeastAssiduous =
                      s.totalH === maxTotalH && maxTotalH > minTotalH;
                    const label = isMostAssiduous
                      ? "Mais assídua"
                      : isLeastAssiduous
                      ? "Menos assídua"
                      : "Intermédia";

                    return (
                      <tr key={s.id} className="hover:bg-[#fdfbf9]">
                        <td className="py-3 px-4 font-bold text-[#28202a]">
                          {s.name}
                        </td>
                        <td className="py-3 px-4 text-center">
                          {s.feriasH.toFixed(1).replace(".", ",")}
                        </td>
                        <td className="py-3 px-4 text-center">
                          {s.outrasH.toFixed(1).replace(".", ",")}
                        </td>
                        <td className="py-3 px-4 text-center font-bold text-[#59083e]">
                          {s.totalH.toFixed(1).replace(".", ",")}
                        </td>
                        <td className="py-3 px-4 text-center font-semibold">
                          {s.equivDays.toFixed(2).replace(".", ",")}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className="inline-block px-3 py-1 rounded-full text-xs font-bold"
                            style={{
                              backgroundColor: isMostAssiduous
                                ? "#D9EAD3"
                                : isLeastAssiduous
                                ? "#F4CCCC"
                                : "#FFF2CC",
                              color: isMostAssiduous
                                ? "#274E13"
                                : isLeastAssiduous
                                ? "#781F19"
                                : "#7F6000",
                            }}
                          >
                            {label}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedView(s.id)}
                            className="v6-btn text-xs py-1 px-2.5"
                          >
                            Ver Mapa Individual →
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: INDIVIDUAL COLLABORATOR SHEET (Matching Colaboradora 1, 2, 3 sheets) */}
      {selectedView !== "resumo_geral" && activeCollab && activeCollabStats && (
        <div className="space-y-5">
          {/* Individual Header Banner matching Excel rows 1-4 */}
          <div className="v6-card p-0 overflow-hidden">
            <div className="bg-[#59083E] text-white px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="font-serif-v6 text-base font-bold tracking-wide text-white m-0">
                PCN ADVOGADAS — REGISTO DE ASSIDUIDADE
              </h2>
              <span className="text-xs text-[#e9c885] font-semibold">
                Horário diário de referência: 8 horas
              </span>
            </div>

            <div className="p-4 bg-[#faf8f6] border-b border-[#e9e0dd] grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <span className="font-bold text-[#6d5d66]">Colaboradora: </span>
                <strong className="text-[#28202a] text-sm">
                  {activeCollab.name}
                </strong>
              </div>
              <div>
                <span className="font-bold text-[#6d5d66]">Função: </span>
                <strong className="text-[#28202a]">Advogada</strong>
              </div>
              <div>
                <span className="font-bold text-[#6d5d66]">Ano: </span>
                <strong className="text-[#28202a]">{selectedYear}</strong>
              </div>
            </div>

            {/* Absence Records Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="bg-[#EAD1DC] text-[#28202a] font-bold border-b border-[#d8c3cd]">
                    <th className="py-3 px-3.5">Data início</th>
                    <th className="py-3 px-3.5">Data fim</th>
                    <th className="py-3 px-3.5">Tipo de ausência</th>
                    <th className="py-3 px-3.5">Descrição / Motivo</th>
                    <th className="py-3 px-3.5 text-center">Dias completos</th>
                    <th className="py-3 px-3.5 text-center">Horas parciais</th>
                    <th className="py-3 px-3.5 text-center">Total horas</th>
                    <th className="py-3 px-3.5 text-center">Equiv. dias (8h)</th>
                    <th className="py-3 px-3.5 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0eae6]">
                  {activeCollabStats.records.map((rec) => {
                    const totalH =
                      (Number(rec.full_days) || 0) * 8 +
                      (Number(rec.partial_hours) || 0);
                    const equivD = totalH / 8;
                    return (
                      <tr key={rec.id} className="hover:bg-[#fdfbf9]">
                        <td className="py-2.5 px-3.5 whitespace-nowrap">
                          {formatIsoDatePt(rec.start_date)}
                        </td>
                        <td className="py-2.5 px-3.5 whitespace-nowrap">
                          {formatIsoDatePt(rec.end_date)}
                        </td>
                        <td className="py-2.5 px-3.5">
                          <span
                            className={`v6-badge ${
                              rec.absence_type === "Férias"
                                ? "start"
                                : rec.absence_type === "Atraso"
                                ? "wait"
                                : ""
                            }`}
                          >
                            {rec.absence_type}
                          </span>
                        </td>
                        <td className="py-2.5 px-3.5 text-[#28202a]">
                          {rec.reason}
                        </td>
                        <td className="py-2.5 px-3.5 text-center">
                          {rec.full_days}
                        </td>
                        <td className="py-2.5 px-3.5 text-center">
                          {rec.partial_hours}
                        </td>
                        <td className="py-2.5 px-3.5 text-center font-bold text-[#59083e]">
                          {totalH.toFixed(1).replace(".", ",")}
                        </td>
                        <td className="py-2.5 px-3.5 text-center font-semibold">
                          {equivD.toFixed(2).replace(".", ",")}
                        </td>
                        <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditModal(rec)}
                              className="v6-btn py-1 px-2 text-xs"
                              title="Editar registo"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Editar</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteRecord(rec.id)}
                              className="v6-btn danger py-1 px-2 text-xs"
                              title="Eliminar registo"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {activeCollabStats.records.length === 0 && (
                    <tr>
                      <td
                        colSpan={9}
                        className="py-8 text-center text-xs text-[#776f73] italic"
                      >
                        Nenhuma ausência ou período de férias registado para esta
                        colaboradora.
                      </td>
                    </tr>
                  )}

                  {/* Row 24 TOTAL row matching Excel */}
                  <tr className="bg-[#F3EFE6] font-bold text-[#28202a] border-t-2 border-[#c5a467]">
                    <td colSpan={4} className="py-3 px-3.5">
                      TOTAL
                    </td>
                    <td className="py-3 px-3.5 text-center">
                      {activeCollabStats.records.reduce(
                        (a, r) => a + (Number(r.full_days) || 0),
                        0
                      )}
                    </td>
                    <td className="py-3 px-3.5 text-center">
                      {activeCollabStats.records.reduce(
                        (a, r) => a + (Number(r.partial_hours) || 0),
                        0
                      )}
                    </td>
                    <td className="py-3 px-3.5 text-center text-[#59083e]">
                      {activeCollabStats.totalH.toFixed(1).replace(".", ",")}
                    </td>
                    <td className="py-3 px-3.5 text-center text-[#59083e]">
                      {activeCollabStats.equivDays.toFixed(2).replace(".", ",")}
                    </td>
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Individual RESUMO DE ASSIDUIDADE block (Rows 26-30 of Excel) */}
          <div className="v6-card max-w-xl p-0 overflow-hidden">
            <div className="bg-[#59083E] text-white px-4 py-2.5">
              <h3 className="font-serif-v6 text-sm font-bold text-white m-0">
                RESUMO DE ASSIDUIDADE — {activeCollab.name.toUpperCase()}
              </h3>
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#EAD1DC] text-[#28202a] font-bold">
                  <th className="py-2.5 px-4">Natureza</th>
                  <th className="py-2.5 px-4 text-center">Total horas</th>
                  <th className="py-2.5 px-4 text-center">Equiv. dias (8h)</th>
                  <th className="py-2.5 px-4 text-right">% do total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f0eae6]">
                <tr>
                  <td className="py-2.5 px-4 font-medium">Férias</td>
                  <td className="py-2.5 px-4 text-center">
                    {activeCollabStats.feriasH.toFixed(1).replace(".", ",")}
                  </td>
                  <td className="py-2.5 px-4 text-center">
                    {(activeCollabStats.feriasH / 8).toFixed(2).replace(".", ",")}
                  </td>
                  <td className="py-2.5 px-4 text-right font-semibold">
                    {activeCollabStats.totalH > 0
                      ? `${Math.round(
                          (activeCollabStats.feriasH / activeCollabStats.totalH) *
                            100
                        )}%`
                      : "0%"}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-4 font-medium">Outras faltas</td>
                  <td className="py-2.5 px-4 text-center">
                    {activeCollabStats.outrasH.toFixed(1).replace(".", ",")}
                  </td>
                  <td className="py-2.5 px-4 text-center">
                    {(activeCollabStats.outrasH / 8).toFixed(2).replace(".", ",")}
                  </td>
                  <td className="py-2.5 px-4 text-right font-semibold">
                    {activeCollabStats.totalH > 0
                      ? `${Math.round(
                          (activeCollabStats.outrasH / activeCollabStats.totalH) *
                            100
                        )}%`
                      : "0%"}
                  </td>
                </tr>
                <tr className="bg-[#F3EFE6] font-bold text-[#59083e]">
                  <td className="py-2.5 px-4">TOTAL</td>
                  <td className="py-2.5 px-4 text-center">
                    {activeCollabStats.totalH.toFixed(1).replace(".", ",")}
                  </td>
                  <td className="py-2.5 px-4 text-center">
                    {activeCollabStats.equivDays.toFixed(2).replace(".", ",")}
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    {activeCollabStats.totalH > 0 ? "100%" : "0%"}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
        </>
      )}

      {/* VIEW 2: AVALIAÇÃO DE DESEMPENHO & SÚMULA MENSAL POR ADVOGADA */}
      {sectionMode === "performance" && (
        <div className="space-y-5">
          {/* Controlos Diário / Semanal / Mensal */}
          <div className="v6-card flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              {(
                [
                  { id: "daily", label: "Diário" },
                  { id: "weekly", label: "Semanal" },
                  { id: "monthly", label: "Mensal" },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPerfPeriod(p.id)}
                  className={`v6-btn ${perfPeriod === p.id ? "primary" : ""}`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3 flex-wrap text-xs text-[#6d5d66]">
              <span>
                Intervalo:{" "}
                <strong className="text-[#59083e]">
                  {formatIsoDatePt(String(activePerf.start_date))} a{" "}
                  {formatIsoDatePt(String(activePerf.end_date))}
                </strong>
              </span>
              <label className="flex items-center gap-1.5">
                <span>Data de referência:</span>
                <input
                  type="date"
                  value={perfDate}
                  onChange={(e) => e.target.value && setPerfDate(e.target.value)}
                  className="border border-[#dfd6d6] rounded-[7px] px-2.5 py-1.5 bg-white text-[#28202a] font-semibold"
                />
              </label>
            </div>
          </div>

          {/* Súmula Mensal Automática (1.º Dia Útil do Mês) */}
          {digest && (
            <div className="bg-[#FAF6EE] border border-[#DEC99A] rounded-[14px] p-5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Award className="w-5 h-5 text-[#966c2d]" />
                  <div>
                    <h3 className="font-serif-v6 text-lg text-[#28202a] m-0">
                      Súmula Mensal Automática · {digest.month_label}
                    </h3>
                    <p className="text-xs text-[#6e5c4f] mt-0.5">
                      Consolidada automaticamente no 1.º dia útil do mês (
                      {formatIsoDatePt(
                        String(digest.first_business_day_of_current_month)
                      )}
                      ) — cálculo direto na base de dados sem sobrecarregar o sistema
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap text-xs">
                  {digest.top_lawyer_by_tasks && (
                    <span className="v6-badge done">
                      🏆 Mais tarefas: {digest.top_lawyer_by_tasks}
                    </span>
                  )}
                  {digest.top_lawyer_by_hours && (
                    <span className="v6-badge gold">
                      ⏱ Mais horas: {digest.top_lawyer_by_hours}
                    </span>
                  )}
                </div>
              </div>

              <div className="v6-table-wrap bg-white rounded-lg border border-[#e7dcc4]">
                <table className="v6-table">
                  <thead>
                    <tr>
                      <th>Advogada</th>
                      <th>Tarefas Iniciadas</th>
                      <th>Tarefas Concluídas</th>
                      <th>Horas Registadas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(digest.rows || []).map((r: any) => (
                      <tr key={r.lawyer_id}>
                        <td>
                          <strong>{r.lawyer_name}</strong>
                        </td>
                        <td>{r.tasks_started}</td>
                        <td className="font-bold text-[#274E13]">
                          {r.tasks_completed}
                        </td>
                        <td className="font-mono font-bold text-[#59083e]">
                          {formatHoursMin(r.logged_seconds)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Consulta Ativa por Advogada (Diário / Semanal / Mensal) */}
          <div className="v6-card space-y-3">
            <div className="v6-section-head mb-0!">
              <div>
                <h3>
                  Desempenho por Advogada (
                  {perfPeriod === "daily"
                    ? "Vista Diária"
                    : perfPeriod === "weekly"
                    ? "Vista Semanal"
                    : "Vista Mensal"}
                  )
                </h3>
                <p>
                  Número de tarefas iniciadas, tarefas concluídas e tempo registado no intervalo selecionado
                </p>
              </div>
            </div>

            <div className="v6-table-wrap">
              <table className="v6-table">
                <thead>
                  <tr>
                    <th>Posição</th>
                    <th>Advogada</th>
                    <th>Tarefas Iniciadas</th>
                    <th>Tarefas Concluídas</th>
                    <th>Horas Registadas</th>
                  </tr>
                </thead>
                <tbody>
                  {perfRows.map((r: any, idx: number) => (
                    <tr key={r.lawyer_id}>
                      <td>
                        <span
                          className={
                            idx === 0 && (r.tasks_completed > 0 || r.logged_seconds > 0)
                              ? "v6-badge gold"
                              : "v6-badge wait"
                          }
                        >
                          {idx + 1}.º
                        </span>
                      </td>
                      <td>
                        <strong>{r.lawyer_name}</strong>
                      </td>
                      <td>{r.tasks_started}</td>
                      <td className="font-bold text-[#28202a]">
                        {r.tasks_completed}
                      </td>
                      <td className="font-mono font-bold text-[#59083e]">
                        {formatHoursMin(r.logged_seconds)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Evolução Mensal Comparativa (Leve — SQL puro, com opção de ocultar meses descarregados) */}
          {evolutionList.length > 0 && (
            <div className="v6-card space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-[#59083e]" />
                  <div>
                    <h3 className="font-serif-v6 text-lg text-[#28202a] m-0">
                      Evolução Mensal Comparativa (Últimos 6 Meses)
                    </h3>
                    <p className="text-xs text-[#6e6569]">
                      Comparativo automático leve (sem ficheiros pesados). Pode ocultar meses já exportados da vista.
                    </p>
                  </div>
                </div>
                {hiddenEvolutionMonths.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setHiddenEvolutionMonths([]);
                      if (typeof window !== "undefined") {
                        localStorage.removeItem("pcn_hidden_perf_months");
                      }
                    }}
                    className="v6-btn sm"
                  >
                    Repor meses ocultados ({hiddenEvolutionMonths.length})
                  </button>
                )}
              </div>

              <div className="v6-table-wrap">
                <table className="v6-table">
                  <thead>
                    <tr>
                      <th>Mês</th>
                      {perfRows.map((lw: any) => (
                        <th key={lw.lawyer_id}>{lw.lawyer_name} (Concl. · Horas)</th>
                      ))}
                      <th className="text-right">Vista</th>
                    </tr>
                  </thead>
                  <tbody>
                    {evolutionList
                      .filter(
                        (pt: any) => !hiddenEvolutionMonths.includes(pt.month_key)
                      )
                      .map((pt: any) => (
                        <tr key={pt.month_key}>
                          <td>
                            <strong>{pt.month_label}</strong>
                          </td>
                          {perfRows.map((lw: any) => {
                            const match = (pt.by_lawyer || []).find(
                              (x: any) => x.lawyer_id === lw.lawyer_id
                            );
                            return (
                              <td key={lw.lawyer_id} className="text-xs">
                                <strong>{match?.tasks_completed ?? 0}</strong> concl. ·{" "}
                                <span className="font-mono text-[#59083e]">
                                  {formatHoursMin(match?.logged_seconds ?? 0)}
                                </span>
                              </td>
                            );
                          })}
                          <td className="text-right">
                            <button
                              type="button"
                              onClick={() => toggleHideMonth(pt.month_key)}
                              className="v6-btn sm"
                              title="Ocultar este mês após exportar relatório"
                            >
                              Arquivar da vista
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modal: Create / Edit Attendance Record */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#160617]/55 backdrop-blur-xs p-4">
          <div className="bg-white border border-[#e5d7d9] rounded-[14px] shadow-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#f0eae6] pb-3">
              <h2 className="font-serif-v6 text-xl text-[#28202a] m-0">
                {editingRecord
                  ? "Editar Registo de Assiduidade"
                  : "Novo Registo de Assiduidade"}
              </h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="text-[#776f73] hover:text-[#28202a]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Colaboradora *</span>
                  <select
                    value={formState.collaborator_id}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        collaborator_id: e.target.value,
                      })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  >
                    {collaborators.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Tipo de ausência *</span>
                  <select
                    value={formState.absence_type}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        absence_type: e.target.value as any,
                      })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  >
                    <option value="Férias">Férias</option>
                    <option value="Outra falta">Outra falta</option>
                    <option value="Atraso">Atraso</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Data início *</span>
                  <input
                    type="date"
                    required
                    value={formState.start_date}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        start_date: e.target.value,
                        end_date:
                          formState.end_date < e.target.value
                            ? e.target.value
                            : formState.end_date,
                      })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Data fim *</span>
                  <input
                    type="date"
                    required
                    value={formState.end_date}
                    onChange={(e) =>
                      setFormState({ ...formState, end_date: e.target.value })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Dias completos (× 8h)</span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={formState.full_days}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        full_days: Math.max(0, parseInt(e.target.value, 10) || 0),
                      })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Horas parciais</span>
                  <input
                    type="number"
                    min="0"
                    max="7.5"
                    step="0.5"
                    value={formState.partial_hours}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        partial_hours: Math.max(
                          0,
                          parseFloat(e.target.value) || 0
                        ),
                      })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1 text-[#6d5d66]">
                <span>Descrição / Motivo</span>
                <input
                  type="text"
                  placeholder="Ex.: Período de férias de verão, Consulta médica, Assunto pessoal..."
                  value={formState.reason}
                  onChange={(e) =>
                    setFormState({ ...formState, reason: e.target.value })
                  }
                  className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                />
              </label>

              <div className="p-3 rounded-lg bg-[#f9f5f1] border border-[#e9e0dd] flex items-center justify-between text-xs">
                <span className="text-[#6d5d66]">
                  Cálculo automático (Base 8h/dia):
                </span>
                <strong className="text-[#59083e]">
                  {(
                    (Number(formState.full_days) || 0) * 8 +
                    (Number(formState.partial_hours) || 0)
                  ).toFixed(1)}{" "}
                  horas (
                  {(
                    ((Number(formState.full_days) || 0) * 8 +
                      (Number(formState.partial_hours) || 0)) /
                    8
                  ).toFixed(2)}{" "}
                  dias)
                </strong>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#f0eae6]">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="v6-btn"
                >
                  Cancelar
                </button>
                <button type="submit" className="v6-btn primary">
                  Guardar Registo
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

