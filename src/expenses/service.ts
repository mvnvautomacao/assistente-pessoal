import { FixedMark, columnsFromMark } from "./fixedMark";
import { db } from "../db";
import { assertValidAmount } from "../validation";
import { effectiveDayOfMonth, spDateString } from "../timeSP";

export interface Category {
  id: number;
  name: string;
}

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
}

const DEFAULT_CATEGORIES = [
  "Mercado",
  "Veículo",
  "Transporte",
  "Saúde",
  "Moradia",
  "Lazer",
  "Compras",
  "Educação",
  "Assinaturas",
  "Outros",
];

const DEFAULT_PAYMENT_METHODS = ["Pix", "Dinheiro", "Cartão de crédito", "Cartão de débito"];

// Chamado uma vez por numero (na primeira mensagem dele) pra ele comecar com as
// categorias/formas de pagamento padrao, sem herdar nada de outro numero.
// retorna true se esse numero nunca tinha mandado mensagem antes (pra disparar
// a mensagem de boas-vindas) -- categorias so ficam vazias na primeira vez, ja
// que essa mesma funcao cria as padrao logo em seguida
export function ensureUserSeeded(fromNumber: string): boolean {
  const categoryCount = db.prepare(`SELECT COUNT(*) AS n FROM categories WHERE from_number = ?`).get(fromNumber) as { n: number };
  const isNewUser = categoryCount.n === 0;
  if (isNewUser) {
    const insert = db.prepare(`INSERT INTO categories (from_number, name) VALUES (?, ?)`);
    for (const name of DEFAULT_CATEGORIES) insert.run(fromNumber, name);
  }

  const paymentCount = db.prepare(`SELECT COUNT(*) AS n FROM payment_methods WHERE from_number = ?`).get(fromNumber) as { n: number };
  if (paymentCount.n === 0) {
    const insert = db.prepare(`INSERT INTO payment_methods (from_number, name) VALUES (?, ?)`);
    for (const name of DEFAULT_PAYMENT_METHODS) insert.run(fromNumber, name);
  }

  // relatorio semanal (toda sexta, 9h) e mensal ja vem ligado por padrao --
  // o usuario pode mudar o dia quando quiser, mas nao precisa pedir pra
  // comecar a receber (ver DEFAULT_REPORT_DAY em db.ts, que cobre quem ja
  // usava o bot antes dessa mudanca).
  if (isNewUser) {
    db.prepare(
      `INSERT INTO user_settings (from_number, report_day_of_week) VALUES (?, 5)
       ON CONFLICT(from_number) DO NOTHING`
    ).run(fromNumber);
  }

  return isNewUser;
}

export function listCategories(fromNumber: string): Category[] {
  return db.prepare(`SELECT id, name FROM categories WHERE from_number = ? ORDER BY name`).all(fromNumber) as unknown as Category[];
}

export function findCategoryByName(fromNumber: string, name: string): Category | null {
  const target = normalize(name);
  const category = listCategories(fromNumber).find((c) => normalize(c.name) === target);
  return category ?? null;
}

// Verifica se algum texto (categoria sugerida pela IA, descricao do gasto) contem
// uma palavra-chave ja aprendida de uma categorizacao anterior desse mesmo numero.
export function findCategoryByKeyword(fromNumber: string, ...texts: string[]): Category | null {
  const keywords = db.prepare(`SELECT keyword, category_id FROM category_keywords WHERE from_number = ?`).all(fromNumber) as unknown as {
    keyword: string;
    category_id: number;
  }[];
  const haystacks = texts.filter(Boolean).map(normalize);

  for (const { keyword, category_id } of keywords) {
    const needle = normalize(keyword);
    if (needle && haystacks.some((h) => h.includes(needle))) {
      const category = db.prepare(`SELECT id, name FROM categories WHERE id = ?`).get(category_id) as
        | Category
        | undefined;
      if (category) return category;
    }
  }
  return null;
}

// Pra respostas em linguagem natural tipo "acho que e categoria de lazer":
// procura se algum nome de categoria conhecida (desse numero) aparece dentro do texto.
export function findCategoryMentionedIn(fromNumber: string, text: string): Category | null {
  const haystack = normalize(text);
  const categories = listCategories(fromNumber);
  const mentioned = categories.filter((c) => haystack.includes(normalize(c.name)));
  // se mais de uma bater (raro), melhor nao adivinhar
  return mentioned.length === 1 ? mentioned[0] : null;
}

export function getOrCreateCategory(fromNumber: string, name: string): Category {
  const existing = findCategoryByName(fromNumber, name);
  if (existing) return existing;
  const cleanName = name.trim();
  db.prepare(`INSERT INTO categories (from_number, name) VALUES (?, ?)`).run(fromNumber, cleanName);
  return findCategoryByName(fromNumber, cleanName)!;
}

export function getCategoryById(fromNumber: string, id: number): Category | null {
  const row = db.prepare(`SELECT id, name FROM categories WHERE id = ? AND from_number = ?`).get(id, fromNumber) as Category | undefined;
  return row ?? null;
}

export function renameCategory(fromNumber: string, id: number, newName: string): boolean {
  const category = getCategoryById(fromNumber, id);
  if (!category) return false;
  db.prepare(`UPDATE categories SET name = ? WHERE id = ? AND from_number = ?`).run(newName.trim(), id, fromNumber);
  return true;
}

