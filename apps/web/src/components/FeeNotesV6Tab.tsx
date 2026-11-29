"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  Client,
  FeeNoteArchiveRecord,
  FeeNoteClientMeta,
  FeeNoteCustomLine,
  ServiceCategory,
  Task,
} from "@/lib/types";
import {
  formatCurrencyPt,
  formatIsoDatePt,
  getTaskV6Status,
  openEditorialFeeNotePdf,
} from "@/lib/v6Helpers";
import {
  createFeeNoteDraftApi,
  deleteFeeNoteApi,
  downloadFeeNoteExcelApi,
  getFeeNotesApi,
  issueFeeNoteApi,
  updateFeeNoteApi,
} from "@/lib/api";
import {
  Download,
  FileSpreadsheet,
  Plus,
  Sparkles,
  Trash2,
  Edit3,
  CheckCircle2,
  FolderArchive,
  Save,
  RotateCcw,
  X,
} from "lucide-react";

interface FeeNotesV6TabProps {
  authToken?: string | null;
  apiConnected?: boolean;
  clients: Client[];
  tasks: Task[];
  onTasksBilledChange?: (
    billedTaskIds: string[],
    noteId: string | null,
    isBilled: boolean
  ) => void;
  serviceCategories: ServiceCategory[];
  selectedFeeClient: string;
  setSelectedFeeClient: (clientId: string) => void;
  feeTaskPrices: Record<string, number>;
  setFeeTaskPrices: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  feeNotesByClient: Record<string, any>;
  calculateTaskFeeByCategory: (task: Task, rounding?: 0 | 6 | 15) => number;
  billingRoundingMinutes: 0 | 6 | 15;
  updateBillingRounding: (mins: 0 | 6 | 15) => void;
  saveFeeNoteToDb: (
    clientId?: string,
    overridePrices?: Record<string, number>,
    overrideWithholding?: boolean,
    silent?: boolean
  ) => Promise<any>;
  handleExportExcel: (internal: boolean) => Promise<void>;
  isExportingExcel: boolean;
  onSwitchTab: (tab: any) => void;
  onAudit?: (action: string, area: string, detail: string) => void;
  onFeedback?: (msg: string) => void;
}

const ARCHIVE_STORAGE_KEY = "pcn_v6_feenote_archive";

function mapApiNoteToArchiveRecord(
  n: any,
  clients: Client[]
): FeeNoteArchiveRecord {
  const matchedClient = clients.find((c) => c.id === n.client_id);
  const rawMeta = n.meta && typeof n.meta === "object" ? n.meta : {};
  const lines: FeeNoteCustomLine[] = Array.isArray(n.items)
    ? n.items.map((it: any, idx: number) => ({
        id: it.id || `ln_${n.id}_${idx}`,
        task_id: it.task_id || undefined,
        date: it.date ? String(it.date).slice(0, 10) : new Date().toISOString().slice(0, 10),
        description: it.description || "",
        hours:
          it.hours_label ||
          (it.duration_seconds > 0
            ? `${(Number(it.duration_seconds) / 3600).toFixed(2)} h`
            : ""),
        documented_expenses: Number(it.documented_expenses) || 0,
        undocumented_expenses: Number(it.undocumented_expenses) || 0,
        fees: Number(it.amount) || 0,
      }))
    : [];

  return {
    id: n.id,
    client_id: n.client_id,
    client_name: n.client?.name || matchedClient?.name || "Cliente",
    reference_code: n.reference_code || "NH-2026-0001",
    status: (n.status as "draft" | "issued" | "paid") || "draft",
    subtotal: Number(n.subtotal) || 0,
    vat_rate: Number(n.vat_rate ?? 0.23),
    vat_amount: Number(n.vat_amount) || 0,
    withholding_rate: Number(n.withholding_rate ?? 0),
    withholding_amount: Number(n.withholding_amount) || 0,
    total: Number(n.total) || 0,
    issued_at: n.issued_at || null,
    paid_at: n.paid_at || null,
    created_at: n.created_at || new Date().toISOString(),
    updated_at: n.updated_at || new Date().toISOString(),
    notes: n.notes || null,
    meta: {
      subject: rawMeta.subject,
      period: rawMeta.period,
      provisions_received:
        rawMeta.provisions_received !== undefined
          ? Number(rawMeta.provisions_received)
          : undefined,
      credits_payments:
        rawMeta.credits_payments !== undefined
          ? Number(rawMeta.credits_payments)
          : undefined,
      apply_vat:
        rawMeta.apply_vat !== undefined ? Boolean(rawMeta.apply_vat) : true,
    },
    lines,
  };
}

