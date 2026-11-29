/**
 * Cliente HTTP tipado para a API PCN Advogadas (FastAPI).
 */

function getApiBase(): string {
  let raw = (
    process.env.NEXT_PUBLIC_API_URL ||
    "https://remarkable-cat-production-2dc2.up.railway.app/api/v1"
  ).trim().replace(/\/+$/, "");
  if (!raw.startsWith("http://") && !raw.startsWith("https://")) {
    raw = `https://${raw}`;
  }
  return raw;
}

export const API_BASE = getApiBase();

interface RequestOptions extends RequestInit {
  token?: string;
}

export async function apiFetch<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const { token, headers = {}, ...rest } = options;
  const reqHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    ...(headers as Record<string, string>),
  };

  if (token) {
    reqHeaders["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${endpoint}`, {
    headers: reqHeaders,
    ...rest,
  });

  const isAuthRoute = endpoint.startsWith("/auth/");

  if (res.status === 401 && !isAuthRoute) {
    if (typeof window !== "undefined") {
      localStorage.removeItem("pcn_session_token");
      localStorage.removeItem("pcn_session_expiry");
      localStorage.removeItem("pcn_session_user");
      localStorage.removeItem("pcn_session_closed_at");
      localStorage.removeItem("pcn_session_last_seen");
      window.dispatchEvent(
        new CustomEvent("pcn_session_expired", {
          detail: "A sua sessão expirou. Por favor, inicie sessão novamente.",
        })
      );
    }
    throw new Error("A sua sessão expirou. Por favor, autentique-se novamente.");
  }

  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({}));
    // Token from before the mandatory password/2FA setup: send the user back to login.
    if (res.status === 403 && errorBody.code === "setup_required" && typeof window !== "undefined") {
      localStorage.removeItem("pcn_session_token");
      localStorage.removeItem("pcn_session_expiry");
      localStorage.removeItem("pcn_session_user");
      localStorage.removeItem("pcn_session_closed_at");
      localStorage.removeItem("pcn_session_last_seen");
      window.dispatchEvent(
        new CustomEvent("pcn_session_expired", {
          detail: "Por segurança, conclua a configuração da conta (nova palavra-passe e 2FA). Inicie sessão novamente.",
        })
      );
    }
    let errMessage = `Erro ${res.status}: ${res.statusText}`;
    if (typeof errorBody.message === "string") {
      errMessage = errorBody.message;
    } else if (typeof errorBody.detail === "string") {
      errMessage = errorBody.detail;
    } else if (Array.isArray(errorBody.detail) && errorBody.detail.length > 0) {
      errMessage = errorBody.detail
        .map((d: any) => d.msg || JSON.stringify(d))
        .join("; ");
    } else if (errorBody.message) {
      errMessage = JSON.stringify(errorBody.message);
    }
    throw new Error(errMessage);
  }

  if (res.status === 204) {
    return {} as T;
  }

  return res.json();
}

// ── Auth ──
export async function loginApi(email: string, password: string) {
  return apiFetch<any>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: email.trim(), password }),
  });
}

export async function verifyMfaLoginApi(mfaToken: string, code: string) {
  return apiFetch<any>("/auth/2fa/verify-login", {
    method: "POST",
    body: JSON.stringify({ mfa_token: mfaToken, code: code.trim() }),
  });
}

export async function setup2faApi(token: string) {
  return apiFetch<{ secret: string; qr_svg_data_uri: string }>("/auth/2fa/setup", {
    method: "POST",
    token,
  });
}

export async function verify2faApi(token: string, code: string) {
  return apiFetch<any>("/auth/2fa/verify", {
    method: "POST",
    token,
    body: JSON.stringify({ code: code.trim() }),
  });
}

export async function changePasswordApi(token: string, currentPassword: string, newPassword: string) {
  return apiFetch<any>("/auth/change-password", {
    method: "POST",
    token,
    body: JSON.stringify({
      current_password: currentPassword,
      new_password: newPassword,
    }),
  });
}

