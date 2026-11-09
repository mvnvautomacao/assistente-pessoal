import { Router } from "express";
import {
  getExpensesForMonth,
  getCategoryTotalsForMonth,
  getPaymentMethodTotalsForMonth,
  getAvailableMonths,
  getExpenseById,
  updateExpense,
  deleteExpense,
  insertExpense,
  listCategories,
  listPaymentMethods,
  searchExpenses,
  getAllExpenses,
  bulkUpdateExpenseCategory,
  getReportDayOfWeek,
  setReportDayOfWeek,
  getNoExpenseReminderSettings,
  setNoExpenseReminderEnabled,
  setNoExpenseReminderTime,
  parseReminderTime,
  ExpenseListItem,
} from "../expenses/service";
import { renderPage } from "./layout";
import {
  normalizeBrazilPhone,
  escapeHtml,
  formatMoney,
  formatAmountInput,
  formatDate,
  monthLabel,
  shiftMonth,
  todaySP,
  MONEY_MASK_SCRIPT,
  buildCsv,
  formatAmountCsv,
  parsePagination,
  paginate,
  renderPagination,
} from "./utils";

import { getMonthBalance } from "../expenses/balance";
export const expensesRouter = Router();

const REPORT_DAY_NAMES = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

expensesRouter.post("/dashboard/report-day", (req, res) => {
  const phone = getPhone(req);
  const day = Number(req.body.day_of_week);
  if (Number.isInteger(day) && day >= 0 && day <= 6) setReportDayOfWeek(phone, day);
  res.redirect(`/dashboard?phone=${encodeURIComponent(phone)}`);
});

expensesRouter.post("/dashboard/no-expense-reminder", (req, res) => {
  const phone = getPhone(req);
  // salvar sem mudar nada nao mexe em nada (religar o aviso zera a pausa por inatividade, Card 23)
  const before = getNoExpenseReminderSettings(phone);
  const wantEnabled = req.body.enabled === "1";
  if (wantEnabled !== before.enabled) setNoExpenseReminderEnabled(phone, wantEnabled);
  const time = parseReminderTime(String(req.body.time ?? ""));
  if (time && time !== before.time) setNoExpenseReminderTime(phone, time);
  res.redirect(`/dashboard?phone=${encodeURIComponent(phone)}`);
});

function getPhone(req: { query: Record<string, unknown> }): string {
  return typeof req.query.phone === "string" ? normalizeBrazilPhone(req.query.phone) : "";
}

const CHART_COLORS = ["#2f6fee", "#34d399", "#f0576b", "#f5b942", "#a78bfa", "#38bdf8", "#fb7185", "#facc15", "#4ade80", "#c084fc"];

// donut em SVG puro (sem lib de grafico): circulo com raio 15.915 tem
// circunferencia = 100, entao a porcentagem de cada fatia vira direto o
// stroke-dasharray. O dashoffset gira o inicio de cada fatia -- 25 poe a
// primeira fatia no topo (12h em vez de 3h, que e onde o path comeca), e vai
// subtraindo o acumulado das fatias anteriores pra encaixar a proxima em
// seguida (normalizado com "+100 % 100" pra nao ficar negativo).
function donutChart(items: { name: string; total: number }[]) {
  if (!items.length) return `<p class="empty">Nada neste mês.</p>`;
  const total = items.reduce((sum, i) => sum + i.total, 0);
  if (!total) return `<p class="empty">Nada neste mês.</p>`;

  let cumulative = 0;
  const segments = items.map((i, idx) => {
    const pct = (i.total / total) * 100;
    const offset = ((25 - cumulative) % 100 + 100) % 100;
    cumulative += pct;
    return `<circle class="donut-seg" cx="21" cy="21" r="15.915" fill="transparent" stroke="${CHART_COLORS[idx % CHART_COLORS.length]}" stroke-width="6" stroke-dasharray="${pct.toFixed(3)} ${(100 - pct).toFixed(3)}" stroke-dashoffset="${offset.toFixed(3)}"></circle>`;
  });

  const legend = items
    .map(
      (i, idx) => `
      <div class="donut-legend-row">
        <span class="dot" style="background:${CHART_COLORS[idx % CHART_COLORS.length]}"></span>
        <span class="donut-legend-name">${escapeHtml(i.name)}</span>
        <span class="donut-legend-value">${formatMoney(i.total)} · ${Math.round((i.total / total) * 100)}%</span>
      </div>`
    )
    .join("");

  return `
  <div class="donut-wrap">
    <svg viewBox="0 0 42 42" class="donut">${segments.join("")}</svg>
    <div class="donut-legend">${legend}</div>
  </div>`;
}