// Apaga a categoria e desfaz os vinculos: gastos ficam "sem categoria" em vez de
// sumir, orcamento e palavras-chave aprendidas pra ela sao removidos.
export function deleteCategory(fromNumber: string, id: number): boolean {
  const category = getCategoryById(fromNumber, id);
  if (!category) return false;
  db.prepare(`UPDATE expenses SET category_id = NULL WHERE category_id = ? AND from_number = ?`).run(id, fromNumber);
  db.prepare(`DELETE FROM category_keywords WHERE category_id = ? AND from_number = ?`).run(id, fromNumber);
  db.prepare(`DELETE FROM budgets WHERE category_id = ? AND from_number = ?`).run(id, fromNumber);
  db.prepare(`DELETE FROM categories WHERE id = ? AND from_number = ?`).run(id, fromNumber);
  return true;
}

export interface PaymentMethod {
  id: number;
  name: string;
}

export function listPaymentMethods(fromNumber: string): PaymentMethod[] {
  return db.prepare(`SELECT id, name FROM payment_methods WHERE from_number = ? ORDER BY name`).all(fromNumber) as unknown as PaymentMethod[];
}

export function findPaymentMethodByName(fromNumber: string, name: string): PaymentMethod | null {
  const target = normalize(name);
  const method = listPaymentMethods(fromNumber).find((m) => normalize(m.name) === target);
  return method ?? null;
}

export function findPaymentMethodMentionedIn(fromNumber: string, text: string): PaymentMethod | null {
  const haystack = normalize(text);
  const mentioned = listPaymentMethods(fromNumber).filter((m) => haystack.includes(normalize(m.name)));
  return mentioned.length === 1 ? mentioned[0] : null;
}

export function getOrCreatePaymentMethod(fromNumber: string, name: string): PaymentMethod {
  const existing = findPaymentMethodByName(fromNumber, name);
  if (existing) return existing;
  const cleanName = name.trim();
  db.prepare(`INSERT INTO payment_methods (from_number, name) VALUES (?, ?)`).run(fromNumber, cleanName);
  return findPaymentMethodByName(fromNumber, cleanName)!;
}

export function getPaymentMethodById(fromNumber: string, id: number): PaymentMethod | null {
  const row = db.prepare(`SELECT id, name FROM payment_methods WHERE id = ? AND from_number = ?`).get(id, fromNumber) as
    | PaymentMethod
    | undefined;
  return row ?? null;
}

export function renamePaymentMethod(fromNumber: string, id: number, newName: string): boolean {
  const method = getPaymentMethodById(fromNumber, id);
  if (!method) return false;
  db.prepare(`UPDATE payment_methods SET name = ? WHERE id = ? AND from_number = ?`).run(newName.trim(), id, fromNumber);
  return true;
}

// Apaga a forma de pagamento: gastos que usavam ela ficam sem forma de pagamento
// definida, e se era a padrao do usuario, o padrao e desligado.
export function deletePaymentMethod(fromNumber: string, id: number): boolean {
  const method = getPaymentMethodById(fromNumber, id);
  if (!method) return false;
  db.prepare(`UPDATE expenses SET payment_method_id = NULL WHERE payment_method_id = ? AND from_number = ?`).run(id, fromNumber);
  db.prepare(`UPDATE user_settings SET default_payment_method_id = NULL WHERE default_payment_method_id = ? AND from_number = ?`).run(
    id,
    fromNumber
  );
  db.prepare(`DELETE FROM card_invoice_payments WHERE payment_method_id = ? AND from_number = ?`).run(id, fromNumber); // Card 26
  db.prepare(`DELETE FROM payment_methods WHERE id = ? AND from_number = ?`).run(id, fromNumber);
  return true;
}

export function getDefaultPaymentMethod(fromNumber: string): PaymentMethod | null {
  const row = db.prepare(`SELECT default_payment_method_id FROM user_settings WHERE from_number = ?`).get(fromNumber) as
    | { default_payment_method_id: number | null }
    | undefined;
  if (!row?.default_payment_method_id) return null;
  // filtro por from_number aqui e defesa em profundidade: na pratica esse id sempre
  // pertence a esse numero (so e gravado via setDefaultPaymentMethod, sempre com um
  // id que veio de getOrCreatePaymentMethod do mesmo numero), mas ja tivemos um bug
  // real de dado indo pro numero errado numa migracao, entao vale nao confiar cegamente.
  return (
    (db.prepare(`SELECT id, name FROM payment_methods WHERE id = ? AND from_number = ?`).get(row.default_payment_method_id, fromNumber) as
      | PaymentMethod
      | undefined) ?? null
  );
}

export function setDefaultPaymentMethod(fromNumber: string, paymentMethodId: number) {
  db.prepare(
    `INSERT INTO user_settings (from_number, default_payment_method_id) VALUES (?, ?)
     ON CONFLICT(from_number) DO UPDATE SET default_payment_method_id = excluded.default_payment_method_id`
  ).run(fromNumber, paymentMethodId);
}