// ── Tarefas e Quadros ──
export async function keepaliveTokenApi(token: string) {
  return apiFetch<{ access_token: string; expires_in: number }>("/auth/keepalive", {
    method: "POST",
    token,
  });
}

export async function getDirectionBoard(token: string) {
  return apiFetch<any[]>("/tasks/boards/direction", { token });
}

export async function getPoolBoard(token: string) {
  return apiFetch<any[]>("/tasks/boards/pool", { token });
}

export async function getPersonalBoard(token: string) {
  return apiFetch<any[]>("/tasks/boards/me", { token });
}

export async function claimTaskApi(taskId: string, token: string) {
  return apiFetch<any>(`/tasks/${taskId}/claim`, { method: "POST", token });
}

export async function createTaskApi(
  token: string,
  payload: {
    title: string;
    description?: string;
    client_id: string;
    task_type_id: string;
    task_type_name?: string;
    hourly_rate?: number;
    assigned_to?: string | null;
    due_date?: string | null;
    is_urgent_deadline?: boolean;
    publish_to_pool?: boolean;
    meta?: Record<string, any>;
  }
) {
  return apiFetch<any>("/tasks", {
    method: "POST",
    token,
    body: JSON.stringify(payload),
  });
}

export async function assignTaskApi(taskId: string, lawyerId: string | null, token: string) {
  return apiFetch<any>(`/tasks/${taskId}/assign`, {
    method: "POST",
    token,
    body: JSON.stringify({ assigned_to: lawyerId }),
  });
}

export async function updateTaskApi(
  taskId: string,
  token: string,
  payload: {
    title?: string;
    description?: string;
    client_id?: string;
    task_type_id?: string;
    task_type_name?: string;
    hourly_rate?: number;
    due_date?: string | null;
    is_urgent_deadline?: boolean;
    fee_amount?: number;
    status?: string;
    total_duration_seconds?: number;
    meta?: Record<string, any>;
  }
) {
  return apiFetch<any>(`/tasks/${taskId}`, {
    method: "PATCH",
    token,
    body: JSON.stringify(payload),
  });
}

export async function archiveTaskApi(taskId: string, token: string) {
  return apiFetch<any>(`/tasks/${taskId}/archive`, {
    method: "POST",
    token,
  });
}

export async function restoreTaskApi(taskId: string, token: string) {
  return apiFetch<any>(`/tasks/${taskId}/restore`, {
    method: "POST",
    token,
  });
}

export async function deleteTaskApi(taskId: string, token: string) {
  return apiFetch<any>(`/tasks/${taskId}`, {
    method: "DELETE",
    token,
  });
}

// ── Cronómetro ──
export async function getActiveTimerApi(token: string) {
  return apiFetch<any>("/timer/active", { token });
}

export async function startTimerApi(taskId: string, token: string) {
  return apiFetch<any>(`/timer/${taskId}/start`, { method: "POST", token });
}

export async function pauseTimerApi(
  taskId: string,
  token: string,
  clientDurationSeconds?: number
) {
  const qs =
    clientDurationSeconds !== undefined
      ? `?client_duration_seconds=${Math.max(0, Math.floor(clientDurationSeconds))}`
      : "";
  return apiFetch<any>(`/timer/${taskId}/pause${qs}`, { method: "POST", token });
}

export async function completeTaskApi(
  taskId: string,
  token: string,
  clientDurationSeconds?: number
) {
  const qs =
    clientDurationSeconds !== undefined
      ? `?client_duration_seconds=${Math.max(0, Math.floor(clientDurationSeconds))}`
      : "";
  return apiFetch<any>(`/timer/${taskId}/complete${qs}`, { method: "POST", token });
}

export async function syncTimersApi(
  token: string,
  tasks: Array<{ task_id: string; total_duration_seconds: number }>,
  keepalive: boolean = false
) {
  return apiFetch<any[]>("/timer/sync", {
    method: "POST",
    token,
    keepalive,
    body: JSON.stringify({ tasks }),
  });
}