function categoryOptions(phone: string, selectedId: number | null) {
  const options = listCategories(phone)
    .map((c) => `<option value="${c.id}" ${c.id === selectedId ? "selected" : ""}>${escapeHtml(c.name)}</option>`)
    .join("");
  return `<option value="">Sem categoria</option>${options}`;
}

function paymentMethodOptions(phone: string, selectedId: number | null) {
  const options = listPaymentMethods(phone)
    .map((p) => `<option value="${p.id}" ${p.id === selectedId ? "selected" : ""}>${escapeHtml(p.name)}</option>`)
    .join("");
  return `<option value="">Não informado</option>${options}`;
}

// o checkbox usa o atributo form="bulk-cat-form" pra pertencer aquele form
// mesmo estando dentro da <tr> -- assim nao precisa aninhar <form> dentro de
// <form> (a linha ja tem o form de Excluir), o que o HTML nao permite.
function expenseRow(phone: string, e: ExpenseListItem) {
  return `
      <tr>
        <td class="cell-check"><input type="checkbox" class="bulk-select-checkbox" name="expense_ids" value="${e.id}" form="bulk-cat-form"></td>
        <td data-label="Data">${formatDate(e.date)}</td>
        <td data-label="Descrição">${escapeHtml(e.description)}</td>
        <td data-label="Categoria"><span class="tag">${escapeHtml(e.category ?? "Sem categoria")}</span></td>
        <td data-label="Pagamento">${escapeHtml(e.payment_method ?? "—")}</td>
        <td class="amount" data-label="Valor">${formatMoney(e.amount)}</td>
        <td class="row-actions">
          <a class="link-action" href="/dashboard/expenses/${e.id}/edit?phone=${encodeURIComponent(phone)}">Editar</a>
          <form class="inline" method="post" action="/dashboard/expenses/${e.id}/delete?phone=${encodeURIComponent(phone)}" onsubmit="return confirm('Excluir esse gasto?')">
            <button type="submit" class="link-action" style="background:none;border:none;cursor:pointer;padding:0;font:inherit">Excluir</button>
          </form>
        </td>
      </tr>`;
}

// barra de recategorizacao em lote: fica fora da tabela, mas os checkboxes de
// cada linha apontam pra ela via form="bulk-cat-form" (ver expenseRow acima).
function bulkRecategorizeBar(phone: string) {
  return `
  <form id="bulk-cat-form" class="bulk-bar" method="post" action="/dashboard/expenses/bulk-recategorize?phone=${encodeURIComponent(phone)}">
    <label class="bulk-select-all"><input type="checkbox" id="bulk-select-all"> <span id="bulk-count">0 selecionado(s)</span></label>
    <select name="category_id" required>
      <option value="">Mudar categoria selecionada(s) pra...</option>
      ${categoryOptions(phone, null).replace('<option value="">Sem categoria</option>', "")}
    </select>
    <button type="submit" class="btn secondary">Aplicar</button>
  </form>
  <script>
    (function () {
      var selectAll = document.getElementById("bulk-select-all");
      var countEl = document.getElementById("bulk-count");
      var form = document.getElementById("bulk-cat-form");
      function checkboxes() { return document.querySelectorAll(".bulk-select-checkbox"); }
      function updateCount() {
        var n = document.querySelectorAll(".bulk-select-checkbox:checked").length;
        if (countEl) countEl.textContent = n + " selecionado(s)";
      }
      if (selectAll) selectAll.addEventListener("change", function () {
        checkboxes().forEach(function (cb) { cb.checked = selectAll.checked; });
        updateCount();
      });
      // delegacao no document: os checkboxes de cada linha ficam FORA deste
      // form no HTML (apontam pra ca via form="bulk-cat-form") e sao
      // renderizados DEPOIS deste <script> -- anexar o listener direto neles
      // aqui nao pegaria nenhum, pois ainda nao existem no DOM nesse momento.
      document.addEventListener("change", function (e) {
        if (e.target && e.target.classList && e.target.classList.contains("bulk-select-checkbox")) updateCount();
      });
      if (form) form.addEventListener("submit", function (e) {
        if (document.querySelectorAll(".bulk-select-checkbox:checked").length === 0) {
          e.preventDefault();
          alert("Marque pelo menos um gasto pra mudar a categoria.");
        }
      });
    })();
  </script>`;
}

