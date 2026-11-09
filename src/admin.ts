import { listRecentJobRuns, JobRun } from "./scheduler/jobRuns";
import { retentionLabel } from "./activity/retention";
import { freshDatabaseText, getVolumeStatus, needsVolumeAlert, volumeInfoText, volumeWarningText, type VolumeCheck } from "./storage/volumeCheck";
import { getMessageCountsSince, getMessageStats, renderMessageAverageCell, sinceNotice } from "./activity/messageCounts";
import { listRecentDowntimes } from "./scheduler/heartbeat";
import { Router, Request, Response, NextFunction } from "express";
import { timingSafeEqual } from "crypto";
import { getRecentActivity, getPendingReminders, getRecentBlockedAttempts } from "./activity/service";
import { listAllowedNumbers, allowNumber, revokeNumber } from "./access/allowlist";
import { isNumberBlocked, blockNumber, unblockNumber, listBlockedNumbers } from "./access/blocklist";
import { normalizeBrazilPhone } from "./dashboard/utils";
import { config } from "./config";
import { createSession, getSession, destroySession, ADMIN_SESSION_TTL_MS } from "./auth/session";
import { isLoginLocked, recordFailedLogin, recordSuccessfulLogin } from "./auth/loginGuard";
import { listDashboardAccounts, deleteDashboardAccount } from "./dashboard/accounts";
import { maybeSendNewPassword } from "./dashboard/auth";
import { sendText } from "./whatsapp/client";
import { previousWeekRange, buildExpenseReportText } from "./expenses/reportText";
import { PAGE_SIZES, paginate } from "./dashboard/utils";
import { destroyDashboardSessionsForPhone } from "./auth/session";
import { listClientBilling, setClientBillingInfo, recordClientPayment, getPaidMonthsForClient, PLAN_PRICES, BillingPlan } from "./billing/service";
import { getNoExpenseReminderDays, getNoExpenseReminderStatuses, noExpenseStatusLabel, setNoExpenseReminderDays } from "./expenses/service";
import { spDateString } from "./timeSP";
import { registerSprintRoutes } from "./adminSprints";

export const adminRouter = Router();

export const ADMIN_SESSION_COOKIE = "organizai_admin_session";

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  // comprimentos diferentes vazariam informacao pelo tempo de resposta se so
  // chamassemos timingSafeEqual (que exige buffers do mesmo tamanho) -- aqui
  // preenchemos o menor com Buffer.alloc do mesmo tamanho do maior, entao a
  // comparacao sempre roda no mesmo "shape" independente do que foi digitado.
  const length = Math.max(bufA.length, bufB.length, 1);
  const paddedA = Buffer.alloc(length);
  const paddedB = Buffer.alloc(length);
  bufA.copy(paddedA);
  bufB.copy(paddedB);
  return timingSafeEqual(paddedA, paddedB) && bufA.length === bufB.length;
}

function adminCookieOptions(req: Request) {
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
  return { httpOnly: true, secure: isHttps, sameSite: "lax" as const, maxAge: ADMIN_SESSION_TTL_MS };
}