export async function notifyTaskOvertimeApi(
  taskId: string,
  token: string,
  durationSeconds?: number,
  recipientEmail?: string
) {
  const params = new URLSearchParams();
  if (durationSeconds !== undefined) params.set("duration_seconds", String(durationSeconds));
  void recipientEmail; // ignored: the server decides who receives the alert
  const qs = params.toString() ? `?${params.toString()}` : "";
  return apiFetch<any>(`/tasks/${taskId}/notify-overtime${qs}`, {
    method: "POST",
    token,
  });
}


// ── Clientes & Tipos de Tarefa ──
export async function getClientsApi(token: string) {
  return apiFetch<any[]>("/clients", { token });
}

export async function createClientApi(
  token: string,
  payload: {
    name: string;
    nif?: string;
    email?: string;
    phone?: string;
    process_reference?: string;
    notes?: string;
  }
) {
  return apiFetch<any>("/clients", {
    method: "POST",
    token,
    body: JSON.stringify(payload),
  });
}

export async function getTaskTypesApi(token: string) {
  return apiFetch<any[]>("/task-types", { token });
}

export async function createTaskTypeApi(
  token: string,
  payload: {
    name: string;
    description?: string;
    pricing_mode?: "hourly" | "fixed";
    hourly_rate: number;
    fixed_fee?: number | null;
    default_billable?: boolean;
    color?: string;
  }
) {
  return apiFetch<any>("/task-types", {
    method: "POST",
    token,
    body: JSON.stringify(payload),
  });
}

export async function updateTaskTypeApi(
  token: string,
  typeId: string,
  payload: {
    name?: string;
    description?: string;
    pricing_mode?: "hourly" | "fixed";
    hourly_rate?: number;
    fixed_fee?: number | null;
    default_billable?: boolean;
    color?: string;
  }
) {
  return apiFetch<any>(`/task-types/${typeId}`, {
    method: "PATCH",
    token,
    body: JSON.stringify(payload),
  });
}

export async function deleteTaskTypeApi(token: string, typeId: string) {
  return apiFetch<any>(`/task-types/${typeId}`, {
    method: "DELETE",
    token,
  });
}

export async function getMetricsSummaryApi(token: string, query?: string) {
  const q = query ? `?q=${encodeURIComponent(query)}` : "";
  return apiFetch<any>(`/metrics/summary${q}`, { token });
}

export async function getDailyReportApi(token: string, refDate?: string) {
  const q = refDate ? `?ref_date=${encodeURIComponent(refDate)}` : "";
  return apiFetch<any>(`/metrics/daily-report${q}`, { token });
}

export async function getPerformanceMetricsApi(
  token: string,
  period: "daily" | "weekly" | "monthly" = "monthly",
  refDate?: string
) {
  const params = new URLSearchParams({ period });
  if (refDate) params.set("ref_date", refDate);
  return apiFetch<any>(`/metrics/performance?${params.toString()}`, { token });
}

// ── Calculadora de Prazos CPC & Eventos de Agenda ──
export async function calculateDeadlineApi(token: string, startDate: string, days: number, isUrgent: boolean) {
  return apiFetch<any>("/agenda/calculate-deadline", {
    method: "POST",
    token,
    body: JSON.stringify({
      start_date: startDate,
      days: days,
      is_urgent: isUrgent,
    }),
  });
}

export async function getEventsApi(token: string) {
  return apiFetch<any[]>("/agenda/events", { token });
}

export async function createEventApi(
  token: string,
  payload: {
    title: string;
    description?: string;
    starts_at: string;
    ends_at?: string;
    owner_id?: string;
    client_id?: string;
    location?: string;
    is_deadline?: boolean;
    is_urgent_judicial?: boolean;
  }
) {
  return apiFetch<any>("/agenda/events", {
    method: "POST",
    token,
    body: JSON.stringify(payload),
  });
}