// 0=domingo .. 6=sabado, igual Date.getDay(). Vem ligado por padrao (sexta,
// ver ensureUserSeeded/DEFAULT_REPORT_DAY) -- NULL so acontece se algo externo
// mexer direto no banco.
export function setReportDayOfWeek(fromNumber: string, dayOfWeek: number) {
  db.prepare(
    `INSERT INTO user_settings (from_number, report_day_of_week) VALUES (?, ?)
     ON CONFLICT(from_number) DO UPDATE SET report_day_of_week = excluded.report_day_of_week`
  ).run(fromNumber, dayOfWeek);
}

export function getReportDayOfWeek(fromNumber: string): number | null {
  const row = db.prepare(`SELECT report_day_of_week FROM user_settings WHERE from_number = ?`).get(fromNumber) as
    | { report_day_of_week: number | null }
    | undefined;
  return row?.report_day_of_week ?? null;
}

export interface ReportSubscriber {
  from_number: string;
  report_day_of_week: number;
}

export function getReportSubscribers(): ReportSubscriber[] {
  return db
    .prepare(`SELECT from_number, report_day_of_week FROM user_settings WHERE report_day_of_week IS NOT NULL`)
    .all() as unknown as ReportSubscriber[];
}

// "HH:MM" (24h), aceitando hora sem zero na frente ("9:00") -- normaliza pro
// formato com zero (SEMPRE 2 digitos) ou devolve null se nao for um horario valido.
export function parseReminderTime(raw: string): string | null {
  const match = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return `${String(hours).padStart(2, "0")}:${match[2]}`;
}

export interface NoExpenseReminderSettings {
  enabled: boolean;
  time: string;
}

// Vem ligado por padrao (18:30, ver ensureUserSeeded/migracao em db.ts) --
// mesma filosofia do relatorio semanal: ninguem precisa pedir pra comecar a
// receber, so desativar se nao quiser (ver bug real corrigido em reportScheduler).
export function getNoExpenseReminderSettings(fromNumber: string): NoExpenseReminderSettings {
  const row = db
    .prepare(`SELECT no_expense_reminder_enabled, no_expense_reminder_time FROM user_settings WHERE from_number = ?`)
    .get(fromNumber) as { no_expense_reminder_enabled: number; no_expense_reminder_time: string } | undefined;
  return { enabled: row ? row.no_expense_reminder_enabled === 1 : true, time: row?.no_expense_reminder_time ?? "18:30" };
}

// Ligar o aviso de novo ou mudar o horario mostra que o cliente quer o aviso: zera a pausa por inatividade (Card 23, RN04)
export function setNoExpenseReminderEnabled(fromNumber: string, enabled: boolean) {
  db.prepare(
    `INSERT INTO user_settings (from_number, no_expense_reminder_enabled) VALUES (?, ?)
     ON CONFLICT(from_number) DO UPDATE SET no_expense_reminder_enabled = excluded.no_expense_reminder_enabled`
  ).run(fromNumber, enabled ? 1 : 0);
  if (enabled) resetNoExpenseReminder(fromNumber);
}

// so zera a pausa quando o horario MUDOU de verdade: salvar o painel sem mexer em nada nao religa o aviso
export function setNoExpenseReminderTime(fromNumber: string, time: string) {
  const changed = getNoExpenseReminderSettings(fromNumber).time !== time;
  db.prepare(
    `INSERT INTO user_settings (from_number, no_expense_reminder_time) VALUES (?, ?)
     ON CONFLICT(from_number) DO UPDATE SET no_expense_reminder_time = excluded.no_expense_reminder_time`
  ).run(fromNumber, time);
  if (changed) resetNoExpenseReminder(fromNumber);
}

// ---- pausa por inatividade (Card 23) ----
// depois de 2 avisos de "sem gastos" sem nenhum registro do cliente, o aviso para ate ele registrar algo ou religar o aviso
export const NO_EXPENSE_MAX_UNANSWERED = 2;

export interface NoExpenseReminderState {
  unanswered: number; // avisos enviados seguidos sem registro
  lastAlertAt: string | null; // ISO do ultimo aviso enviado
  pauseLogged: boolean; // a pausa por inatividade ja foi escrita no log (uma vez por pausa)
}

export function getNoExpenseReminderState(fromNumber: string): NoExpenseReminderState {
  const row = db.prepare(`SELECT no_expense_unanswered, no_expense_last_alert_at, no_expense_pause_logged FROM user_settings WHERE from_number = ?`).get(fromNumber) as
    | { no_expense_unanswered: number; no_expense_last_alert_at: string | null; no_expense_pause_logged: number }
    | undefined;
  return { unanswered: row?.no_expense_unanswered ?? 0, lastAlertAt: row?.no_expense_last_alert_at ?? null, pauseLogged: row?.no_expense_pause_logged === 1 };
}

// so depois do envio aceito (RN08)
export function recordNoExpenseReminderSent(fromNumber: string, nowIso: string) {
  db.prepare(`UPDATE user_settings SET no_expense_unanswered = no_expense_unanswered + 1, no_expense_last_alert_at = ? WHERE from_number = ?`).run(nowIso, fromNumber);
}

export function resetNoExpenseReminder(fromNumber: string) {
  db.prepare(`UPDATE user_settings SET no_expense_unanswered = 0, no_expense_last_alert_at = NULL, no_expense_pause_logged = 0 WHERE from_number = ?`).run(fromNumber);
}