function renderAdminLoginPage(error?: string): string {
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Admin — Organizaí</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 360px; margin: 96px auto; padding: 0 16px; color: #222; }
  h1 { font-size: 1.3rem; }
  form { border: 1px solid #ddd; border-radius: 10px; padding: 20px; margin-top: 16px; }
  label { display: block; font-size: 0.85rem; color: #555; margin: 12px 0 4px; }
  label:first-child { margin-top: 0; }
  input { width: 100%; padding: 10px 12px; border-radius: 6px; border: 1px solid #ccc; font-size: 1rem; box-sizing: border-box; }
  button { margin-top: 14px; width: 100%; padding: 10px 14px; border-radius: 6px; border: none; background: #222; color: #fff; font-size: 0.95rem; cursor: pointer; }
  p.error { color: #c0392b; font-size: 0.85rem; }
</style></head>
<body>
<h1>Admin</h1>
${error ? `<p class="error">${error}</p>` : ""}
<form method="post" action="/admin/login">
  <label for="username">Usuário</label>
  <input name="username" id="username" autocomplete="off" autofocus required>
  <label for="password">Senha</label>
  <input name="password" id="password" type="password" required>
  <button type="submit">Entrar</button>
</form>
</body></html>`;
}

adminRouter.post("/admin/login", (req, res) => {
  // prefixo "admin:" pra nao compartilhar contador com o login do dashboard
  // (mesmo IP, credenciais completamente diferentes -- um brute-force ali nao
  // devia travar o outro, ver src/dashboard/auth.ts).
  const key = `admin:${req.ip ?? "unknown"}`;
  if (isLoginLocked(key)) {
    res.status(429).send(renderAdminLoginPage("Muitas tentativas erradas. Tenta de novo em alguns minutos."));
    return;
  }
  const username = String(req.body.username || "");
  const password = String(req.body.password || "");
  const ok = timingSafeStringEqual(username, config.admin.username) && timingSafeStringEqual(password, config.admin.password);
  if (!ok) {
    recordFailedLogin(key);
    res.status(401).send(renderAdminLoginPage("Usuário ou senha incorretos."));
    return;
  }
  recordSuccessfulLogin(key);
  const token = createSession({ type: "admin" }, ADMIN_SESSION_TTL_MS);
  res.cookie(ADMIN_SESSION_COOKIE, token, adminCookieOptions(req));
  res.redirect("/admin");
});

adminRouter.post("/admin/logout", (req, res) => {
  destroySession(req.cookies?.[ADMIN_SESSION_COOKIE]);
  res.clearCookie(ADMIN_SESSION_COOKIE);
  res.redirect("/admin");
});

function requireAdminSession(req: Request, res: Response, next: NextFunction) {
  const session = getSession(req.cookies?.[ADMIN_SESSION_COOKIE]);
  if (!session || session.type !== "admin") {
    res.send(renderAdminLoginPage());
    return;
  }
  next();
}

// IMPORTANTE: com path -- adminRouter e montado na raiz do app (nao com um
// prefixo "/admin"), entao um .use(fn) SEM path aqui interceptaria QUALQUER
// rota que passasse por esse router (ex: /dashboard), nao so as de admin.
adminRouter.use("/admin", requireAdminSession);
registerSprintRoutes(adminRouter);

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

// so string, sem Date: "2026-08-25" vira meia-noite UTC no construtor Date, que
// reprojetado pro fuso de Sao Paulo mostraria o dia anterior -- mesma cilada ja
// documentada em router.ts/dashboard. Usado pra data-calendario pura (vencimento,
// ultimo pagamento), nunca pra timestamp com hora.
function formatDateOnly(value: string): string {
  const [year, month, day] = value.slice(0, 10).split("-");
  return `${day}/${month}/${year}`;
}

// Card 22 (RN16): aviso vermelho fixo no topo quando o banco nao esta em volume persistente; linha discreta quando esta tudo certo
export function renderVolumeBanner(check: VolumeCheck | null): string {
  if (!check) return "";
  const parts: string[] = [];
  if (needsVolumeAlert(check)) {
    parts.push(`<p class="warn" style="background:#fdecea;border-color:#e57373;color:#b71c1c"><strong>${escapeHtml(volumeWarningText(check))}</strong><br><span style="font-size:0.85em">${escapeHtml(check.detail)}</span></p>`);
  } else {
    const info = volumeInfoText(check);
    if (info) parts.push(`<p style="color:var(--muted);font-size:0.8rem;margin:0.25rem 0">${escapeHtml(info)}</p>`);
  }
  const fresh = freshDatabaseText(check);
  if (fresh) parts.push(`<p class="warn">${escapeHtml(fresh)}</p>`);
  return parts.join("");
}

// Card 19: rotinas agendadas -- nome legivel, status e tabela das ultimas execucoes + periodos fora do ar
const JOB_LABEL: Record<string, string> = {
  gastos_fixos: "Gastos fixos (7h)",
  alertas_conta: "Alertas de conta (8h)",
  relatorio_semanal: "Relatório semanal (9h)",
  relatorio_mensal: "Relatório mensal (18h)",
  fatura_cartao: "Fatura do cartão (21h, no fechamento)",
  fatura_vencimento: "Vencimento da fatura (9h)",
  limpeza_log: "Limpeza do log de atividade (3h)",
};
const JOB_STATUS_LABEL: Record<string, string> = { done: "concluída", running: "em andamento", failed: "falhou", missed: "perdida" };

export function renderSchedulerSection(runs: JobRun[], downtimes: { summary: string; created_at: string }[], retentionDays: number = config.activityLogRetentionDays): string {
  const runRows = runs
    .map(
      (r) =>
        `<tr><td>${escapeHtml(JOB_LABEL[r.job] ?? r.job)}</td><td>${formatDateOnly(r.run_date)}</td><td>${r.started_at ? formatDate(r.started_at) : "—"}</td><td>${r.finished_at ? formatDate(r.finished_at) : "—"}</td><td>${escapeHtml(JOB_STATUS_LABEL[r.status] ?? r.status)}</td><td>${r.items}</td><td>${r.attempts}</td></tr>`
    )
    .join("");
  const downtimeRows = downtimes.map((d) => `<tr><td>${formatDate(d.created_at)}</td><td>${escapeHtml(d.summary)}</td></tr>`).join("");
  return `<h2>Rotinas agendadas (últimas ${runs.length})</h2>
${runs.length ? `<table><tr><th>Rotina</th><th>Dia</th><th>Início</th><th>Fim</th><th>Status</th><th>Itens</th><th>Tentativas</th></tr>${runRows}</table>` : `<p class="empty">Nenhuma rotina executada ainda.</p>`}
<p class="warn">Log de atividade guardado por: ${escapeHtml(retentionLabel(retentionDays))}. A limpeza roda todo dia às 3h (variável ACTIVITY_LOG_RETENTION_DAYS).</p>
<h3>Fora do ar</h3>
${downtimes.length ? `<table><tr><th>Registrado em</th><th>Período</th></tr>${downtimeRows}</table>` : `<p class="empty">Nenhuma queda registrada.</p>`}`;
}

const MONTH_NAMES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

// 0=domingo .. 6=sabado, igual spDayOfWeek()
const DAY_NAMES = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

// "2026-09" -> "setembro/2026"
function formatYearMonth(value: string): string {
  const [year, month] = value.split("-").map(Number);
  return `${MONTH_NAMES[month - 1]}/${year}`;
}

// Paginacao achado da auditoria ("/admin sem paginação: atividade recente e
// tentativas bloqueadas mostram sempre os últimos 50"). Reaproveita PAGE_SIZES
// e paginate() do dashboard, mas com nomes de parametro PREFIXADOS (ex:
// "activity_page") -- as duas listas ficam na MESMA pagina, entao paginar uma
// nao pode resetar a outra, e cada form de paginacao carrega o estado atual
// da OUTRA lista como campo escondido pra preservar ao trocar de pagina.
function parsePrefixedPagination(query: Record<string, unknown>, prefix: string): { page: number; perPage: number } {
  const rawPerPage = Number(query[`${prefix}_per_page`]);
  const perPage = PAGE_SIZES.includes(rawPerPage) ? rawPerPage : 10;
  const rawPage = Number(query[`${prefix}_page`]);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  return { page, perPage };
}

function renderAdminPagination(opts: { prefix: string; page: number; perPage: number; total: number; preserve: Record<string, string> }): string {
  if (opts.total <= 10) return "";
  const totalPages = Math.max(1, Math.ceil(opts.total / opts.perPage));
  const page = Math.min(Math.max(1, opts.page), totalPages);
  const linkFor = (p: number) =>
    `/admin?${new URLSearchParams({ ...opts.preserve, [`${opts.prefix}_page`]: String(p), [`${opts.prefix}_per_page`]: String(opts.perPage) })}#${opts.prefix}`;
  const hiddenInputs = Object.entries(opts.preserve)
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join("");
  const sizeOptions = PAGE_SIZES.map((n) => `<option value="${n}" ${n === opts.perPage ? "selected" : ""}>${n}</option>`).join("");

  return `
  <div style="display:flex;align-items:center;gap:12px;margin-top:8px;font-size:0.85rem;color:#555;flex-wrap:wrap">
    <form method="get" action="/admin#${opts.prefix}" class="inline" style="display:inline-flex;align-items:center;gap:6px">
      ${hiddenInputs}
      <input type="hidden" name="${opts.prefix}_page" value="1">
      <label for="${opts.prefix}_per_page">Mostrar</label>
      <select name="${opts.prefix}_per_page" id="${opts.prefix}_per_page" onchange="this.form.submit()">${sizeOptions}</select>
      <span>por página</span>
    </form>
    <span>
      ${page <= 1 ? `<span style="opacity:.4">‹ Anterior</span>` : `<a href="${linkFor(page - 1)}">‹ Anterior</a>`}
      &nbsp;·&nbsp;Página ${page} de ${totalPages} (${opts.total})&nbsp;·&nbsp;
      ${page >= totalPages ? `<span style="opacity:.4">Próxima ›</span>` : `<a href="${linkFor(page + 1)}">Próxima ›</a>`}
    </span>
  </div>`;
}

const TYPE_LABEL: Record<string, string> = {
  expense: "💰 Gasto",
  event: "📅 Evento",
  delete_event: "🗑️ Evento cancelado",
  edit_event: "✏️ Evento remarcado",
  event_reminder_skipped: "🔕 Aviso de evento ignorado",
  edit_reminder: "✏️ Lembrete remarcado",
  report: "📅 Agenda consultada",
  downtime: "🔌 Servidor fora do ar",
  no_expense_reminder: "🔕 Aviso de gasto pendente pausado",
  job_missed: "⏭️ Rotina perdida",
  correct_category: "✏️ Categoria corrigida",
  set_default_payment: "💳 Pagamento padrão",
  set_card_closing: "💳 Fechamento do cartão",
  remove_card_closing: "💳 Fechamento do cartão removido",
  set_card_due: "📆 Vencimento do cartão",
  remove_card_due: "📆 Vencimento do cartão removido",
  card_invoice_due: "📆 Lembrete da fatura",
  card_invoice: "🧾 Fatura consultada",
  card_limit: "💳 Limite consultado",
  card_forecast: "🔮 Próximas faturas consultadas",
  card_invoice_paid: "✅ Fatura marcada como paga",
  expense_report: "💰 Resumo de gastos",
  set_report_day: "📆 Dia do relatório",
  set_budget: "🎯 Orçamento definido",
  remove_budget: "🎯 Orçamento removido",
  list_budgets: "📋 Lista de orçamentos",
  list_categories: "🏷️ Lista de categorias",
  create_category: "🏷️ Categoria criada",
  bulk_recategorize: "🏷️ Recategorização em lote",
  merge_categories: "🏷️ Categorias unidas",
  delete_category: "🏷️ Categoria apagada",
  welcome: "👋 Boas-vindas (número novo)",
  help: "🤖 Explicou funcionalidades",
  list_expenses: "🧾 Lista de gastos",
  total_last_list: "💰 Total da lista",
  edit_expense: "✏️ Gasto editado",
  reminder: "⏰ Lembrete",
  undo: "↩️ Desfeito",
  set_recurring_expense: "🔁 Gasto fixo cadastrado",
  list_recurring_expenses: "🔁 Lista de gastos fixos",
  remove_recurring_expense: "🔁 Gasto fixo removido",
  recurring_expense: "🔁 Gasto fixo lançado",
  income: "💵 Entrada",
  income_report: "💵 Resumo de entradas",
  pending_expired: "⌛ Confirmação expirada",
  recurrence_flow: "🔁 Cadastro de gasto fixo/alerta (passo)",
  pending_replaced: "🔄 Confirmação trocada por pedido novo",
  pending_not_understood: "❔ Resposta não entendida (confirmação mantida)",
  snooze_reminder: "⏰ Lembrete adiado",
  list_reminders: "⏰ Lista de lembretes",
  list_incomes: "💵 Lista de entradas",
  edit_income: "✏️ Entrada editada",
  delete_income: "🗑️ Entrada apagada",
  balance: "📊 Saldo consultado",
  unknown: "❓ Não entendido",
  error: "⚠️ Erro",
  delete_expense: "🗑️ Gasto apagado",
  cancel: "✋ Pendência cancelada",
  set_bill_alert: "📌 Alerta de conta criado",
  list_bill_alerts: "📌 Lista de alertas de conta",
  remove_bill_alert: "📌 Alerta de conta removido",
  edit_bill_alert: "📌 Alerta de conta editado",
  bill_alert: "📌 Alerta de conta",
  blocked: "🚫 Bloqueado (número não autorizado)",
};

adminRouter.get("/admin", (req, res) => {
  // busca um lote generoso (nao so os ultimos 50) e pagina em memoria, mesmo
  // padrao ja usado nas listas do dashboard -- as duas secoes tem paginacao
  // INDEPENDENTE (parametros prefixados), ja que ficam na mesma pagina.
  const activityPagination = parsePrefixedPagination(req.query, "activity");
  const blockedPagination = parsePrefixedPagination(req.query, "blocked");

  const allActivity = getRecentActivity(500);
  const activity = paginate(allActivity, activityPagination.page, activityPagination.perPage);
  const pendingReminders = getPendingReminders(50);
  const allowed = listAllowedNumbers();
  const allowedSet = new Set(allowed.map((a) => a.from_number));
  const messageStats = getMessageStats();
  const messageSince = getMessageCountsSince();
  const noExpenseStatuses = getNoExpenseReminderStatuses();
  const billingByNumber = new Map(listClientBilling().map((b) => [b.from_number, b]));
  const today = spDateString();
  const noExpenseReminderDays = new Set(getNoExpenseReminderDays());
  const noExpenseReminderDayCheckboxes = DAY_NAMES.map(
    (name, idx) =>
      `<label style="margin-right:12px"><input type="checkbox" name="days" value="${idx}" ${noExpenseReminderDays.has(idx) ? "checked" : ""}> ${name}</label>`
  ).join("");
  const blockedNumbers = listBlockedNumbers();
  const blockedSet = new Set(blockedNumbers.map((b) => b.from_number));
  const allBlockedAttempts = getRecentBlockedAttempts(500).filter((b) => !allowedSet.has(b.from_number) && !blockedSet.has(b.from_number));
  const blockedAttempts = paginate(allBlockedAttempts, blockedPagination.page, blockedPagination.perPage);
  const dashboardAccounts = listDashboardAccounts();

  const activityRows = activity
    .map(
      (a) =>
        `<tr><td>${formatDate(a.created_at)}</td><td>${TYPE_LABEL[a.type] ?? a.type}</td><td>${escapeHtml(a.from_number)}</td><td>${escapeHtml(a.summary)}</td></tr>`
    )
    .join("");

  const reminderRows = pendingReminders
    .map((r) => `<tr><td>${formatDate(r.due_at)}</td><td>${escapeHtml(r.to_number)}</td><td>${escapeHtml(r.message)}</td></tr>`)
    .join("");

  const allowedRows = allowed
    .map(
      (a) => `
      <tr>
        <td>${escapeHtml(a.from_number)}</td>
        <td>${escapeHtml(a.note ?? "—")}</td>
        <td>${formatDate(a.added_at)}</td>
        <td>${renderMessageAverageCell(messageStats.get(a.from_number), messageSince, today)}</td>
        <td>${escapeHtml(noExpenseStatusLabel(noExpenseStatuses.get(a.from_number)))}</td>
        <td>
          <form class="inline" method="post" action="/admin/allowlist/remove" onsubmit="return confirm('Bloquear esse número de novo?')">
            <input type="hidden" name="from_number" value="${escapeHtml(a.from_number)}">
            <button type="submit" class="link-btn danger">Remover</button>
          </form>
        </td>
      </tr>`
    )
    .join("");

  // status e sempre CALCULADO (nunca guardado): compara next_due_date com
  // hoje, na hora de mostrar -- assim nao tem como ficar dessincronizado.
  const PLAN_LABEL: Record<BillingPlan, string> = { mensal: "Mensal", anual: "Anual" };
  const clientRows = allowed
    .map((a) => {
      const b = billingByNumber.get(a.from_number);
      const fee = b?.monthly_fee ?? null;
      const dueDate = b?.next_due_date ?? null;
      const status = !dueDate
        ? `<span class="tag" style="background:var(--border);color:var(--muted)">Sem cobrança</span>`
        : dueDate < today
          ? `<span class="tag" style="background:#f0576b26;color:#c0392b">Atrasado</span>`
          : `<span class="tag" style="background:#34d39926;color:#1f8a5f">Em dia</span>`;
      const planLabel = b?.plan ? ` <span style="color:#999">(${PLAN_LABEL[b.plan]})</span>` : "";
      const paidMonths = getPaidMonthsForClient(a.from_number);
      const monthsHistory = paidMonths.length
        ? `<details><summary style="cursor:pointer;color:var(--muted)">${paidMonths.length} mês(es) pago(s)</summary>
            <div style="margin-top:4px">${paidMonths.map((m) => formatYearMonth(m)).join(", ")}</div>
          </details>`
        : `<span style="color:var(--muted)">Nenhum pagamento ainda</span>`;
      return `
      <tr>
        <td>${escapeHtml(a.from_number)}${a.note ? ` <span style="color:#999">(${escapeHtml(a.note)})</span>` : ""}</td>
        <td class="cell-form">
          <form class="inline" method="post" action="/admin/clients/billing">
            <input type="hidden" name="from_number" value="${escapeHtml(a.from_number)}">
            <input type="number" step="0.01" min="0" name="monthly_fee" placeholder="Valor" value="${fee ?? ""}" style="width:90px">
            <input type="date" name="next_due_date" value="${dueDate ?? ""}" style="width:145px">
            <button type="submit" class="link-btn">Salvar</button>
          </form>
        </td>
        <td>${status}${planLabel}</td>
        <td>${b?.last_payment_date ? formatDateOnly(b.last_payment_date) : "—"}</td>
        <td>${monthsHistory}</td>
        <td class="row-actions">
          <form class="inline" method="post" action="/admin/clients/mark-paid">
            <input type="hidden" name="from_number" value="${escapeHtml(a.from_number)}">
            <input type="hidden" name="plan" value="mensal">
            <button type="submit" class="link-btn">Pago mensal (R$${PLAN_PRICES.mensal.toFixed(2)})</button>
          </form>
          <form class="inline" method="post" action="/admin/clients/mark-paid">
            <input type="hidden" name="from_number" value="${escapeHtml(a.from_number)}">
            <input type="hidden" name="plan" value="anual">
            <button type="submit" class="link-btn">Pago anual (R$${PLAN_PRICES.anual.toFixed(2)})</button>
          </form>
          <form class="inline" method="post" action="/admin/allowlist/remove" onsubmit="return confirm('Revogar o acesso desse cliente? Ele para de receber resposta do assistente.')">
            <input type="hidden" name="from_number" value="${escapeHtml(a.from_number)}">
            <button type="submit" class="link-btn danger">Revogar acesso</button>
          </form>
        </td>
      </tr>`;
    })
    .join("");

  const blockedRows = blockedAttempts
    .map(
      (b) => `
      <tr>
        <td>${formatDate(b.created_at)}</td>
        <td>${escapeHtml(b.from_number)}</td>
        <td>${escapeHtml(b.summary)}</td>
        <td>
          <form class="inline" method="post" action="/admin/allowlist/add">
            <input type="hidden" name="from_number" value="${escapeHtml(b.from_number)}">
            <input type="hidden" name="raw" value="1">
            <button type="submit" class="link-btn">Aprovar</button>
          </form>
          <form class="inline" method="post" action="/admin/blocklist/add" onsubmit="return confirm('Bloquear esse número pra sempre? Ele nunca mais recebe nada do assistente.')">
            <input type="hidden" name="from_number" value="${escapeHtml(b.from_number)}">
            <input type="hidden" name="raw" value="1">
            <button type="submit" class="link-btn danger">Bloquear</button>
          </form>
        </td>
      </tr>`
    )
    .join("");

  const blockedNumberRows = blockedNumbers
    .map(
      (b) => `
      <tr>
        <td>${escapeHtml(b.from_number)}</td>
        <td>${escapeHtml(b.note ?? "—")}</td>
        <td>${formatDate(b.blocked_at)}</td>
        <td>
          <form class="inline" method="post" action="/admin/blocklist/remove" onsubmit="return confirm('Desbloquear esse número? Ele volta pra \\'não autorizado\\' (precisa ser aprovado de novo).')">
            <input type="hidden" name="from_number" value="${escapeHtml(b.from_number)}">
            <button type="submit" class="link-btn">Desbloquear</button>
          </form>
        </td>
      </tr>`
    )
    .join("");

  const dashboardAccountRows = dashboardAccounts
    .map(
      (a) => `
      <tr>
        <td>${escapeHtml(a.phone_number)}</td>
        <td>${formatDate(a.created_at)}</td>
        <td>${a.last_password_sent_at ? formatDate(a.last_password_sent_at) : "—"}</td>
        <td>
          <form class="inline" method="post" action="/admin/dashboard-accounts/reset" onsubmit="return confirm('Gerar e mandar uma senha nova pro WhatsApp desse número?')">
            <input type="hidden" name="phone_number" value="${escapeHtml(a.phone_number)}">
            <button type="submit" class="link-btn">Redefinir senha</button>
          </form>
          <form class="inline" method="post" action="/admin/dashboard-accounts/revoke" onsubmit="return confirm('Tirar o acesso desse número ao painel? Ele continua podendo falar com o assistente pelo WhatsApp normalmente -- so o login do painel para de funcionar, ate pedir senha de novo.')">
            <input type="hidden" name="phone_number" value="${escapeHtml(a.phone_number)}">
            <button type="submit" class="link-btn danger">Tirar acesso</button>
          </form>
        </td>
      </tr>`
    )
    .join("");

  res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>Assistente Pessoal — Admin</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 900px; margin: 40px auto; padding: 0 16px; color: #222; }
  h1 { font-size: 1.4rem; }
  h2 { font-size: 1.1rem; margin-top: 2.5rem; }
  table { width: 100%; border-collapse: collapse; margin-top: 0.5rem; }
  th, td { text-align: left; padding: 8px; border-bottom: 1px solid #e5e5e5; font-size: 0.9rem; }
  th { color: #666; font-weight: 600; }
  .empty { color: #999; padding: 12px 0; }
  .inline { display: inline; margin: 0; }
  .link-btn { background: none; border: 1px solid #ccc; border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 0.85rem; }
  .link-btn.danger { border-color: #e08080; color: #c0392b; }
  .add-form { display: flex; gap: 8px; margin-top: 0.75rem; flex-wrap: wrap; }
  .add-form input { padding: 6px 8px; border: 1px solid #ccc; border-radius: 6px; font-size: 0.9rem; }
  .add-form button { padding: 6px 12px; border-radius: 6px; border: 1px solid #333; background: #222; color: #fff; cursor: pointer; }
  .warn { background: #fff4e5; border: 1px solid #f0c987; border-radius: 8px; padding: 10px 14px; font-size: 0.88rem; margin-top: 0.5rem; }
</style>
</head>
<body>
<form class="inline" method="post" action="/admin/logout" style="float:right"><button type="submit" class="link-btn">Sair</button></form>
<h1>Assistente Pessoal</h1>
${renderVolumeBanner(getVolumeStatus())}
<p><a href="/admin/sprints">📋 Sprints (Kanban)</a></p>

<h2>Clientes e cobrança (${allowed.length})</h2>
<p class="warn">Controle manual por enquanto (sem integração com gateway de pagamento). Planos fixos: mensal R$${PLAN_PRICES.mensal.toFixed(2)} ou anual R$${PLAN_PRICES.anual.toFixed(2)}. Marcar um pagamento reinicia o vencimento a partir de hoje (mensal +1 mês, anual +12 meses) e fica guardado no histórico de meses pagos. "Revogar acesso" tira o cliente da lista de autorizados na hora — ele para de receber resposta do assistente até ser liberado de novo.</p>
${allowed.length ? `<table><tr><th>Número</th><th>Mensalidade / Vencimento</th><th>Status</th><th>Último pagamento</th><th>Meses pagos</th><th></th></tr>${clientRows}</table>` : `<p class="empty">Nenhum cliente autorizado ainda.</p>`}
<form class="add-form" method="post" action="/admin/allowlist/add">
  <input type="text" name="from_number" placeholder="Ex: 5561999210718" required>
  <input type="text" name="note" placeholder="Nome/nota (opcional)">
  <button type="submit">+ Novo cliente (conceder acesso)</button>
</form>

<h2>Contas do painel (${dashboardAccounts.length})</h2>
<p class="warn">Senha sempre gerada pelo sistema e mandada por WhatsApp — nunca digitada aqui. "Redefinir senha" manda uma nova na hora, sem esperar o limite de 1h que vale pro autoatendimento.</p>
${dashboardAccounts.length ? `<table><tr><th>Número</th><th>Criada em</th><th>Última senha enviada</th><th></th></tr>${dashboardAccountRows}</table>` : `<p class="empty">Nenhuma conta criada ainda.</p>`}
<form class="add-form" method="post" action="/admin/dashboard-accounts/reset">
  <input type="text" name="phone_number" placeholder="Ex: 5561999210718" required>
  <button type="submit">Mandar senha</button>
</form>

<h2>Números autorizados (${allowed.length})</h2>
<p class="warn">Só quem está nessa lista recebe resposta do assistente. Qualquer outro número é ignorado em silêncio (nada é respondido) — isso evita o bot ficar respondendo sem parar pra outro bot.</p>
${allowed.length ? `<p class="warn">${escapeHtml(sinceNotice(messageSince))}</p><table><tr><th>Número</th><th>Nota</th><th>Autorizado em</th><th title="${escapeHtml(sinceNotice(messageSince))} Mensagens do cliente + respostas e avisos do bot; com menos de 30 dias de contagem mostro o total e o período.">Média de mensagens/mês</th><th title="Aviso &quot;você não registrou nenhum gasto&quot;: pausa sozinho depois de 2 avisos sem nenhum gasto ou entrada do cliente e volta quando ele registrar algo.">Aviso de gasto pendente</th><th></th></tr>${allowedRows}</table>` : `<p class="empty">Nenhum número autorizado ainda.</p>`}
<form class="add-form" method="post" action="/admin/allowlist/add">
  <input type="text" name="from_number" placeholder="Ex: 5561999210718" required>
  <input type="text" name="note" placeholder="Nota (opcional)">
  <button type="submit">+ Autorizar número</button>
</form>

<h2>Números bloqueados (${blockedNumbers.length})</h2>
<p class="warn">Número bloqueado nunca recebe NADA do assistente: nem resposta, nem lembrete, relatório ou qualquer outra automação. As mensagens dele são ignoradas em silêncio. O bloqueio vale mais que a autorização (bloquear também tira da lista de autorizados); desbloquear não autoriza de volta.</p>
${blockedNumbers.length ? `<table><tr><th>Número</th><th>Nota</th><th>Bloqueado em</th><th></th></tr>${blockedNumberRows}</table>` : `<p class="empty">Nenhum número bloqueado.</p>`}
<form class="add-form" method="post" action="/admin/blocklist/add">
  <input type="text" name="from_number" placeholder="Ex: 5561999210718" required>
  <input type="text" name="note" placeholder="Motivo/nota (opcional)">
  <button type="submit" class="link-btn danger">Bloquear número</button>
</form>

<h2>Testar relatório semanal</h2>
<p class="warn">Manda o relatório da semana passada pra um número, agora, só pra conferir como fica — não é o envio automático de sexta.</p>
<form class="add-form" method="post" action="/admin/send-test-report">
  <input type="text" name="phone_number" placeholder="Ex: 5561999210718" required>
  <button type="submit">Mandar relatório de teste</button>
</form>

<h2>Aviso de gasto pendente — dias da semana</h2>
<p class="warn">Em quais dias o aviso automático ("você não registrou nada hoje") pode ser enviado, pra todo mundo. Fora desses dias, ninguém recebe esse aviso, mesmo que esteja ativado e no horário configurado. Isso não muda o horário nem liga/desliga por número — cada cliente continua controlando isso pelo WhatsApp ou pelo painel dele.</p>
<form method="post" action="/admin/no-expense-reminder-days">
  ${noExpenseReminderDayCheckboxes}
  <button type="submit" class="link-btn" style="margin-left:8px">Salvar</button>
</form>

<h2 id="blocked">Tentativas bloqueadas recentemente (${allBlockedAttempts.length})</h2>
${allBlockedAttempts.length ? `<table><tr><th>Quando</th><th>Número</th><th>Mensagem</th><th></th></tr>${blockedRows}</table>` : `<p class="empty">Nenhuma tentativa bloqueada recentemente.</p>`}
${renderAdminPagination({
  prefix: "blocked",
  page: blockedPagination.page,
  perPage: blockedPagination.perPage,
  total: allBlockedAttempts.length,
  preserve: { activity_page: String(activityPagination.page), activity_per_page: String(activityPagination.perPage) },
})}

<h2>Lembretes pendentes (${pendingReminders.length})</h2>
${pendingReminders.length ? `<table><tr><th>Quando</th><th>Para</th><th>Mensagem</th></tr>${reminderRows}</table>` : `<p class="empty">Nenhum lembrete pendente.</p>`}

${renderSchedulerSection(listRecentJobRuns(30), listRecentDowntimes(10))}

<h2 id="activity">Atividade recente (${allActivity.length})</h2>
${allActivity.length ? `<table><tr><th>Quando</th><th>Tipo</th><th>De</th><th>Resumo</th></tr>${activityRows}</table>` : `<p class="empty">Nenhuma atividade registrada ainda.</p>`}
${renderAdminPagination({
  prefix: "activity",
  page: activityPagination.page,
  perPage: activityPagination.perPage,
  total: allActivity.length,
  preserve: { blocked_page: String(blockedPagination.page), blocked_per_page: String(blockedPagination.perPage) },
})}

</body>
</html>`);
});

adminRouter.post("/admin/allowlist/add", (req, res) => {
  // "Aprovar" num bloqueado recente manda raw=1: o from_number ja e EXATAMENTE o
  // que veio do WhatsApp (mesmo formato salvo em toda mensagem futura desse
  // numero) -- normalizar aqui poderia corromper um numero que legitimamente tem
  // 13 digitos, fazendo ele nunca mais bater com as mensagens reais desse contato.
  // Ja o formulario de digitar a mao pode vir com o "9" extra que o BR costuma
  // escrever, entao so nesse caso normaliza igual o dashboard faz.
  const raw = req.body.raw === "1";
  const fromNumber = raw
    ? String(req.body.from_number || "").replace(/\D/g, "")
    : normalizeBrazilPhone(String(req.body.from_number || ""));
  // numero bloqueado nao pode ser autorizado por aqui -- precisa desbloquear antes
  if (fromNumber && !isNumberBlocked(fromNumber)) allowNumber(fromNumber, req.body.note ? String(req.body.note).trim() : undefined);
  res.redirect("/admin");
});

adminRouter.post("/admin/blocklist/add", (req, res) => {
  const raw = req.body.raw === "1";
  const fromNumber = raw
    ? String(req.body.from_number || "").replace(/\D/g, "")
    : normalizeBrazilPhone(String(req.body.from_number || ""));
  if (fromNumber) blockNumber(fromNumber, req.body.note ? String(req.body.note).trim() : undefined);
  res.redirect("/admin");
});

adminRouter.post("/admin/blocklist/remove", (req, res) => {
  const fromNumber = String(req.body.from_number || "");
  if (fromNumber) unblockNumber(fromNumber);
  res.redirect("/admin");
});

adminRouter.post("/admin/allowlist/remove", (req, res) => {
  const fromNumber = String(req.body.from_number || "");
  if (fromNumber) revokeNumber(fromNumber);
  res.redirect("/admin");
});

adminRouter.post("/admin/clients/billing", (req, res) => {
  const fromNumber = String(req.body.from_number || "");
  if (fromNumber) {
    const rawFee = String(req.body.monthly_fee ?? "").trim().replace(",", ".");
    const fee = rawFee === "" ? null : Number(rawFee);
    const monthlyFee = fee !== null && Number.isFinite(fee) && fee > 0 ? fee : null;
    const rawDate = String(req.body.next_due_date ?? "").trim();
    const nextDueDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
    setClientBillingInfo(fromNumber, { monthlyFee, nextDueDate });
  }
  res.redirect("/admin");
});

adminRouter.post("/admin/clients/mark-paid", (req, res) => {
  const fromNumber = String(req.body.from_number || "");
  const plan = req.body.plan === "anual" ? "anual" : req.body.plan === "mensal" ? "mensal" : null;
  if (fromNumber && plan) recordClientPayment(fromNumber, plan);
  res.redirect("/admin");
});

adminRouter.post("/admin/dashboard-accounts/reset", async (req, res) => {
  const phoneNumber = String(req.body.phone_number || "");
  if (phoneNumber) await maybeSendNewPassword(phoneNumber, { bypassCooldown: true });
  res.redirect("/admin");
});

// util pra ver como o relatorio semanal fica formatado de verdade, sem
// esperar sexta-feira -- manda o relatorio da semana passada pro numero pedido.
adminRouter.post("/admin/send-test-report", async (req, res) => {
  // achado real (incidente em producao): sendText lanca erro se a Evolution API
  // recusar o numero (ex: formato invalido), e sem try/catch isso vira uma
  // promise rejeitada sem handler -- o Node derruba o processo inteiro por
  // causa disso (unhandled rejection), nao so essa requisicao. Toda rota que
  // chama a Evolution API precisa desse try/catch.
  try {
    const phoneNumber = normalizeBrazilPhone(String(req.body.phone_number || ""));
    if (!/^\d{12,13}$/.test(phoneNumber)) {
      res.status(400).send("Número inválido -- use o formato completo com 55, ex: 5561999210718.");
      return;
    }
    const text = buildExpenseReportText(previousWeekRange(), { compare: true, fromNumber: phoneNumber });
    await sendText(phoneNumber, `🧪 *Teste* (isso é uma prévia, não o envio automático de sexta)\n\n${text}`);
    res.redirect("/admin");
  } catch (err) {
    console.error("Erro ao mandar relatorio de teste:", err);
    res.status(500).send(`Deu erro ao mandar: ${err instanceof Error ? err.message : String(err)}`);
  }
});

// checkbox desmarcado nao manda nada no body -- "days" so aparece se pelo
// menos 1 estiver marcado. Sem nenhum dia marcado, salva lista vazia (aviso
// fica suspenso pra todo mundo ate o admin marcar algum de novo).
adminRouter.post("/admin/no-expense-reminder-days", (req, res) => {
  const raw = req.body.days;
  const values = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  const days = values.map((v: unknown) => Number(v));
  setNoExpenseReminderDays(days);
  res.redirect("/admin");
});

adminRouter.post("/admin/dashboard-accounts/revoke", (req, res) => {
  const phoneNumber = String(req.body.phone_number || "");
  if (phoneNumber) {
    deleteDashboardAccount(phoneNumber);
    destroyDashboardSessionsForPhone(phoneNumber);
  }
  res.redirect("/admin");
});