export async function updateEventApi(
  token: string,
  eventId: string,
  payload: {
    title?: string;
    description?: string;
    starts_at?: string;
    ends_at?: string;
    owner_id?: string;
    client_id?: string;
    location?: string;
    is_deadline?: boolean;
    is_urgent_judicial?: boolean;
  }
) {
  return apiFetch<any>(`/agenda/events/${eventId}`, {
    method: "PATCH",
    token,
    body: JSON.stringify(payload),
  });
}

export async function deleteEventApi(token: string, eventId: string) {
  return apiFetch<any>(`/agenda/events/${eventId}`, {
    method: "DELETE",
    token,
  });
}

// ── Notas de Honorários ──
export async function getFeeNotesApi(token: string, clientId?: string) {
  const q = clientId ? `?client_id=${encodeURIComponent(clientId)}` : "";
  return apiFetch<any[]>(`/fee-notes${q}`, { token });
}

export async function getUnbilledTasksApi(token: string, clientId: string) {
  return apiFetch<any[]>(`/fee-notes/unbilled-tasks?client_id=${clientId}`, { token });
}

export async function createFeeNoteDraftApi(
  token: string,
  payload: {
    note_id?: string;
    client_id: string;
    task_ids: string[];
    task_prices?: Record<string, number>;
    vat_rate?: number;
    withholding_rate?: number;
    notes?: string;
    meta?: Record<string, any>;
    lines?: Array<{
      task_id?: string;
      date?: string;
      description: string;
      lawyer_name?: string;
      hours_label?: string;
      duration_seconds?: number;
      documented_expenses?: number;
      undocumented_expenses?: number;
      amount: number;
    }>;
  }
) {
  return apiFetch<any>("/fee-notes/drafts", {
    method: "POST",
    token,
    body: JSON.stringify(payload),
  });
}

export async function updateFeeNoteApi(
  token: string,
  noteId: string,
  payload: {
    notes?: string;
    status?: string;
    vat_rate?: number;
    withholding_rate?: number;
    task_ids?: string[];
    task_prices?: Record<string, number>;
    meta?: Record<string, any>;
    lines?: Array<{
      task_id?: string;
      date?: string;
      description: string;
      lawyer_name?: string;
      hours_label?: string;
      duration_seconds?: number;
      documented_expenses?: number;
      undocumented_expenses?: number;
      amount: number;
    }>;
  }
) {
  return apiFetch<any>(`/fee-notes/${noteId}`, {
    method: "PATCH",
    token,
    body: JSON.stringify(payload),
  });
}

export async function deleteFeeNoteApi(
  token: string,
  noteId: string,
  releaseTasks: boolean = false
) {
  return apiFetch<any>(`/fee-notes/${noteId}?release_tasks=${releaseTasks}`, {
    method: "DELETE",
    token,
  });
}

export async function updateFeeNotePriceApi(
  token: string,
  noteId: string,
  taskId: string,
  amount: number
) {
  return apiFetch<any>(`/fee-notes/${noteId}/price-item`, {
    method: "PATCH",
    token,
    body: JSON.stringify({ task_id: taskId, amount }),
  });
}

export async function issueFeeNoteApi(token: string, noteId: string) {
  return apiFetch<any>(`/fee-notes/${noteId}/issue`, {
    method: "POST",
    token,
  });
}

export function getExcelExportUrl(feeNoteId: string, internal: boolean = false) {
  return `${API_BASE}/fee-notes/${feeNoteId}/export-excel?internal=${internal}`;
}