// a pausa ja foi escrita no log: nao se escreve de novo nas checagens seguintes (o reset limpa a marca)
export function markNoExpensePauseLogged(fromNumber: string) {
  db.prepare(`UPDATE user_settings SET no_expense_pause_logged = 1 WHERE from_number = ?`).run(fromNumber);
}

// O cliente fez algo depois de `sinceIso`? (RN02) Gasto ou entrada criados por ele; o gasto lancado sozinho pelo gasto fixo nao conta.
// A data do gasto nao importa (so o created_at). datetime() dos dois lados porque gasto e entrada gravam created_at em ISO e o SQLite
// puro grava "YYYY-MM-DD HH:MM:SS" (RN03).
export function hasUserActivitySince(fromNumber: string, sinceIso: string): boolean {
  const expense = db
    .prepare(
      `SELECT 1 FROM expenses WHERE from_number = ? AND datetime(created_at) > datetime(?) AND (fixed_source IS NULL OR fixed_source != 'recurring') LIMIT 1`
    )
    .get(fromNumber, sinceIso);
  if (expense) return true;
  return !!db.prepare(`SELECT 1 FROM incomes WHERE from_number = ? AND datetime(created_at) > datetime(?) LIMIT 1`).get(fromNumber, sinceIso);
}

// status do aviso por numero, pro /admin
export interface NoExpenseReminderStatus {
  enabled: boolean;
  unanswered: number;
}

export function getNoExpenseReminderStatuses(): Map<string, NoExpenseReminderStatus> {
  const rows = db.prepare(`SELECT from_number, no_expense_reminder_enabled AS enabled, no_expense_unanswered AS unanswered FROM user_settings`).all() as unknown as {
    from_number: string;
    enabled: number;
    unanswered: number;
  }[];
  return new Map(rows.map((r) => [r.from_number, { enabled: r.enabled === 1, unanswered: r.unanswered }]));
}

export function noExpenseStatusLabel(status: NoExpenseReminderStatus | undefined): string {
  if (!status) return "ativo";
  if (!status.enabled) return "desligado";
  if (status.unanswered >= NO_EXPENSE_MAX_UNANSWERED) return "pausado por inatividade";
  if (status.unanswered > 0) return `${status.unanswered} de ${NO_EXPENSE_MAX_UNANSWERED} avisos sem registro`;
  return "ativo";
}

export interface NoExpenseReminderSubscriber {
  from_number: string;
  time: string;
  sent_date: string | null;
}

export function getNoExpenseReminderSubscribers(): NoExpenseReminderSubscriber[] {
  return db
    .prepare(
      `SELECT from_number, no_expense_reminder_time AS time, no_expense_reminder_sent_date AS sent_date
       FROM user_settings WHERE no_expense_reminder_enabled = 1`
    )
    .all() as unknown as NoExpenseReminderSubscriber[];
}

// marca o dia (fuso SP) como "resolvido" -- avisado, OU o usuario ja tinha
// registrado algo -- pra nao checar de novo ate o dia seguinte.
export function markNoExpenseReminderSent(fromNumber: string, dateStr: string) {
  db.prepare(`UPDATE user_settings SET no_expense_reminder_sent_date = ? WHERE from_number = ?`).run(dateStr, fromNumber);
}

// existe algum gasto ATRIBUIDO a esse dia (coluna "date", igual todo resto do
// sistema usa pra filtrar por dia -- nao created_at, que e quando foi digitado).
export function hasExpenseForDate(fromNumber: string, dateStr: string): boolean {
  const row = db.prepare(`SELECT 1 FROM expenses WHERE from_number = ? AND date = ? LIMIT 1`).get(fromNumber, dateStr);
  return !!row;
}

// configuracao GLOBAL (nao por usuario) de em quais dias da semana o aviso de
// gasto pendente roda, pra todo mundo -- definida pelo admin, nao pelo
// usuario final. 0=domingo .. 6=sabado, igual spDayOfWeek(). Padrao: segunda,
// quarta, sexta (ver migracao em db.ts).
export function getNoExpenseReminderDays(): number[] {
  const row = db.prepare(`SELECT no_expense_reminder_days FROM app_settings WHERE id = 1`).get() as
    | { no_expense_reminder_days: string }
    | undefined;
  if (!row) return [1, 3, 5];
  const trimmed = row.no_expense_reminder_days.trim();
  // "".split(",") vira [""], e Number("") e 0 -- sem essa guarda, lista vazia
  // (aviso suspenso de proposito) voltava errado como [0] (so domingo).
  if (trimmed === "") return [];
  return trimmed
    .split(",")
    .map((d) => Number(d.trim()))
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
}