// campo de busca no topo da pagina de gastos: navegacao normal e so mes a mes,
// entao pra achar um gasto antigo sem lembrar o mes exato precisa de uma busca
// por texto que olhe todos os meses de uma vez (ver searchExpenses).
function searchBox(phone: string, q: string, minAmount?: number, maxAmount?: number) {
  const hasFilter = q || minAmount !== undefined || maxAmount !== undefined;
  return `
  <form class="search-row" method="get" action="/dashboard">
    <input type="hidden" name="phone" value="${escapeHtml(phone)}">
    <input type="text" name="q" placeholder="Buscar gasto por descrição (todos os meses)..." value="${escapeHtml(q)}">
    <input type="number" step="0.01" min="0" name="min" placeholder="Valor mín." value="${minAmount ?? ""}" style="width:110px">
    <input type="number" step="0.01" min="0" name="max" placeholder="Valor máx." value="${maxAmount ?? ""}" style="width:110px">
    <button type="submit" class="btn secondary">Buscar</button>
    ${hasFilter ? `<a href="/dashboard?phone=${encodeURIComponent(phone)}" class="btn secondary">Limpar</a>` : ""}
  </form>`;
}

// exporta TODOS os gastos (todo o historico, nao so o mes em tela) -- pensado
// pra declarar imposto de renda ou levar pra uma planilha externa.
expensesRouter.get("/dashboard/expenses/export.csv", (req, res) => {
  const phone = getPhone(req);

  const items = getAllExpenses(phone);
  const rows = items.map((e) => [
    formatDate(e.date),
    e.description,
    e.category ?? "Sem categoria",
    e.payment_method ?? "",
    formatAmountCsv(e.amount),
  ]);
  const csv = buildCsv(["Data", "Descrição", "Categoria", "Forma de pagamento", "Valor (R$)"], rows);

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="gastos-${phone}.csv"`);
  res.send(csv);
});

expensesRouter.get("/dashboard", (req, res) => {
  const phone = getPhone(req);

  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const minAmount = typeof req.query.min === "string" && req.query.min !== "" ? Number(req.query.min) : undefined;
  const maxAmount = typeof req.query.max === "string" && req.query.max !== "" ? Number(req.query.max) : undefined;
  const { page, perPage } = parsePagination(req.query);

  if (q || minAmount !== undefined || maxAmount !== undefined) {
    const results = searchExpenses(phone, q, { minAmount, maxAmount });
    const pageItems = paginate(results, page, perPage);
    const rows = pageItems.length
      ? pageItems.map((e) => expenseRow(phone, e)).join("")
      : `<tr><td colspan="7" class="empty">Nenhum gasto encontrado.</td></tr>`;

    const searchParams: Record<string, string> = { phone };
    if (q) searchParams.q = q;
    if (minAmount !== undefined) searchParams.min = String(minAmount);
    if (maxAmount !== undefined) searchParams.max = String(maxAmount);
    const titleLabel = q ? `Busca: "${q}"` : "Busca por valor";

    const body = `
    <header>
      <h1>${escapeHtml(titleLabel)}</h1>
      <div class="header-actions">
        <a class="btn secondary" href="/dashboard/expenses/export.csv?phone=${encodeURIComponent(phone)}">Exportar CSV</a>
        <a class="btn" href="/dashboard/expenses/new?phone=${encodeURIComponent(phone)}">+ Novo gasto</a>
      </div>
    </header>
    ${searchBox(phone, q, minAmount, maxAmount)}
    <p class="empty" style="text-align:left;padding:0 0 16px">${results.length} gasto(s) encontrado(s), de todos os meses.</p>
    ${results.length ? bulkRecategorizeBar(phone) : ""}
    <div class="table-wrap"><table class="mobile-cards">
      <tr><th></th><th>Data</th><th>Descrição</th><th>Categoria</th><th>Pagamento</th><th style="text-align:right">Valor</th><th></th></tr>
      ${rows}
    </table></div>
    ${renderPagination({ basePath: "/dashboard", params: searchParams, page, perPage, total: results.length })}`;

    res.send(renderPage({ title: titleLabel, phone, active: "expenses", body }));
    return;
  }

  // achado real: sem "?month=" na URL, sempre mostrava o mes com a compra mais
  // RECENTE (months[0]) -- se o usuario tivesse uma parcela futura cadastrada,
  // o login abria direto num mes que ainda nem chegou, em vez do mes atual.
  // Login sempre abre no mes atual; o usuario troca de mes manualmente quando quiser.
  const months = getAvailableMonths(phone);
  const currentMonth = todaySP().slice(0, 7);
  const month = typeof req.query.month === "string" && req.query.month ? req.query.month : currentMonth;

  const expenses = getExpensesForMonth(phone, month);
  const categoryTotals = getCategoryTotalsForMonth(phone, month);
  const paymentTotals = getPaymentMethodTotalsForMonth(phone, month);
  const monthTotal = expenses.reduce((sum, e) => sum + e.amount, 0);
  const topCategory = categoryTotals[0]?.name ?? "—";
  const balance = getMonthBalance(phone, month);
  // saldo so aparece se o mes tem entradas (senao seria so "menos os gastos",
  // que nao diz nada); limite so aparece pros cartoes em que o usuario informou
  // um -- sem informacao, nao mostra nada.
  const balanceCards = balance.incomeTotal > 0
    ? `
    <div class="card"><div class="label">Entradas do mês</div><div class="value">${formatMoney(balance.incomeTotal)}</div></div>
    <div class="card"><div class="label">Saldo (entradas − Pix/dinheiro)</div><div class="value" style="color:var(--${balance.balance >= 0 ? "good" : "danger"}, inherit)">${formatMoney(balance.balance)}</div></div>`
    : "";
  const cardLimitCards = balance.cards
    .map(
      (c) => `
    <div class="card"><div class="label">Limite disponível — ${escapeHtml(c.name)}</div><div class="value" style="color:var(--${c.available >= 0 ? "good" : "danger"}, inherit)">${formatMoney(c.available)}</div><div class="label" style="margin-top:4px">de ${formatMoney(c.limit)} · usado ${formatMoney(c.spent)} · ${c.mode === "invoice" ? "pela fatura" : "pelo mês"} (agora)</div></div>`
    )
    .join("");

  // garante que o mes exibido sempre aparece no seletor, mesmo sem nenhum
  // gasto nele ainda (ex: mes atual em branco, ou mes futuro de uma parcela).
  const monthOptionValues = months.includes(month) ? months : [...months, month].sort().reverse();
  const monthOptions = monthOptionValues
    .map((m) => `<option value="${m}" ${m === month ? "selected" : ""}>${escapeHtml(monthLabel(m))}</option>`)
    .join("");

  // relatorio semanal vem ligado por padrao (toda sexta, 9h -- ver
  // ensureUserSeeded); esse seletor so deixa trocar o dia, nao existe opcao
  // de desligar ainda.
  const reportDay = getReportDayOfWeek(phone) ?? 5;
  const reportDayOptions = REPORT_DAY_NAMES.map(
    (name, idx) => `<option value="${idx}" ${idx === reportDay ? "selected" : ""}>${name}</option>`
  ).join("");
  const reportDayControl = `
  <form method="post" action="/dashboard/report-day?phone=${encodeURIComponent(phone)}" class="search-row" style="margin-top:10px">
    <span style="color:var(--muted);font-size:0.85rem">📊 Relatório semanal toda</span>
    <select name="day_of_week" onchange="this.form.submit()">${reportDayOptions}</select>
    <span style="color:var(--muted);font-size:0.85rem">às 9h</span>
  </form>`;

  // aviso automatico ("nao registrou nada hoje?") -- ligado por padrao, 18:30
  // (ver ensureUserSeeded/db.ts), o usuario so desliga se nao quiser.
  const noExpenseReminder = getNoExpenseReminderSettings(phone);
  const noExpenseReminderControl = `
  <form method="post" action="/dashboard/no-expense-reminder?phone=${encodeURIComponent(phone)}" class="search-row" style="margin-top:6px">
    <span style="color:var(--muted);font-size:0.85rem">🔔 Avisar se eu não registrar nenhum gasto até</span>
    <input type="time" name="time" value="${escapeHtml(noExpenseReminder.time)}" style="width:110px">
    <select name="enabled">
      <option value="1" ${noExpenseReminder.enabled ? "selected" : ""}>Ativado</option>
      <option value="0" ${!noExpenseReminder.enabled ? "selected" : ""}>Desativado</option>
    </select>
    <button type="submit" class="btn secondary" style="padding:4px 12px">Salvar</button>
  </form>`;

  const pageItems = paginate(expenses, page, perPage);
  const expenseRows = pageItems.length
    ? pageItems.map((e) => expenseRow(phone, e)).join("")
    : `<tr><td colspan="7" class="empty">Nenhum gasto registrado neste mês.</td></tr>`;

  const body = `
  <header>
    <h1>${escapeHtml(monthLabel(month))}</h1>
    <div class="header-actions">
      <a class="btn secondary" href="/dashboard/expenses/export.csv?phone=${encodeURIComponent(phone)}">Exportar CSV</a>
      <a class="btn" href="/dashboard/expenses/new?phone=${encodeURIComponent(phone)}">+ Novo gasto</a>
    </div>
  </header>
  ${searchBox(phone, q)}
  <div class="month-nav">
    <a class="arrow" href="/dashboard?phone=${encodeURIComponent(phone)}&month=${shiftMonth(month, -1)}">‹</a>
    <form method="get" style="margin:0">
      <input type="hidden" name="phone" value="${escapeHtml(phone)}">
      <select name="month" onchange="this.form.submit()">${monthOptions}</select>
    </form>
    <a class="arrow" href="/dashboard?phone=${encodeURIComponent(phone)}&month=${shiftMonth(month, 1)}">›</a>
  </div>
  ${reportDayControl}
  ${noExpenseReminderControl}

  <div class="cards">
    <div class="card"><div class="label">Total do mês</div><div class="value">${formatMoney(monthTotal)}</div></div>
    <div class="card"><div class="label">Maior categoria</div><div class="value">${escapeHtml(topCategory)}</div></div>
    <div class="card"><div class="label">Nº de gastos</div><div class="value">${expenses.length}</div></div>
    ${balanceCards}${cardLimitCards}
  </div>

  <div class="panels">
    <div class="panel"><h2>Por categoria</h2>${donutChart(categoryTotals)}</div>
    <div class="panel"><h2>Por forma de pagamento</h2>${donutChart(paymentTotals)}</div>
  </div>

  ${expenses.length ? bulkRecategorizeBar(phone) : ""}
  <div class="table-wrap"><table class="mobile-cards">
    <tr><th></th><th>Data</th><th>Descrição</th><th>Categoria</th><th>Pagamento</th><th style="text-align:right">Valor</th><th></th></tr>
    ${expenseRows}
  </table></div>
  ${renderPagination({ basePath: "/dashboard", params: { phone, month }, page, perPage, total: expenses.length })}`;

  res.send(renderPage({ title: `Gastos — ${monthLabel(month)}`, phone, active: "expenses", body }));
});

function expenseForm(opts: {
  phone: string;
  action: string;
  submitLabel: string;
  amount?: number;
  description?: string;
  date?: string;
  categoryId?: number | null;
  paymentMethodId?: number | null;
}) {
  const body = `
  <h1>${opts.submitLabel === "Salvar" ? "Editar gasto" : "Novo gasto"}</h1>
  <form class="card-form" method="post" action="${opts.action}">
    <label>Valor (R$)</label>
    <input type="text" inputmode="decimal" class="money-mask" placeholder="0,00" autocomplete="off" required
      value="${opts.amount !== undefined ? formatAmountInput(opts.amount) : ""}">
    <input type="hidden" name="amount"
      value="${opts.amount !== undefined ? opts.amount.toFixed(2) : ""}">

    <label>Descrição</label>
    <input type="text" name="description" required value="${escapeHtml(opts.description ?? "")}">

    <label>Data</label>
    <input type="date" name="date" required value="${opts.date ?? todaySP()}">

    <label>Categoria</label>
    <select name="category_id">${categoryOptions(opts.phone, opts.categoryId ?? null)}</select>

    <label>Forma de pagamento</label>
    <select name="payment_method_id">${paymentMethodOptions(opts.phone, opts.paymentMethodId ?? null)}</select>

    <div class="actions">
      <button type="submit" class="btn">${opts.submitLabel}</button>
      <a href="/dashboard?phone=${encodeURIComponent(opts.phone)}" class="btn secondary">Cancelar</a>
    </div>
  </form>
  ${MONEY_MASK_SCRIPT}`;
  return body;
}

expensesRouter.get("/dashboard/expenses/new", (req, res) => {
  const phone = getPhone(req);
  const body = expenseForm({ phone, action: `/dashboard/expenses/new?phone=${encodeURIComponent(phone)}`, submitLabel: "Adicionar" });
  res.send(renderPage({ title: "Novo gasto", phone, active: "expenses", body }));
});

expensesRouter.post("/dashboard/expenses/new", (req, res) => {
  const phone = getPhone(req);

  const { amount, description, date, category_id, payment_method_id } = req.body;
  insertExpense({
    fromNumber: phone,
    amount: Number(amount),
    description: String(description || "").trim() || "Gasto",
    // sem data especificada = hoje; com data (mesmo retroativa) = a que foi digitada
    date: date ? String(date) : todaySP(),
    categoryId: category_id ? Number(category_id) : null,
    paymentMethodId: payment_method_id ? Number(payment_method_id) : null,
  });

  res.redirect(`/dashboard?phone=${encodeURIComponent(phone)}`);
});

// aplica a mesma categoria a varios gastos marcados na tabela (checkboxes) de
// uma vez. Registrada ANTES das rotas com :id -- senao "bulk-recategorize"
// seria capturado pelo "/dashboard/expenses/:id" (POST) de editar, ja que :id
// combina com qualquer string (Express casa rotas na ordem em que foram registradas).
expensesRouter.post("/dashboard/expenses/bulk-recategorize", (req, res) => {
  const phone = getPhone(req);

  const categoryId = Number(req.body.category_id);
  const rawIds = req.body.expense_ids;
  const ids = (Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : []).map(Number).filter((n) => Number.isFinite(n));

  if (categoryId && ids.length) {
    bulkUpdateExpenseCategory(phone, ids, categoryId);
  }

  res.redirect(`/dashboard?phone=${encodeURIComponent(phone)}`);
});

expensesRouter.get("/dashboard/expenses/:id/edit", (req, res) => {
  const phone = getPhone(req);

  const expense = getExpenseById(phone, Number(req.params.id));
  if (!expense) return res.status(404).send("Gasto não encontrado.");

  const body = expenseForm({
    phone,
    action: `/dashboard/expenses/${expense.id}?phone=${encodeURIComponent(phone)}`,
    submitLabel: "Salvar",
    amount: expense.amount,
    description: expense.description,
    date: expense.date.slice(0, 10),
    categoryId: expense.category_id,
    paymentMethodId: expense.payment_method_id,
  });
  res.send(renderPage({ title: "Editar gasto", phone, active: "expenses", body }));
});

expensesRouter.post("/dashboard/expenses/:id", (req, res) => {
  const phone = getPhone(req);

  const { amount, description, date, category_id, payment_method_id } = req.body;
  updateExpense(phone, Number(req.params.id), {
    amount: Number(amount),
    description: String(description || "").trim() || "Gasto",
    date: date ? String(date) : todaySP(),
    categoryId: category_id ? Number(category_id) : null,
    paymentMethodId: payment_method_id ? Number(payment_method_id) : null,
  });

  res.redirect(`/dashboard?phone=${encodeURIComponent(phone)}`);
});

expensesRouter.post("/dashboard/expenses/:id/delete", (req, res) => {
  const phone = getPhone(req);
  deleteExpense(phone, Number(req.params.id));
  res.redirect(`/dashboard?phone=${encodeURIComponent(phone)}`);
});