export default function FeeNotesV6Tab({
  authToken,
  apiConnected,
  clients,
  tasks,
  onTasksBilledChange,
  serviceCategories,
  selectedFeeClient,
  setSelectedFeeClient,
  feeTaskPrices,
  setFeeTaskPrices,
  feeNotesByClient,
  calculateTaskFeeByCategory,
  billingRoundingMinutes,
  handleExportExcel,
  isExportingExcel,
  onSwitchTab,
  onAudit,
  onFeedback,
}: FeeNotesV6TabProps) {
  const editorRef = useRef<HTMLDivElement | null>(null);

  const activeClient =
    clients.find((c) => c.id === selectedFeeClient) || clients[0];
  const clientId = activeClient?.id || "";

  const [archiveNotes, setArchiveNotes] = useState<FeeNoteArchiveRecord[]>([]);
  const [archiveFilterClient, setArchiveFilterClient] = useState<string>("all");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [isSavingOrIssuing, setIsSavingOrIssuing] = useState<boolean>(false);

  // Delete confirmation modal state
  const [noteToDelete, setNoteToDelete] = useState<FeeNoteArchiveRecord | null>(
    null
  );
  const [keepTasksMarkedBilled, setKeepTasksMarkedBilled] =
    useState<boolean>(true);
  const [isDeletingNote, setIsDeletingNote] = useState<boolean>(false);

  const [linesByKey, setLinesByKey] = useState<
    Record<string, FeeNoteCustomLine[]>
  >({});
  const [metaByKey, setMetaByKey] = useState<
    Record<string, FeeNoteClientMeta>
  >({});

  const [isLineModalOpen, setIsLineModalOpen] = useState(false);
  const [editingLine, setEditingLine] = useState<FeeNoteCustomLine | null>(null);
  const [lineForm, setLineForm] = useState<{
    date: string;
    description: string;
    hours: string;
    documented_expenses: number;
    undocumented_expenses: number;
    fees: number;
  }>({
    date: new Date().toISOString().slice(0, 10),
    description: "",
    hours: "",
    documented_expenses: 0,
    undocumented_expenses: 0,
    fees: 0,
  });

  const persistArchiveLocal = (next: FeeNoteArchiveRecord[]) => {
    setArchiveNotes(next);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(ARCHIVE_STORAGE_KEY, JSON.stringify(next));
      } catch {}
    }
  };

  // Load saved custom lines, meta & archive from localStorage + API
  useEffect(() => {
    if (typeof window !== "undefined") {
      try {
        const rawLines = localStorage.getItem("pcn_v6_feenote_lines");
        if (rawLines) setLinesByKey(JSON.parse(rawLines));
        const rawMeta = localStorage.getItem("pcn_v6_feenote_meta");
        if (rawMeta) setMetaByKey(JSON.parse(rawMeta));
        const rawArc = localStorage.getItem(ARCHIVE_STORAGE_KEY);
        if (rawArc) setArchiveNotes(JSON.parse(rawArc));
      } catch {}
    }
  }, []);

  useEffect(() => {
    if (!authToken || !apiConnected) return;
    getFeeNotesApi(authToken)
      .then((apiNotes) => {
        if (Array.isArray(apiNotes)) {
          const mapped = apiNotes.map((n) =>
            mapApiNoteToArchiveRecord(n, clients)
          );
          persistArchiveLocal(mapped);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authToken, apiConnected, clients.length]);

  const persistLines = (next: Record<string, FeeNoteCustomLine[]>) => {
    setLinesByKey(next);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("pcn_v6_feenote_lines", JSON.stringify(next));
      } catch {}
    }
  };

  const persistMeta = (next: Record<string, FeeNoteClientMeta>) => {
    setMetaByKey(next);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("pcn_v6_feenote_meta", JSON.stringify(next));
      } catch {}
    }
  };

  // Tasks already locked inside an ISSUED or PAID note
  const issuedTaskIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const note of archiveNotes) {
      if (note.status === "issued" || note.status === "paid") {
        for (const ln of note.lines) {
          if (ln.task_id) set.add(ln.task_id);
        }
      }
    }
    for (const t of tasks) {
      if (t.is_billed) set.add(t.id);
    }
    return set;
  }, [archiveNotes, tasks]);

  // All completed tasks not yet billed in an issued note
  const allUnbilledCompletedTasks = React.useMemo(() => {
    return tasks.filter(
      (t) =>
        t.status !== "archived" &&
        (t.status === "completed" || getTaskV6Status(t) === "Concluída") &&
        !issuedTaskIds.has(t.id)
    );
  }, [tasks, issuedTaskIds]);

  // Group completed unbilled tasks by client for V5.2 "Serviços Concluídos" section
  const clientsWithCompletedServices = React.useMemo(() => {
    const map = new Map<
      string,
      {
        client: Client;
        tasks: Task[];
        totalSeconds: number;
        hasDraft: boolean;
      }
    >();
    for (const t of allUnbilledCompletedTasks) {
      const c =
        clients.find((cl) => cl.id === t.client_id) || {
          id: t.client_id,
          name: t.client_name || "Cliente",
          number: t.client_number,
        };
      const entry = map.get(c.id) || {
        client: c,
        tasks: [],
        totalSeconds: 0,
        hasDraft: archiveNotes.some(
          (n) => n.client_id === c.id && n.status === "draft"
        ),
      };
      entry.tasks.push(t);
      entry.totalSeconds += t.total_duration_seconds || 0;
      map.set(c.id, entry);
    }
    return Array.from(map.values());
  }, [allUnbilledCompletedTasks, clients, archiveNotes]);

  const draftNotesCount = archiveNotes.filter((n) => n.status === "draft").length;
  const issuedNotesCount = archiveNotes.filter(
    (n) => n.status === "issued" || n.status === "paid"
  ).length;

  const editingNoteObj = editingNoteId
    ? archiveNotes.find((n) => n.id === editingNoteId) || null
    : null;

  const activeStorageKey = editingNoteId ? `note_${editingNoteId}` : clientId;

  // Unbilled tasks of the currently selected client (for new/draft notes)
  const unbilledClientTasks = React.useMemo(() => {
    return tasks.filter(
      (t) =>
        t.client_id === clientId &&
        t.status !== "archived" &&
        !issuedTaskIds.has(t.id)
    );
  }, [tasks, clientId, issuedTaskIds]);

  const buildTaskLine = (t: Task): FeeNoteCustomLine => {
    const suggested = calculateTaskFeeByCategory(t, billingRoundingMinutes);
    const feeVal =
      feeTaskPrices[t.id] !== undefined
        ? feeTaskPrices[t.id]
        : t.fee_amount ?? suggested;
    const hoursVal =
      t.total_duration_seconds > 0
        ? `${(t.total_duration_seconds / 3600).toFixed(2)} h`
        : "";
    return {
      id: `ln_${t.id}`,
      task_id: t.id,
      date:
        (t.completed_at ? t.completed_at.slice(0, 10) : t.due_date) ||
        new Date().toISOString().slice(0, 10),
      description: t.description ? `${t.title} — ${t.description}` : t.title,
      hours: hoursVal,
      documented_expenses: t.documented_expenses || 0,
      undocumented_expenses: t.undocumented_expenses || 0,
      fees: Number.isFinite(feeVal) ? feeVal : 0,
    };
  };

  // Effective lines in the active editor
  const currentLines: FeeNoteCustomLine[] = React.useMemo(() => {
    if (linesByKey[activeStorageKey] !== undefined) {
      return linesByKey[activeStorageKey];
    }
    if (editingNoteObj) {
      return editingNoteObj.lines;
    }
    // Seed new draft ONLY with completed unbilled tasks of this client (or unbilled tasks if none completed yet)
    const completedUnbilled = unbilledClientTasks.filter(
      (t) => t.status === "completed" || getTaskV6Status(t) === "Concluída"
    );
    const seedSource =
      completedUnbilled.length > 0 ? completedUnbilled : unbilledClientTasks;
    return seedSource.map(buildTaskLine);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    linesByKey,
    activeStorageKey,
    editingNoteObj,
    unbilledClientTasks,
    feeTaskPrices,
    billingRoundingMinutes,
  ]);

  const currentMeta: FeeNoteClientMeta = metaByKey[activeStorageKey] || {
    subject:
      editingNoteObj?.meta?.subject ||
      activeClient?.process_reference ||
      "Registos, contratos e acompanhamento jurídico",
    period:
      editingNoteObj?.meta?.period ||
      new Intl.DateTimeFormat("pt-PT", {
        month: "long",
        year: "numeric",
      }).format(new Date()),
    provisions_received: editingNoteObj?.meta?.provisions_received ?? 0,
    credits_payments: editingNoteObj?.meta?.credits_payments ?? 0,
    apply_vat: editingNoteObj?.meta?.apply_vat ?? true,
  };

  const updateMetaField = (patch: Partial<FeeNoteClientMeta>) => {
    const next = {
      ...metaByKey,
      [activeStorageKey]: { ...currentMeta, ...patch },
    };
    persistMeta(next);
  };

  const updateLineInline = (
    lineId: string,
    patch: Partial<FeeNoteCustomLine>
  ) => {
    const nextList = currentLines.map((l) =>
      l.id === lineId ? { ...l, ...patch } : l
    );
    persistLines({ ...linesByKey, [activeStorageKey]: nextList });

    const target = nextList.find((l) => l.id === lineId);
    if (target?.task_id && patch.fees !== undefined) {
      const nextPrices = { ...feeTaskPrices, [target.task_id]: patch.fees };
      setFeeTaskPrices(nextPrices);
    }
  };

  const openAddLineModal = () => {
    setEditingLine(null);
    setLineForm({
      date: new Date().toISOString().slice(0, 10),
      description: "",
      hours: "",
      documented_expenses: 0,
      undocumented_expenses: 0,
      fees: 0,
    });
    setIsLineModalOpen(true);
  };

  const openEditLineModal = (line: FeeNoteCustomLine) => {
    setEditingLine(line);
    setLineForm({
      date: line.date,
      description: line.description,
      hours: line.hours || "",
      documented_expenses: line.documented_expenses || 0,
      undocumented_expenses: line.undocumented_expenses || 0,
      fees: line.fees || 0,
    });
    setIsLineModalOpen(true);
  };

  const handleSaveLine = (e: React.FormEvent) => {
    e.preventDefault();
    if (!lineForm.description.trim()) return;
    if (editingLine) {
      const nextList = currentLines.map((l) =>
        l.id === editingLine.id
          ? {
              ...l,
              date: lineForm.date,
              description: lineForm.description.trim(),
              hours: lineForm.hours.trim(),
              documented_expenses: Number(lineForm.documented_expenses) || 0,
              undocumented_expenses: Number(lineForm.undocumented_expenses) || 0,
              fees: Number(lineForm.fees) || 0,
            }
          : l
      );
      persistLines({ ...linesByKey, [activeStorageKey]: nextList });
      onAudit?.("Alterou linha", "Notas de Honorários", lineForm.description);
    } else {
      const newLine: FeeNoteCustomLine = {
        id: `ln_${Date.now()}`,
        date: lineForm.date,
        description: lineForm.description.trim(),
        hours: lineForm.hours.trim(),
        documented_expenses: Number(lineForm.documented_expenses) || 0,
        undocumented_expenses: Number(lineForm.undocumented_expenses) || 0,
        fees: Number(lineForm.fees) || 0,
      };
      persistLines({
        ...linesByKey,
        [activeStorageKey]: [...currentLines, newLine],
      });
      onAudit?.("Criou linha", "Notas de Honorários", newLine.description);
    }
    setIsLineModalOpen(false);
    setEditingLine(null);
  };

  const handleRemoveLine = (lineId: string) => {
    const nextList = currentLines.filter((l) => l.id !== lineId);
    persistLines({ ...linesByKey, [activeStorageKey]: nextList });
  };

  const handleAddTaskToNote = (t: Task) => {
    const newLine = buildTaskLine(t);
    persistLines({
      ...linesByKey,
      [activeStorageKey]: [...currentLines, newLine],
    });
    onAudit?.("Incluiu serviço", "Notas de Honorários", t.title);
    onFeedback?.(`Serviço "${t.title}" adicionado à Nota de Honorários.`);
  };

  const handlePrepareNoteForClient = (
    targetClientId: string,
    tasksToInclude: Task[]
  ) => {
    setEditingNoteId(null);
    setSelectedFeeClient(targetClientId);
    const existingDraft = archiveNotes.find(
      (n) => n.client_id === targetClientId && n.status === "draft"
    );
    if (existingDraft) {
      setEditingNoteId(existingDraft.id);
      persistLines({
        ...linesByKey,
        [`note_${existingDraft.id}`]:
          existingDraft.lines.length > 0
            ? existingDraft.lines
            : tasksToInclude.map(buildTaskLine),
      });
    } else {
      persistLines({
        ...linesByKey,
        [targetClientId]: tasksToInclude.map(buildTaskLine),
      });
    }
    setTimeout(() => {
      editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
  };

  const handleOpenNoteFromArchive = (note: FeeNoteArchiveRecord) => {
    setSelectedFeeClient(note.client_id);
    setEditingNoteId(note.id);
    const noteKey = `note_${note.id}`;
    persistLines({
      ...linesByKey,
      [noteKey]: note.lines,
    });
    persistMeta({
      ...metaByKey,
      [noteKey]: {
        subject:
          note.meta?.subject ||
          "Registos, contratos e acompanhamento jurídico",
        period: note.meta?.period || "",
        provisions_received: note.meta?.provisions_received ?? 0,
        credits_payments: note.meta?.credits_payments ?? 0,
        apply_vat: note.meta?.apply_vat ?? true,
      },
    });
    setTimeout(() => {
      editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
    onFeedback?.(
      `Nota ${note.reference_code.replace(/-/g, "/")} carregada em modo de edição.`
    );
  };

  const handleStartFreshNote = () => {
    setEditingNoteId(null);
    const completedUnbilled = unbilledClientTasks.filter(
      (t) => t.status === "completed" || getTaskV6Status(t) === "Concluída"
    );
    persistLines({
      ...linesByKey,
      [clientId]: completedUnbilled.map(buildTaskLine),
    });
    onFeedback?.("Pronta para preparar uma nova Nota de Honorários.");
  };

  const handleCalculateAllByCategory = () => {
    const nextPrices = { ...feeTaskPrices };
    const updatedLines = currentLines.map((l) => {
      if (!l.task_id) return l;
      const matchedTask = tasks.find((t) => t.id === l.task_id);
      if (!matchedTask) return l;
      const calc = calculateTaskFeeByCategory(
        matchedTask,
        billingRoundingMinutes
      );
      nextPrices[matchedTask.id] = calc;
      return { ...l, fees: calc };
    });
    setFeeTaskPrices(nextPrices);
    persistLines({ ...linesByKey, [activeStorageKey]: updatedLines });
    onFeedback?.(
      "Honorários calculados automaticamente segundo a Tabela de Serviços (€/h ou Valor Fixo €)!"
    );
  };

  // Financial Totals (matching PCN_Nota_Honorarios_Editorial_V3-3.pdf)
  const totalDocExpenses = currentLines.reduce(
    (acc, l) => acc + (Number(l.documented_expenses) || 0),
    0
  );
  const totalUndocExpenses = currentLines.reduce(
    (acc, l) => acc + (Number(l.undocumented_expenses) || 0),
    0
  );
  const totalFees = currentLines.reduce(
    (acc, l) => acc + (Number(l.fees) || 0),
    0
  );
  const baseBeforeVat = totalFees + totalDocExpenses + totalUndocExpenses;
  const vatAmount = currentMeta.apply_vat
    ? Math.round(totalFees * 0.23 * 100) / 100
    : 0;
  const subtotalWithVat = Math.round((baseBeforeVat + vatAmount) * 100) / 100;
  const provisions = Math.max(0, Number(currentMeta.provisions_received) || 0);
  const credits = Math.max(0, Number(currentMeta.credits_payments) || 0);
  const finalBalance =
    Math.round((subtotalWithVat - provisions - credits) * 100) / 100;

  const buildApiLinesPayload = () =>
    currentLines.map((l) => ({
      task_id: l.task_id || undefined,
      date: l.date,
      description: l.description,
      hours_label: l.hours || undefined,
      documented_expenses: Number(l.documented_expenses) || 0,
      undocumented_expenses: Number(l.undocumented_expenses) || 0,
      amount: Number(l.fees) || 0,
    }));

  const nextLocalRefCode = () => {
    const year = new Date().getFullYear();
    const nums = archiveNotes
      .map((n) => {
        const parts = n.reference_code.split(/[-/]/);
        const last = parts[parts.length - 1];
        return /^\d+$/.test(last) ? parseInt(last, 10) : 0;
      })
      .filter((x) => x > 0);
    const maxN = nums.length > 0 ? Math.max(...nums) : 0;
    return `NH-${year}-${String(maxN + 1).padStart(4, "0")}`;
  };

  // Save as Draft OR Save Edits to an already-Issued Note
  const handlePersistNote = async (issueNow: boolean) => {
    if (!activeClient) return;
    if (currentLines.length === 0) {
      alert("Adicione pelo menos um serviço ou linha livre antes de guardar ou emitir a Nota.");
      return;
    }
    setIsSavingOrIssuing(true);
    try {
      const taskIdsInNote = currentLines
        .map((l) => l.task_id)
        .filter((id): id is string => Boolean(id));
      const taskPricesMap: Record<string, number> = {};
      for (const l of currentLines) {
        if (l.task_id) taskPricesMap[l.task_id] = Number(l.fees) || 0;
      }

      const isAlreadyIssued =
        editingNoteObj &&
        (editingNoteObj.status === "issued" || editingNoteObj.status === "paid");

      if (authToken && apiConnected) {
        let savedRecord: any = null;
        if (editingNoteObj) {
          savedRecord = await updateFeeNoteApi(authToken, editingNoteObj.id, {
            vat_rate: currentMeta.apply_vat ? 0.23 : 0,
            withholding_rate: 0,
            task_ids: taskIdsInNote,
            task_prices: taskPricesMap,
            meta: currentMeta,
            lines: buildApiLinesPayload(),
          });
          if (issueNow && savedRecord.status === "draft") {
            savedRecord = await issueFeeNoteApi(authToken, savedRecord.id);
          }
        } else {
          savedRecord = await createFeeNoteDraftApi(authToken, {
            client_id: clientId,
            task_ids: taskIdsInNote,
            task_prices: taskPricesMap,
            vat_rate: currentMeta.apply_vat ? 0.23 : 0,
            withholding_rate: 0,
            meta: currentMeta,
            lines: buildApiLinesPayload(),
          });
          if (issueNow && savedRecord?.id) {
            savedRecord = await issueFeeNoteApi(authToken, savedRecord.id);
          }
        }

        if (savedRecord) {
          const mapped = mapApiNoteToArchiveRecord(savedRecord, clients);
          const exists = archiveNotes.some((n) => n.id === mapped.id);
          const nextArchive = exists
            ? archiveNotes.map((n) => (n.id === mapped.id ? mapped : n))
            : [mapped, ...archiveNotes];
          persistArchiveLocal(nextArchive);

          if (issueNow || isAlreadyIssued) {
            onTasksBilledChange?.(taskIdsInNote, mapped.id, true);
            if (issueNow && !isAlreadyIssued) {
              // Clear client draft workspace so next visit starts clean
              const cleanedLines = { ...linesByKey };
              delete cleanedLines[clientId];
              persistLines(cleanedLines);
              setEditingNoteId(null);
            } else {
              setEditingNoteId(mapped.id);
            }
          } else {
            setEditingNoteId(mapped.id);
          }

          onAudit?.(
            issueNow
              ? isAlreadyIssued
                ? "Retificou Nota Emitida"
                : "Emitiu Nota de Honorários"
              : "Guardou Nota em Preparação",
            "Notas de Honorários",
            `${mapped.reference_code} · ${activeClient.name} (${formatCurrencyPt(finalBalance)})`
          );
          onFeedback?.(
            issueNow
              ? isAlreadyIssued
                ? `Alterações guardadas na Nota ${mapped.reference_code.replace(/-/g, "/")}!`
                : `Nota ${mapped.reference_code.replace(/-/g, "/")} emitida e arquivada! As tarefas incluídas deixaram de constar como por faturar.`
              : `Rascunho ${mapped.reference_code.replace(/-/g, "/")} guardado em preparação.`
          );
        }
      } else {
        // Local fallback when offline/demo
        const nowIso = new Date().toISOString();
        const targetId = editingNoteObj?.id || `fn_${Date.now()}`;
        const ref = editingNoteObj?.reference_code || nextLocalRefCode();
        const nextStatus: "draft" | "issued" | "paid" = isAlreadyIssued
          ? editingNoteObj.status
          : issueNow
          ? "issued"
          : "draft";
        const localRecord: FeeNoteArchiveRecord = {
          id: targetId,
          client_id: clientId,
          client_name: activeClient.name,
          reference_code: ref,
          status: nextStatus,
          subtotal: totalFees,
          vat_rate: currentMeta.apply_vat ? 0.23 : 0,
          vat_amount: vatAmount,
          withholding_rate: 0,
          withholding_amount: 0,
          total: finalBalance,
          issued_at:
            nextStatus === "issued"
              ? editingNoteObj?.issued_at || nowIso
              : null,
          paid_at: editingNoteObj?.paid_at || null,
          created_at: editingNoteObj?.created_at || nowIso,
          updated_at: nowIso,
          meta: currentMeta,
          lines: currentLines,
        };
        const exists = archiveNotes.some((n) => n.id === targetId);
        const nextArchive = exists
          ? archiveNotes.map((n) => (n.id === targetId ? localRecord : n))
          : [localRecord, ...archiveNotes];
        persistArchiveLocal(nextArchive);

        if (nextStatus === "issued") {
          onTasksBilledChange?.(taskIdsInNote, targetId, true);
          if (!isAlreadyIssued) {
            const cleanedLines = { ...linesByKey };
            delete cleanedLines[clientId];
            persistLines(cleanedLines);
            setEditingNoteId(null);
          }
        } else {
          setEditingNoteId(targetId);
        }
        onFeedback?.(
          issueNow
            ? `Nota ${ref.replace(/-/g, "/")} emitida e arquivada com sucesso!`
            : `Nota ${ref.replace(/-/g, "/")} guardada em preparação.`
        );
      }
    } catch (err: any) {
      alert("Erro ao guardar/emitir Nota de Honorários: " + (err.message || err));
    } finally {
      setIsSavingOrIssuing(false);
    }
  };

  const handleConfirmDeleteNote = async () => {
    if (!noteToDelete) return;
    setIsDeletingNote(true);
    try {
      const wasIssued =
        noteToDelete.status === "issued" || noteToDelete.status === "paid";
      const releaseTasks = wasIssued ? !keepTasksMarkedBilled : true;

      if (authToken && apiConnected && !noteToDelete.id.startsWith("fn_")) {
        await deleteFeeNoteApi(authToken, noteToDelete.id, releaseTasks);
      }

      const taskIds = noteToDelete.lines
        .map((l) => l.task_id)
        .filter((id): id is string => Boolean(id));
      if (releaseTasks && taskIds.length > 0) {
        onTasksBilledChange?.(taskIds, null, false);
      }

      const nextArchive = archiveNotes.filter((n) => n.id !== noteToDelete.id);
      persistArchiveLocal(nextArchive);

      if (editingNoteId === noteToDelete.id) {
        setEditingNoteId(null);
      }

      onAudit?.(
        "Eliminou Nota do Arquivo",
        "Notas de Honorários",
        `${noteToDelete.reference_code} · ${noteToDelete.client_name}`
      );
      onFeedback?.(
        `Nota ${noteToDelete.reference_code.replace(/-/g, "/")} eliminada do arquivo.`
      );
      setNoteToDelete(null);
    } catch (err: any) {
      alert("Erro ao eliminar Nota de Honorários: " + (err.message || err));
    } finally {
      setIsDeletingNote(false);
    }
  };

  const savedClientNote = editingNoteObj || feeNotesByClient[clientId];
  const refCode = editingNoteObj?.reference_code
    ? editingNoteObj.reference_code.replace(/-/g, "/")
    : savedClientNote?.reference_code && savedClientNote?.status === "draft"
    ? savedClientNote.reference_code.replace(/-/g, "/")
    : nextLocalRefCode().replace(/-/g, "/");
  const issueDatePt = formatIsoDatePt(
    (editingNoteObj?.issued_at || new Date().toISOString()).slice(0, 10)
  );

  const availableTasksNotInNote = unbilledClientTasks.filter(
    (t) => !currentLines.some((l) => l.task_id === t.id)
  );

  // Filtered & chronologically sorted Archive (most recent first)
  const sortedArchiveNotes = React.useMemo(() => {
    return [...archiveNotes]
      .filter(
        (n) =>
          archiveFilterClient === "all" || n.client_id === archiveFilterClient
      )
      .sort((a, b) => {
        const dA = new Date(a.issued_at || a.updated_at || a.created_at).getTime();
        const dB = new Date(b.issued_at || b.updated_at || b.created_at).getTime();
        return dB - dA;
      });
  }, [archiveNotes, archiveFilterClient]);

  return (
    <div className="space-y-5">
      {/* 1. QUADROS SUPERIORES V5.2: Visão estatística em curso */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="v6-card v6-metric">
          <div>
            <div className="label">Tarefas concluídas por faturar</div>
            <div className="num">{allUnbilledCompletedTasks.length}</div>
            <div className="foot">
              {clientsWithCompletedServices.length} cliente(s) com serviços concluídos
            </div>
          </div>
          <div className="v6-circle">✓</div>
        </div>

        <div className="v6-card v6-metric">
          <div>
            <div className="label">Notas em preparação</div>
            <div className="num">{draftNotesCount}</div>
            <div className="foot">Minutas guardadas em rascunho</div>
          </div>
          <div className="v6-circle">✎</div>
        </div>

        <div className="v6-card v6-metric">
          <div>
            <div className="label">Notas emitidas</div>
            <div className="num">{issuedNotesCount}</div>
            <div className="foot">Disponíveis no arquivo editável abaixo</div>
          </div>
          <div className="v6-circle">◈</div>
        </div>
      </div>

      {/* 2. SERVIÇOS CONCLUÍDOS: Listagem de Clientes com serviços concluídos pendentes de Nota */}
      <div className="v6-card space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="font-serif-v6 text-xl text-[#28202a] m-0">
              Serviços concluídos · Pendentes de faturação
            </h2>
            <p className="text-xs text-[#6e6569] mt-0.5">
              Clientes com tarefas concluídas e Nota de Honorários pendente de emissão. Ao emitir a Nota, as tarefas ficam bloqueadas contra dupla faturação.
            </p>
          </div>
        </div>

        {clientsWithCompletedServices.length === 0 ? (
          <div className="py-5 text-center text-xs text-[#776f73] bg-[#FAF8F5] rounded-lg border border-[#ede6df]">
            Não existem serviços concluídos por faturar neste momento.
          </div>
        ) : (
          <div className="v6-table-wrap">
            <table className="v6-table">
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>Serviços Concluídos</th>
                  <th>Última Conclusão</th>
                  <th>Tempo Total</th>
                  <th>Situação</th>
                  <th className="text-right">Ação</th>
                </tr>
              </thead>
              <tbody>
                {clientsWithCompletedServices.map(
                  ({ client: cl, tasks: cTasks, totalSeconds, hasDraft }) => {
                    const latestDate = cTasks
                      .map((t) =>
                        (t.completed_at || t.due_date || "").slice(0, 10)
                      )
                      .filter(Boolean)
                      .sort()
                      .reverse()[0];
                    const h = Math.floor(totalSeconds / 3600);
                    const m = Math.floor((totalSeconds % 3600) / 60);
                    return (
                      <tr key={cl.id}>
                        <td>
                          <strong>{cl.name}</strong>
                          {cl.number && (
                            <div className="text-[11px] text-[#776f73]">
                              PCN {cl.number}
                            </div>
                          )}
                        </td>
                        <td>
                          <span className="font-semibold text-[#59083e]">
                            {cTasks.length} tarefa(s)
                          </span>
                          <div className="text-[11px] text-[#776f73] truncate max-w-xs">
                            {cTasks.map((t) => t.title).join(" · ")}
                          </div>
                        </td>
                        <td className="text-xs">
                          {latestDate ? formatIsoDatePt(latestDate) : "—"}
                        </td>
                        <td className="font-mono text-xs font-bold">
                          {h}h {String(m).padStart(2, "0")}m
                        </td>
                        <td>
                          <span
                            className={
                              hasDraft ? "v6-badge gold" : "v6-badge wait"
                            }
                          >
                            {hasDraft ? "Em preparação" : "Por faturar"}
                          </span>
                        </td>
                        <td className="text-right">
                          <button
                            type="button"
                            onClick={() =>
                              handlePrepareNoteForClient(cl.id, cTasks)
                            }
                            className="v6-btn sm gold"
                          >
                            + Preparar Nota de Honorários
                          </button>
                        </td>
                      </tr>
                    );
                  }
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 3. CONSTRUTOR / EDITOR DA NOTA DE HONORÁRIOS (MODELO EDITORIAL V3) */}
      <div ref={editorRef} className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h1 className="font-serif-v6 text-[28px] text-[#28202a] leading-tight">
              {editingNoteObj
                ? editingNoteObj.status === "draft"
                  ? `Nota em Preparação · ${refCode}`
                  : `Editar Nota Emitida · ${refCode}`
                : "Nota de Honorários"}
            </h1>
            <p className="text-[#6e6569] text-xs mt-0.5">
              Modelo Editorial V3 (Honorários, Despesas Documentadas, Despesas Não Documentadas e Apuramento)
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {editingNoteObj && (
              <button
                type="button"
                onClick={handleStartFreshNote}
                className="v6-btn"
                title="Sair da nota selecionada e iniciar uma nova Nota"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>+ Nova Nota</span>
              </button>
            )}

            <button
              type="button"
              onClick={openAddLineModal}
              className="v6-btn gold"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+ Linha livre</span>
            </button>

            <button
              type="button"
              onClick={handleCalculateAllByCategory}
              className="v6-btn"
              title="Aplica automaticamente €/h ou Valor Fixo (€) da Tabela de Serviços"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#966c2d]" />
              <span>Calcular pela Tabela de Serviços</span>
            </button>

            {(!editingNoteObj || editingNoteObj.status === "draft") && (
              <button
                type="button"
                disabled={isSavingOrIssuing || currentLines.length === 0}
                onClick={() => handlePersistNote(false)}
                className="v6-btn"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Guardar em Preparação</span>
              </button>
            )}

            <button
              type="button"
              disabled={isSavingOrIssuing || currentLines.length === 0}
              onClick={() => handlePersistNote(true)}
              className="v6-btn primary"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {isSavingOrIssuing
                  ? "A guardar..."
                  : editingNoteObj &&
                    (editingNoteObj.status === "issued" ||
                      editingNoteObj.status === "paid")
                  ? "Guardar Correções na Nota"
                  : "Emitir & Arquivar Nota"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!activeClient) return;
                openEditorialFeeNotePdf({
                  refCode,
                  issueDatePt,
                  client: activeClient,
                  meta: currentMeta,
                  lines: currentLines,
                });
              }}
              disabled={!activeClient || currentLines.length === 0}
              className="v6-btn"
            >
              <Download className="w-3.5 h-3.5" />
              <span>PDF Oficial A4</span>
            </button>

            <button
              type="button"
              onClick={() => handleExportExcel(false)}
              disabled={isExportingExcel || currentLines.length === 0}
              className="v6-btn"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#92006F]" />
              <span>{isExportingExcel ? "A exportar..." : "Excel"}</span>
            </button>
          </div>
        </div>

        {editingNoteObj &&
          (editingNoteObj.status === "issued" ||
            editingNoteObj.status === "paid") && (
            <div className="bg-[#FDF8EC] border border-[#DFC58B] rounded-lg px-4 py-2.5 text-xs text-[#593E12] flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>Modo de Edição de Nota Arquivada ({refCode}):</strong> pode corrigir livremente descrições, valores ou despesas e reemitir o PDF/Excel. As tarefas desta nota mantêm-se bloqueadas contra dupla faturação.
              </span>
            </div>
          )}

        {/* Editorial Document Header Preview Card */}
        <div className="v6-card space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-[#e9e0dd]">
            <div className="flex items-center gap-3 flex-wrap">
              <label className="text-xs text-[#6d5d66] flex items-center gap-2">
                <strong className="text-[#28202a]">Cliente:</strong>
                <select
                  value={clientId}
                  disabled={Boolean(editingNoteObj)}
                  onChange={(e) => {
                    setEditingNoteId(null);
                    setSelectedFeeClient(e.target.value);
                  }}
                  className="border border-[#dfd6d6] rounded-[7px] px-3 py-2 bg-white text-[#28202a] font-semibold text-xs disabled:opacity-70"
                >
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.number ? `· PCN ${c.number}` : ""}
                    </option>
                  ))}
                </select>
              </label>

              <span className="text-xs text-[#776f73]">
                Ref.ª: <strong className="text-[#59083e]">{refCode}</strong>
              </span>
            </div>

            <div className="flex items-center gap-3 text-xs">
              <button
                type="button"
                onClick={() => onSwitchTab("services")}
                className="text-[#92006f] hover:underline font-semibold cursor-pointer"
              >
                Tabela de Serviços ({serviceCategories.length} serviços €/h ou fixo €) →
              </button>
            </div>
          </div>

          {/* Cream Metadata Box matching PDF Page 1 */}
          <div className="bg-[#F7F6F0] border border-[#E5DEC9] rounded-md p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="space-y-2.5">
              <div>
                <span className="font-serif-v6 text-[10px] font-bold text-[#59083E] uppercase tracking-wider block">
                  CLIENTE
                </span>
                <p className="text-sm font-semibold text-[#28202a] mt-0.5">
                  {activeClient?.name}{" "}
                  {activeClient?.number
                    ? `— Cliente PCN ${activeClient.number}`
                    : ""}
                </p>
              </div>
              <div>
                <label className="font-serif-v6 text-[10px] font-bold text-[#59083E] uppercase tracking-wider block mb-1">
                  ASSUNTO
                </label>
                <input
                  type="text"
                  value={currentMeta.subject}
                  onChange={(e) => updateMetaField({ subject: e.target.value })}
                  placeholder="Registos, contratos e acompanhamento jurídico"
                  className="w-full bg-white border border-[#dfd6d6] rounded px-2.5 py-1.5 text-xs text-[#28202a]"
                />
              </div>
            </div>

            <div className="space-y-2.5">
              <div>
                <span className="font-serif-v6 text-[10px] font-bold text-[#59083E] uppercase tracking-wider block">
                  DATA DE EMISSÃO
                </span>
                <p className="text-sm font-semibold text-[#28202a] mt-0.5">
                  {issueDatePt}
                </p>
              </div>
              <div>
                <label className="font-serif-v6 text-[10px] font-bold text-[#59083E] uppercase tracking-wider block mb-1">
                  PERÍODO
                </label>
                <input
                  type="text"
                  value={currentMeta.period}
                  onChange={(e) => updateMetaField({ period: e.target.value })}
                  placeholder="Novembro de 2026"
                  className="w-full bg-white border border-[#dfd6d6] rounded px-2.5 py-1.5 text-xs text-[#28202a]"
                />
              </div>
            </div>
          </div>

          <p className="text-xs text-[#776f73]">
            As horas são apresentadas por defeito. Pode alterá-las, ocultá-las, ou
            deixar apenas a descrição, despesas e honorários. O registo original da
            tarefa não é modificado.
          </p>

          {/* 5-Column Table matching PCN_Nota_Honorarios_Editorial_V3-3.pdf */}
          <div className="overflow-x-auto border border-[#E5DEC9] rounded-md">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#59083E] text-white font-serif-v6 text-[11px] uppercase tracking-wider">
                  <th className="py-3 px-3 w-28">DATA</th>
                  <th className="py-3 px-3">DESCRIÇÃO DA TAREFA</th>
                  <th className="py-3 px-3 text-right w-36">
                    DESPESAS DOCUMENTADAS (€)
                  </th>
                  <th className="py-3 px-3 text-right w-40">
                    DESPESAS NÃO DOCUMENTADAS (€)
                  </th>
                  <th className="py-3 px-3 text-right w-36">HONORÁRIOS (€)</th>
                  <th className="py-3 px-3 text-right w-24">AÇÕES</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EBE5DC]">
                {currentLines.map((line, idx) => (
                  <tr
                    key={line.id}
                    className={idx % 2 === 1 ? "bg-[#FAF8F5]" : "bg-white"}
                  >
                    <td className="py-2.5 px-3 whitespace-nowrap text-[#28202a]">
                      {formatIsoDatePt(line.date)}
                    </td>
                    <td className="py-2.5 px-3 text-[#28202a]">
                      <div className="font-medium">{line.description}</div>
                      {line.hours && (
                        <span className="text-[11px] text-[#776f73]">
                          Tempo: {line.hours}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.documented_expenses}
                        onChange={(e) =>
                          updateLineInline(line.id, {
                            documented_expenses: parseFloat(e.target.value) || 0,
                          })
                        }
                        className="w-24 text-right bg-white border border-[#dfd6d6] rounded px-2 py-1 text-xs"
                      />
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.undocumented_expenses}
                        onChange={(e) =>
                          updateLineInline(line.id, {
                            undocumented_expenses:
                              parseFloat(e.target.value) || 0,
                          })
                        }
                        className="w-24 text-right bg-white border border-[#dfd6d6] rounded px-2 py-1 text-xs"
                      />
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.fees}
                        onChange={(e) =>
                          updateLineInline(line.id, {
                            fees: parseFloat(e.target.value) || 0,
                          })
                        }
                        className="w-28 text-right font-bold text-[#59083e] bg-white border border-[#dfd6d6] rounded px-2 py-1 text-xs"
                      />
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditLineModal(line)}
                          className="v6-btn py-1 px-2 text-xs"
                          title="Editar linha"
                        >
                          <Edit3 className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveLine(line.id)}
                          className="v6-btn danger py-1 px-2 text-xs"
                          title="Retirar linha"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}

                {currentLines.length === 0 && (
                  <tr>
                    <td
                      colSpan={6}
                      className="py-8 text-center text-xs text-[#776f73] italic"
                    >
                      Nenhuma linha por faturar incluída nesta Nota. Adicione uma
                      linha livre ou selecione serviços disponíveis abaixo.
                    </td>
                  </tr>
                )}

                {/* SUBTOTAL (VALORES SEM IVA) row matching PDF */}
                <tr className="bg-[#F3EFE6] border-t-2 border-[#C5A467] font-serif-v6 font-bold text-[#59083E] text-xs">
                  <td colSpan={2} className="py-3 px-3">
                    SUBTOTAL (VALORES SEM IVA)
                  </td>
                  <td className="py-3 px-3 text-right">
                    {formatCurrencyPt(totalDocExpenses)}
                  </td>
                  <td className="py-3 px-3 text-right">
                    {formatCurrencyPt(totalUndocExpenses)}
                  </td>
                  <td className="py-3 px-3 text-right">
                    {formatCurrencyPt(totalFees)}
                  </td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>

          {/* APURAMENTO Block matching Page 2 of PCN_Nota_Honorarios_Editorial_V3-3.pdf */}
          <div className="pt-3 flex flex-col md:flex-row justify-between items-start gap-6">
            <div className="text-xs text-[#6e6569] space-y-2 max-w-md">
              <label className="flex items-center gap-2 cursor-pointer font-semibold text-[#28202a]">
                <input
                  type="checkbox"
                  checked={currentMeta.apply_vat}
                  onChange={(e) =>
                    updateMetaField({ apply_vat: e.target.checked })
                  }
                  className="rounded border-[#dfd6d6] text-[#92006f]"
                />
                <span>Incluir IVA (23% — simulação) no Apuramento</span>
              </label>
              <p className="text-[11px] text-[#776f73]">
                O documento PDF A4 reproduz fielmente o layout editorial PCN
                Advogadas com cabeçalho dourado, tabela de 5 colunas, quadro de{" "}
                <strong>APURAMENTO</strong> e assinatura de{" "}
                <strong>Patrícia da Costa Neto</strong>.
              </p>
            </div>

            <div className="w-full md:w-96 border border-[#E5DEC9] rounded-lg p-4 bg-white space-y-2 text-xs">
              <div className="font-serif-v6 text-xs font-bold text-[#59083E] uppercase tracking-wider pb-1.5 border-b-2 border-[#C5A467]">
                APURAMENTO
              </div>

              <div className="flex justify-between py-0.5">
                <span className="text-[#50454b]">Honorários</span>
                <span className="font-medium text-[#28202a]">
                  {formatCurrencyPt(totalFees)}
                </span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-[#50454b]">Despesas documentadas</span>
                <span className="font-medium text-[#28202a]">
                  {formatCurrencyPt(totalDocExpenses)}
                </span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-[#50454b]">Despesas não documentadas</span>
                <span className="font-medium text-[#28202a]">
                  {formatCurrencyPt(totalUndocExpenses)}
                </span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-[#50454b]">
                  IVA ({currentMeta.apply_vat ? "23% — simulação" : "0%"})
                </span>
                <span className="font-medium text-[#28202a]">
                  {formatCurrencyPt(vatAmount)}
                </span>
              </div>

              <div className="flex justify-between py-1.5 border-t border-[#EBE5DC] font-bold text-[#28202a]">
                <span>Subtotal</span>
                <span>{formatCurrencyPt(subtotalWithVat)}</span>
              </div>

              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-[#50454b]">
                  Provisões recebidas (a deduzir)
                </span>
                <div className="flex items-center gap-1">
                  <span className="text-[#9d2842] font-bold">-</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={currentMeta.provisions_received}
                    onChange={(e) =>
                      updateMetaField({
                        provisions_received: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-24 text-right border border-[#dfd6d6] rounded px-2 py-1 text-xs"
                  />
                  <span>€</span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-[#50454b]">
                  Créditos / pagamentos adicionais
                </span>
                <div className="flex items-center gap-1">
                  <span className="text-[#9d2842] font-bold">-</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={currentMeta.credits_payments}
                    onChange={(e) =>
                      updateMetaField({
                        credits_payments: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-24 text-right border border-[#dfd6d6] rounded px-2 py-1 text-xs"
                  />
                  <span>€</span>
                </div>
              </div>

              <div className="h-[1.5px] bg-[#C5A467] my-1.5" />

              <div className="bg-[#F3EFE6] px-3 py-2.5 rounded flex justify-between items-center font-serif-v6 text-sm font-bold text-[#59083E]">
                <span>SALDO FINAL</span>
                <span>{formatCurrencyPt(finalBalance)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Serviços adicionais ainda não faturados deste cliente */}
      {availableTasksNotInNote.length > 0 && (
        <div className="v6-card space-y-3">
          <h2 className="font-serif-v6 text-lg text-[#28202a] m-0">
            Outros serviços não faturados deste cliente disponíveis para incluir
          </h2>
          <div className="divide-y divide-[#f0eae6]">
            {availableTasksNotInNote.map((t) => (
              <div
                key={t.id}
                className="py-2.5 flex items-center justify-between gap-3 text-xs"
              >
                <div>
                  <strong className="text-[#28202a]">{t.title}</strong>
                  <span className="text-[#776f73] ml-2">
                    · {getTaskV6Status(t)} ·{" "}
                    {(t.total_duration_seconds / 3600).toFixed(2)} h
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleAddTaskToNote(t)}
                  className="v6-btn py-1 px-3 text-xs"
                >
                  Adicionar à Nota
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. ARQUIVO DE NOTAS DE HONORÁRIOS (Por Cliente e Ordem Cronológica — Editável e Eliminável) */}
      <div className="v6-card space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <FolderArchive className="w-5 h-5 text-[#59083e]" />
            <div>
              <h2 className="font-serif-v6 text-xl text-[#28202a] m-0">
                Arquivo de Notas de Honorários
              </h2>
              <p className="text-xs text-[#6e6569] mt-0.5">
                Histórico cronológico por cliente — consulte, volte a editar para corrigir qualquer lapso, descarregue ou elimine quando não fizer mais sentido manter.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-xs text-[#6d5d66] flex items-center gap-1.5">
              <span>Filtrar Cliente:</span>
              <select
                value={archiveFilterClient}
                onChange={(e) => setArchiveFilterClient(e.target.value)}
                className="border border-[#dfd6d6] rounded-[7px] px-2.5 py-1.5 bg-white text-[#28202a] text-xs font-semibold"
              >
                <option value="all">Todos os Clientes ({archiveNotes.length})</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {sortedArchiveNotes.length === 0 ? (
          <div className="py-6 text-center text-xs text-[#776f73] bg-[#FAF8F5] rounded-lg border border-[#ede6df]">
            Nenhuma Nota de Honorários arquivada para o filtro selecionado.
          </div>
        ) : (
          <div className="v6-table-wrap">
            <table className="v6-table">
              <thead>
                <tr>
                  <th>Referência</th>
                  <th>Cliente</th>
                  <th>Data</th>
                  <th>Estado</th>
                  <th className="text-right">Saldo / Total</th>
                  <th className="text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {sortedArchiveNotes.map((note) => {
                  const clObj =
                    clients.find((c) => c.id === note.client_id) || {
                      id: note.client_id,
                      name: note.client_name || "Cliente",
                    };
                  const displayRef = note.reference_code.replace(/-/g, "/");
                  const dateRef = (
                    note.issued_at ||
                    note.updated_at ||
                    note.created_at
                  ).slice(0, 10);
                  const isActiveEdit = editingNoteId === note.id;
                  return (
                    <tr
                      key={note.id}
                      className={isActiveEdit ? "bg-[#FDF8EC]" : ""}
                    >
                      <td className="font-mono font-bold text-xs text-[#59083e]">
                        {displayRef}
                      </td>
                      <td>
                        <strong>{clObj.name}</strong>
                        <div className="text-[11px] text-[#776f73]">
                          {note.lines.length} linha(s)
                        </div>
                      </td>
                      <td className="text-xs">{formatIsoDatePt(dateRef)}</td>
                      <td>
                        {note.status === "draft" ? (
                          <span className="v6-badge wait">Em preparação</span>
                        ) : note.status === "paid" ? (
                          <span className="v6-badge done">Paga</span>
                        ) : (
                          <span className="v6-badge done">Emitida</span>
                        )}
                      </td>
                      <td className="text-right font-mono font-bold text-[#28202a]">
                        {formatCurrencyPt(note.total)}
                      </td>
                      <td className="text-right">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => handleOpenNoteFromArchive(note)}
                            className="v6-btn sm"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>Consultar / Editar</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              openEditorialFeeNotePdf({
                                refCode: displayRef,
                                issueDatePt: formatIsoDatePt(dateRef),
                                client: clObj,
                                meta: {
                                  subject:
                                    note.meta?.subject ||
                                    "Registos, contratos e acompanhamento jurídico",
                                  period: note.meta?.period || "",
                                  provisions_received:
                                    note.meta?.provisions_received ?? 0,
                                  credits_payments:
                                    note.meta?.credits_payments ?? 0,
                                  apply_vat: note.meta?.apply_vat ?? true,
                                },
                                lines: note.lines,
                              })
                            }
                            className="v6-btn sm"
                            title="Exportar PDF A4 desta nota"
                          >
                            PDF
                          </button>

                          {authToken && apiConnected && !note.id.startsWith("fn_") && (
                            <button
                              type="button"
                              onClick={() =>
                                downloadFeeNoteExcelApi(
                                  authToken,
                                  note.id,
                                  false,
                                  note.reference_code
                                ).catch((e) => alert(e.message))
                              }
                              className="v6-btn sm"
                              title="Exportar Excel desta nota"
                            >
                              Excel
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setKeepTasksMarkedBilled(true);
                              setNoteToDelete(note);
                            }}
                            className="v6-btn sm danger"
                          >
                            Eliminar
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal: Add/Edit Line */}
      {isLineModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#160617]/55 backdrop-blur-xs p-4">
          <div className="bg-white border border-[#e5d7d9] rounded-[14px] shadow-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#f0eae6] pb-3">
              <h2 className="font-serif-v6 text-xl text-[#28202a] m-0">
                {editingLine
                  ? "Editar linha da Nota de Honorários"
                  : "Nova linha da Nota de Honorários"}
              </h2>
              <button
                type="button"
                onClick={() => setIsLineModalOpen(false)}
                className="text-[#776f73] hover:text-[#28202a]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveLine} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Data *</span>
                  <input
                    type="date"
                    required
                    value={lineForm.date}
                    onChange={(e) =>
                      setLineForm({ ...lineForm, date: e.target.value })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Horas (opcional — pode ficar vazio)</span>
                  <input
                    type="text"
                    placeholder="Ex.: 1.50 h"
                    value={lineForm.hours}
                    onChange={(e) =>
                      setLineForm({ ...lineForm, hours: e.target.value })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1 text-[#6d5d66]">
                <span>Descrição da tarefa para o cliente *</span>
                <textarea
                  required
                  rows={3}
                  placeholder="Ex.: Pedido de certidão permanente e verificação dos elementos societários"
                  value={lineForm.description}
                  onChange={(e) =>
                    setLineForm({ ...lineForm, description: e.target.value })
                  }
                  className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Despesas Documentadas (€)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={lineForm.documented_expenses}
                    onChange={(e) =>
                      setLineForm({
                        ...lineForm,
                        documented_expenses: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Despesas Não Doc. (€)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={lineForm.undocumented_expenses}
                    onChange={(e) =>
                      setLineForm({
                        ...lineForm,
                        undocumented_expenses: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white text-[#28202a]"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[#6d5d66]">
                  <span>Honorários (€) *</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={lineForm.fees}
                    onChange={(e) =>
                      setLineForm({
                        ...lineForm,
                        fees: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="border border-[#dfd6d6] rounded-[7px] p-2.5 bg-white font-bold text-[#59083e]"
                  />
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#f0eae6]">
                <button
                  type="button"
                  onClick={() => setIsLineModalOpen(false)}
                  className="v6-btn"
                >
                  Cancelar
                </button>
                <button type="submit" className="v6-btn primary">
                  Guardar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Confirmar Eliminação de Nota do Arquivo */}
      {noteToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#160617]/55 backdrop-blur-xs p-4">
          <div className="bg-white border border-[#e5d7d9] rounded-[14px] shadow-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-serif-v6 text-xl text-[#28202a] m-0">
              Eliminar Nota de Honorários
            </h3>
            <p className="text-xs text-[#6e6569]">
              Tem a certeza de que pretende eliminar do arquivo a Nota{" "}
              <strong>{noteToDelete.reference_code.replace(/-/g, "/")}</strong>{" "}
              ({noteToDelete.client_name})?
            </p>

            {(noteToDelete.status === "issued" ||
              noteToDelete.status === "paid") && (
              <label className="flex items-start gap-2.5 bg-[#FAF8F5] border border-[#e8dfd9] rounded-lg p-3 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={keepTasksMarkedBilled}
                  onChange={(e) => setKeepTasksMarkedBilled(e.target.checked)}
                  className="mt-0.5 rounded border-[#dfd6d6] text-[#92006f]"
                />
                <span>
                  <strong>Manter tarefas associadas marcadas como já faturadas</strong>{" "}
                  (recomendado ao limpar notas antigas do arquivo, evitando que regressem à lista &ldquo;Por faturar&rdquo;). Desmarque apenas se pretender anular a emissão e voltar a faturar essas tarefas.
                </span>
              </label>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNoteToDelete(null)}
                className="v6-btn"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingNote}
                onClick={handleConfirmDeleteNote}
                className="v6-btn danger"
              >
                {isDeletingNote ? "A eliminar..." : "Confirmar Eliminação"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