export async function downloadFeeNoteExcelApi(
  token: string,
  feeNoteId: string,
  internal: boolean = false,
  referenceCode?: string
): Promise<void> {
  const url = getExcelExportUrl(feeNoteId, internal);
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({}));
    throw new Error(errorBody.message || errorBody.detail || `Erro ao transferir Excel (${res.status})`);
  }

  const blob = await res.blob();
  const blobUrl = window.URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  const label = referenceCode || feeNoteId;
  anchor.download = `PCN_Nota_Honorarios_${label}${internal ? "_Interna" : ""}.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.URL.revokeObjectURL(blobUrl);
}

export async function clearDemoDataApi(token: string) {
  return apiFetch<{ status: string; message: string }>("/system/clear-demo-data", {
    method: "POST",
    token,
  });
}

// ── Gestão de Utilizadores (Portal Admin) ──
export async function getUsersApi(token: string) {
  return apiFetch<any[]>("/users", { token });
}

export async function createUserApi(
  token: string,
  payload: {
    name: string;
    email: string;
    role: string;
    password?: string;
  }
) {
  return apiFetch<any>("/users", {
    method: "POST",
    token,
    body: JSON.stringify(payload),
  });
}

export async function unlockUserApi(token: string, userId: string) {
  return apiFetch<any>(`/users/${userId}/unlock`, { method: "POST", token });
}

export async function resetUserMfaApi(token: string, userId: string) {
  return apiFetch<any>(`/users/${userId}/reset-mfa`, { method: "POST", token });
}

export async function resetUserPasswordApi(token: string, userId: string) {
  return apiFetch<{ temporary_password: string }>(`/users/${userId}/reset-password`, {
    method: "POST",
    token,
  });
}

export async function updateUserApi(
  token: string,
  userId: string,
  payload: {
    name?: string;
    email?: string;
    role?: string;
    is_active?: boolean;
    password?: string;
  }
) {
  return apiFetch<any>(`/users/${userId}`, {
    method: "PATCH",
    token,
    body: JSON.stringify(payload),
  });
}

export async function updateMyProfileApi(
  token: string,
  payload: {
    name?: string;
    email?: string;
    role?: string;
    password?: string;
  }
) {
  return apiFetch<any>("/users/me/profile", {
    method: "PATCH",
    token,
    body: JSON.stringify(payload),
  });
}

export async function deleteUserApi(token: string, userId: string) {
  return apiFetch<any>(`/users/${userId}`, {
    method: "DELETE",
    token,
  });
}

// ── Notificações em Tempo Real: Tarefas Redistribuídas + ACK ──

export async function getRedistributionNoticesApi(token: string) {
  return apiFetch<any[]>("/notifications/redistributions", { token });
}

export async function getRedistributedTaskIdsApi(token: string) {
  return apiFetch<string[]>("/notifications/redistributions/tasks", { token });
}

export async function createRedistributionNoticesApi(
  token: string,
  payload: {
    task_id: string;
    task_title: string;
    client_name: string;
    from_user_id: string;
    to_user_id: string;
  }
) {
  return apiFetch<any[]>("/notifications/redistributions", {
    method: "POST",
    token,
    body: JSON.stringify(payload),
  });
}

export async function ackRedistributionNoticeApi(token: string, noticeId: string) {
  return apiFetch<any>(`/notifications/redistributions/${noticeId}/ack`, {
    method: "POST",
    token,
  });
}

// ── Google Calendar iCal (.ics -> App) ──

export async function getGoogleIcsConfigApi(token: string) {
  return apiFetch<{
    configured: boolean;
    ics_url_masked?: string | null;
    updated_at?: string | null;
  }>("/agenda/google-ics/config", { token });
}

export async function updateGoogleIcsConfigApi(token: string, icsUrl: string) {
  return apiFetch<{
    configured: boolean;
    ics_url_masked?: string | null;
    updated_at?: string | null;
  }>("/agenda/google-ics/config", {
    method: "PUT",
    token,
    body: JSON.stringify({ ics_url: icsUrl }),
  });
}

export async function getGoogleIcsEventsApi(token: string, forceRefresh = false) {
  return apiFetch<{
    configured: boolean;
    synced_at: string;
    error?: string | null;
    events: Array<{
      uid: string;
      title: string;
      subtitle?: string | null;
      date: string;
      time: string;
      type: string;
    }>;
  }>(`/agenda/google-ics/events?force_refresh=${forceRefresh ? "true" : "false"}`, {
    token,
  });
}