export function setNoExpenseReminderDays(days: number[]) {
  const valid = Array.from(new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort((a, b) => a - b);
  db.prepare(`UPDATE app_settings SET no_expense_reminder_days = ? WHERE id = 1`).run(valid.join(","));
}

export function learnKeyword(fromNumber: string, keyword: string, categoryId: number) {
  const clean = keyword.trim();
  if (!clean) return;
  db.prepare(`INSERT INTO category_keywords (from_number, keyword, category_id) VALUES (?, ?, ?)`).run(fromNumber, clean, categoryId);
}

export function insertExpense(params: {
  fromNumber: string;
  amount: number;
  description: string;
  categoryId: number | null;
  paymentMethodId: number | null;
  date: string;
  // marca de conta fixa (Card 15); ausente/nulo = gasto avulso (nao fixo)
  fixed?: FixedMark | null;
}): ExpenseRecord {
  assertValidAmount(params.amount);
  const fixed = columnsFromMark(params.fixed);
  const result = db
    .prepare(
      `INSERT INTO expenses (from_number, amount, description, category_id, payment_method_id, date, created_at, fixed_source, fixed_ref_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.fromNumber,
      params.amount,
      params.description,
      params.categoryId,
      params.paymentMethodId,
      params.date,
      new Date().toISOString(),
      fixed.source,
      fixed.refId
    );
  return getExpenseById(params.fromNumber, Number(result.lastInsertRowid))!;
}

export interface ExpenseRecord {
  id: number;
  from_number: string;
  amount: number;
  description: string;
  category_id: number | null;
  payment_method_id: number | null;
  date: string;
  fixed_source: string | null;
  fixed_ref_id: number | null;
}

export function getExpenseById(fromNumber: string, id: number): ExpenseRecord | null {
  const row = db.prepare(`SELECT * FROM expenses WHERE id = ? AND from_number = ?`).get(id, fromNumber) as ExpenseRecord | undefined;
  return row ?? null;
}

export function updateExpense(
  fromNumber: string,
  id: number,
  params: { amount: number; description: string; date: string; categoryId: number | null; paymentMethodId: number | null; fixed?: FixedMark | null }
): boolean {
  assertValidAmount(params.amount);
  const base = [params.amount, params.description, params.date, params.categoryId, params.paymentMethodId];
  let result;
  if (params.fixed === undefined) {
    result = db
      .prepare(
        `UPDATE expenses SET amount = ?, description = ?, date = ?, category_id = ?, payment_method_id = ?
         WHERE id = ? AND from_number = ?`
      )
      .run(...base, id, fromNumber);
  } else {
    const fixed = columnsFromMark(params.fixed);
    result = db
      .prepare(
        `UPDATE expenses SET amount = ?, description = ?, date = ?, category_id = ?, payment_method_id = ?, fixed_source = ?, fixed_ref_id = ?
         WHERE id = ? AND from_number = ?`
      )
      .run(...base, fixed.source, fixed.refId, id, fromNumber);
  }
  return result.changes > 0;
}

export function deleteExpense(fromNumber: string, id: number): boolean {
  const result = db.prepare(`DELETE FROM expenses WHERE id = ? AND from_number = ?`).run(id, fromNumber);
  return result.changes > 0;
}

export function findRecentExpense(fromNumber: string, query?: string): ExpenseRecord | null {
  if (query) {
    const target = normalize(query);
    const candidates = db
      .prepare(`SELECT * FROM expenses WHERE from_number = ? ORDER BY id DESC LIMIT 20`)
      .all(fromNumber) as unknown as ExpenseRecord[];
    const match = candidates.find((e) => normalize(e.description).includes(target));
    if (match) return match;
    return null;
  }
  const last = db.prepare(`SELECT * FROM expenses WHERE from_number = ? ORDER BY id DESC LIMIT 1`).get(fromNumber) as
    | ExpenseRecord
    | undefined;
  return last ?? null;
}

// TODOS os gastos que batem com o texto entre os 20 mais recentes (mesma janela e
// mesma normalizacao de findRecentExpense), mais recente primeiro -- pra o bot
// poder perguntar qual deles quando "mercado" bate com mais de um. "limit" corta
// quantos sao devolvidos (a janela de busca continua sendo 20).
export function findExpenseCandidates(fromNumber: string, query: string, limit = 20): ExpenseRecord[] {
  const target = normalize(query);
  if (!target) return [];
  const window = db
    .prepare(`SELECT * FROM expenses WHERE from_number = ? ORDER BY id DESC LIMIT 20`)
    .all(fromNumber) as unknown as ExpenseRecord[];
  return window.filter((e) => normalize(e.description).includes(target)).slice(0, limit);
}

// categoryId aceita null pra permitir desfazer uma recategorizacao em lote que
// tirou um gasto de "sem categoria" (ver bulk_recategorize / undo em router.ts)
export function updateExpenseCategory(fromNumber: string, expenseId: number, categoryId: number | null) {
  db.prepare(`UPDATE expenses SET category_id = ? WHERE id = ? AND from_number = ?`).run(categoryId, expenseId, fromNumber);
}

// os N gastos mais recentes de um numero (lista de edicao, "ultimas compras", recategorizacao em lote).
// Card 17 (RN01): por padrao so entram gastos com data ate o ULTIMO DIA DO MES ATUAL (fuso de Sao Paulo) -- as parcelas
// de meses futuros de uma compra parcelada ficam de fora ate o mes delas (a regra e pela data, nao pela marca "parcelada").
// Quem passa um periodo (filters.end) ve tudo do recorte; includeFuture traz tambem as parcelas futuras (pedido explicito).
// Ordem: o que ja aconteceu primeiro (mais novo antes), depois o que ainda vai vencer neste mes, o mais proximo antes --
// assim o gasto registrado agora fica sempre em primeiro.
export function getRecentExpensesList(
  fromNumber: string,
  n: number,
  filters: ExpenseQueryFilters = {},
  options: { includeFuture?: boolean; today?: string } = {}
): ExpenseListItem[] {
  const today = options.today ?? spDateString(new Date(Date.now()));
  const yearMonth = today.slice(0, 7);
  const cutoff = options.includeFuture || filters.end !== undefined ? null : `${yearMonth}-${String(effectiveDayOfMonth(31, yearMonth)).padStart(2, "0")}`;
  const where = expenseFilterConditions(fromNumber, filters);
  const conditions = cutoff ? `${where.sql} AND e.date <= ?` : where.sql;
  const params = cutoff ? [...where.params, cutoff] : where.params;
  return db
    .prepare(
      `SELECT e.id, e.amount, e.description, e.date, c.name AS category, p.name AS payment_method, e.fixed_source
       FROM expenses e
       LEFT JOIN categories c ON c.id = e.category_id
       LEFT JOIN payment_methods p ON p.id = e.payment_method_id
       WHERE ${conditions}
       ORDER BY (e.date > ?) ASC, CASE WHEN e.date > ? THEN e.date END ASC, e.date DESC, e.id DESC
       LIMIT ?`
    )
    .all(...params, today, today, n) as unknown as ExpenseListItem[];
}

// todos os gastos de uma categoria especifica, pra recategorizacao em lote
// ("muda os gastos de mercado pra lazer")
export function getExpensesByCategoryId(fromNumber: string, categoryId: number): ExpenseListItem[] {
  return db
    .prepare(
      `SELECT e.id, e.amount, e.description, e.date, c.name AS category, p.name AS payment_method
       FROM expenses e
       LEFT JOIN categories c ON c.id = e.category_id
       LEFT JOIN payment_methods p ON p.id = e.payment_method_id
       WHERE e.from_number = ? AND e.category_id = ?
       ORDER BY e.date DESC, e.id DESC`
    )
    .all(fromNumber, categoryId) as unknown as ExpenseListItem[];
}

// aplica a mesma categoria a varios gastos de uma vez. Filtra por from_number
// tambem (nao so id) -- essencial na rota do dashboard, onde os ids vem direto
// do formulario (dado do usuario) e um numero poderia tentar mexer em gasto de
// outro numero manipulando a requisicao. No fluxo do WhatsApp isso e redundante
// (os ids ja vem de uma query filtrada por numero), mas nao custa nada garantir aqui tambem.
export function bulkUpdateExpenseCategory(fromNumber: string, expenseIds: number[], categoryId: number) {
  const stmt = db.prepare(`UPDATE expenses SET category_id = ? WHERE id = ? AND from_number = ?`);
  for (const id of expenseIds) stmt.run(categoryId, id, fromNumber);
}

export interface PendingCategorization {
  id: number;
  from_number: string;
  amount: number;
  description: string;
  date: string;
  suggested_category: string | null;
  suggested_payment_method: string | null;
  created_at: string;
  fixed_source: string | null;
  fixed_ref_id: number | null;
  asked_at: string | null; // quando a pergunta saiu (null = ainda na fila, nao perguntada)
  shown_categories: string | null; // JSON com a lista numerada que foi mostrada
}

export function markPendingCategorizationAsked(fromNumber: string, id: number, shownNames: string[]) {
  db.prepare(`UPDATE pending_categorizations SET asked_at = ?, shown_categories = ? WHERE id = ? AND from_number = ?`).run(
    new Date(Date.now()).toISOString(),
    JSON.stringify(shownNames),
    id,
    fromNumber
  );
}

export function addPendingCategorization(params: {
  from_number: string;
  amount: number;
  description: string;
  date: string;
  suggested_category: string | null;
  suggested_payment_method: string | null;
  fixed?: FixedMark | null;
}) {
  const fixed = columnsFromMark(params.fixed);
  db.prepare(
    `INSERT INTO pending_categorizations (from_number, amount, description, date, suggested_category, suggested_payment_method, created_at, fixed_source, fixed_ref_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.from_number,
    params.amount,
    params.description,
    params.date,
    params.suggested_category,
    params.suggested_payment_method,
    new Date().toISOString(),
    fixed.source,
    fixed.refId
  );
}

// A mais antiga primeiro: se o usuario tem 2 gastos pendentes de categoria,
// a proxima resposta dele resolve o primeiro que foi perguntado.
export function getNextPendingCategorization(fromNumber: string): PendingCategorization | null {
  const row = db
    .prepare(`SELECT * FROM pending_categorizations WHERE from_number = ? ORDER BY id ASC LIMIT 1`)
    .get(fromNumber) as PendingCategorization | undefined;
  return row ?? null;
}

export function clearPendingCategorization(fromNumber: string, id: number) {
  db.prepare(`DELETE FROM pending_categorizations WHERE id = ? AND from_number = ?`).run(id, fromNumber);
}

// So pra teste: forca um item da fila a parecer mais antigo do que e, sem
// precisar esperar o TTL de verdade passar (ver PENDING_CATEGORIZATION_TTL_MS
// em router.ts).
export function backdatePendingCategorizationForTests(id: number, ageMs: number) {
  const at = new Date(Date.now() - ageMs).toISOString();
  db.prepare(`UPDATE pending_categorizations SET created_at = ?, asked_at = CASE WHEN asked_at IS NULL THEN NULL ELSE ? END WHERE id = ?`).run(at, at, id);
}

// --- consultas pro dashboard ---

// filtros opcionais das consultas de gastos (Card 14): categoria, forma de pagamento, periodo [start, end) e limite
export interface ExpenseQueryFilters {
  categoryId?: number;
  paymentMethodId?: number;
  fixedOnly?: boolean; // so gastos com marca de conta fixa (qualquer origem)
  start?: string;
  end?: string;
  limit?: number;
}

function expenseFilterConditions(fromNumber: string, filters: ExpenseQueryFilters): { sql: string; params: (string | number)[] } {
  const conditions = ["e.from_number = ?"];
  const params: (string | number)[] = [fromNumber];
  if (filters.start !== undefined) {
    conditions.push("e.date >= ?");
    params.push(filters.start);
  }
  if (filters.end !== undefined) {
    conditions.push("e.date < ?");
    params.push(filters.end);
  }
  if (filters.categoryId !== undefined) {
    conditions.push("e.category_id = ?");
    params.push(filters.categoryId);
  }
  if (filters.paymentMethodId !== undefined) {
    conditions.push("e.payment_method_id = ?");
    params.push(filters.paymentMethodId);
  }
  if (filters.fixedOnly) conditions.push("e.fixed_source IS NOT NULL");
  return { sql: conditions.join(" AND "), params };
}

export interface ExpenseListItem {
  id: number;
  amount: number;
  description: string;
  date: string;
  category: string | null;
  payment_method: string | null;
  fixed_source?: string | null; // so nas consultas (Card 15): quem tem marca ganha o 🔁
}

// start inclusivo, end exclusivo, ambos "YYYY-MM-DD" — gastos individuais (nao o
// resumo por categoria), usado pro fluxo de listar/editar gastos pelo WhatsApp.
export function getExpensesBetween(fromNumber: string, start: string, end: string, filters: ExpenseQueryFilters = {}): ExpenseListItem[] {
  const where = expenseFilterConditions(fromNumber, { ...filters, start, end });
  const limit = filters.limit !== undefined ? " LIMIT ?" : "";
  return db
    .prepare(
      `SELECT e.id, e.amount, e.description, e.date, c.name AS category, p.name AS payment_method, e.fixed_source
       FROM expenses e
       LEFT JOIN categories c ON c.id = e.category_id
       LEFT JOIN payment_methods p ON p.id = e.payment_method_id
       WHERE ${where.sql}
       ORDER BY e.date DESC, e.id DESC${limit}`
    )
    .all(...where.params, ...(filters.limit !== undefined ? [filters.limit] : [])) as unknown as ExpenseListItem[];
}

export function getExpensesForMonth(fromNumber: string, yearMonth: string): ExpenseListItem[] {
  return db
    .prepare(
      `SELECT e.id, e.amount, e.description, e.date, c.name AS category, p.name AS payment_method
       FROM expenses e
       LEFT JOIN categories c ON c.id = e.category_id
       LEFT JOIN payment_methods p ON p.id = e.payment_method_id
       WHERE e.from_number = ? AND strftime('%Y-%m', e.date) = ?
       ORDER BY e.date DESC, e.id DESC`
    )
    .all(fromNumber, yearMonth) as unknown as ExpenseListItem[];
}

// todos os gastos de um numero, sem limite de mes -- pra exportar em CSV
// (ex: declarar imposto de renda precisa do ano inteiro, nao so o mes atual).
export function getAllExpenses(fromNumber: string): ExpenseListItem[] {
  return db
    .prepare(
      `SELECT e.id, e.amount, e.description, e.date, c.name AS category, p.name AS payment_method
       FROM expenses e
       LEFT JOIN categories c ON c.id = e.category_id
       LEFT JOIN payment_methods p ON p.id = e.payment_method_id
       WHERE e.from_number = ?
       ORDER BY e.date DESC, e.id DESC`
    )
    .all(fromNumber) as unknown as ExpenseListItem[];
}

// busca por texto na descricao, em TODOS os meses (nao so o mes atual) -- pro
// campo de busca do dashboard, ja que a navegacao normal e so mes a mes.
// Filtra em JS com normalize() (ignora acento/maiuscula, igual findRecentExpense)
// em vez de LIKE puro no SQL, que nao ignoraria acento ("farmacia" nao acharia
// "Farmácia").
// achado da auditoria: so dava pra filtrar por texto, sem faixa de valor.
// minAmount/maxAmount sao opcionais e combinam em "E" com o texto (que
// tambem e opcional agora -- da pra buscar so por faixa de valor, sem digitar
// nada na descricao).
export function searchExpenses(fromNumber: string, query: string, options?: { minAmount?: number; maxAmount?: number }): ExpenseListItem[] {
  const target = normalize(query);
  const all = db
    .prepare(
      `SELECT e.id, e.amount, e.description, e.date, c.name AS category, p.name AS payment_method
       FROM expenses e
       LEFT JOIN categories c ON c.id = e.category_id
       LEFT JOIN payment_methods p ON p.id = e.payment_method_id
       WHERE e.from_number = ?
       ORDER BY e.date DESC, e.id DESC`
    )
    .all(fromNumber) as unknown as ExpenseListItem[];
  return all
    .filter((e) => !target || normalize(e.description).includes(target))
    .filter((e) => options?.minAmount === undefined || e.amount >= options.minAmount)
    .filter((e) => options?.maxAmount === undefined || e.amount <= options.maxAmount)
    .slice(0, 200);
}

export interface NamedTotal {
  name: string;
  total: number;
}

export function getCategoryTotalsForMonth(fromNumber: string, yearMonth: string): NamedTotal[] {
  return db
    .prepare(
      `SELECT COALESCE(c.name, 'Sem categoria') AS name, SUM(e.amount) AS total
       FROM expenses e
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE e.from_number = ? AND strftime('%Y-%m', e.date) = ?
       GROUP BY name
       ORDER BY total DESC`
    )
    .all(fromNumber, yearMonth) as unknown as NamedTotal[];
}

export function getPaymentMethodTotalsForMonth(fromNumber: string, yearMonth: string): NamedTotal[] {
  return db
    .prepare(
      `SELECT COALESCE(p.name, 'Não informado') AS name, SUM(e.amount) AS total
       FROM expenses e
       LEFT JOIN payment_methods p ON p.id = e.payment_method_id
       WHERE e.from_number = ? AND strftime('%Y-%m', e.date) = ?
       GROUP BY name
       ORDER BY total DESC`
    )
    .all(fromNumber, yearMonth) as unknown as NamedTotal[];
}

// meses que tem pelo menos 1 gasto desse numero, do mais recente pro mais antigo (pro seletor de mes)
export function getAvailableMonths(fromNumber: string): string[] {
  const rows = db
    .prepare(`SELECT DISTINCT strftime('%Y-%m', date) AS ym FROM expenses WHERE from_number = ? ORDER BY ym DESC`)
    .all(fromNumber) as unknown as { ym: string }[];
  return rows.map((r) => r.ym);
}

export interface ExpenseSummary {
  total: number;
  count: number;
  categoryTotals: NamedTotal[];
}

// start inclusivo, end exclusivo, ambos "YYYY-MM-DD". fromNumber/categoryId sao filtros opcionais.
export function getExpenseSummaryBetween(
  start: string,
  end: string,
  fromNumber?: string,
  categoryId?: number,
  paymentMethodId?: number,
  fixedOnly?: boolean
): ExpenseSummary {
  const conditions = ["e.date >= ?", "e.date < ?"];
  const params: (string | number)[] = [start, end];
  if (fromNumber) {
    conditions.push("e.from_number = ?");
    params.push(fromNumber);
  }
  if (categoryId) {
    conditions.push("e.category_id = ?");
    params.push(categoryId);
  }
  if (paymentMethodId) {
    conditions.push("e.payment_method_id = ?");
    params.push(paymentMethodId);
  }
  if (fixedOnly) conditions.push("e.fixed_source IS NOT NULL");

  const rows = db
    .prepare(
      `SELECT e.amount, COALESCE(c.name, 'Sem categoria') AS category
       FROM expenses e
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE ${conditions.join(" AND ")}`
    )
    .all(...params) as unknown as { amount: number; category: string }[];

  const total = rows.reduce((sum, r) => sum + r.amount, 0);
  const byCategory = new Map<string, number>();
  for (const r of rows) byCategory.set(r.category, (byCategory.get(r.category) ?? 0) + r.amount);
  const categoryTotals = [...byCategory.entries()]
    .map(([name, total]) => ({ name, total }))
    .sort((a, b) => b.total - a.total);

  return { total, count: rows.length, categoryTotals };
}

// Compra parcelada nao tem vinculo no banco -- cada parcela e um gasto normal com
// descricao "X (parcela i/N)" e data um mes depois da anterior (ver
// finalizeInstallmentExpense em router.ts). Dado UMA parcela, acha todas as do
// mesmo grupo: mesma descricao-base e N, e cada parcela j no mes esperado
// (mes da parcela dada + (j - i)) -- assim duas compras diferentes com o mesmo
// nome nao se misturam. Devolve as parcelas em ordem, ou null se o gasto nao e
// parcela (ou se so ele mesmo sobrou).
export function findInstallmentGroup(fromNumber: string, expenseId: number): ExpenseRecord[] | null {
  const target = getExpenseById(fromNumber, expenseId);
  if (!target) return null;
  const match = /^(.*) \(parcela (\d+)\/(\d+)\)$/.exec(target.description);
  if (!match) return null;
  const base = match[1];
  const targetIndex = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isInteger(total) || total < 2 || total > 120) return null;

  const [ty, tm] = target.date.slice(0, 10).split("-").map(Number);
  const monthIndex = (y: number, m: number) => y * 12 + (m - 1);
  const stmt = db.prepare(`SELECT * FROM expenses WHERE from_number = ? AND description = ?`);

  const group: ExpenseRecord[] = [];
  for (let j = 1; j <= total; j++) {
    const rows = stmt.all(fromNumber, `${base} (parcela ${j}/${total})`) as unknown as ExpenseRecord[];
    const wanted = monthIndex(ty, tm) + (j - targetIndex);
    const found = rows.find((row) => {
      const [y, m] = row.date.slice(0, 10).split("-").map(Number);
      return monthIndex(y, m) === wanted;
    });
    if (found) group.push(found);
  }
  return group.length >= 2 ? group : null;
}
