// Card 25: dia de fechamento do cartao e resumo da fatura que fechou. O "cartao" e qualquer forma de pagamento (payment_methods)
// com closing_day cadastrado -- a escolha e do cliente, sem validacao pelo nome. Datas sempre como texto YYYY-MM-DD (timeSP.ts).
import { db } from "../db";
import { formatBRL } from "../confirmation/preview";
import { classifyBillCheckinReply } from "../bills/checkinReply";
import { addDaysToDateString, effectiveDayOfMonth } from "../timeSP";
import { findPaymentMethodByName, findPaymentMethodMentionedIn, listPaymentMethods, NamedTotal, PaymentMethod } from "./service";
import { removeCardFromInvoicePaid } from "./pendingInvoicePaid";

export const MIN_CLOSING_DAY = 1;
export const MAX_CLOSING_DAY = 31;

export function isValidClosingDay(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MIN_CLOSING_DAY && value <= MAX_CLOSING_DAY;
}

// ---- cadastro ----------------------------------------------------------------------------------------------------

// grava (1 a 31) ou limpa (null) o dia de fechamento. false = dia invalido ou forma de pagamento que nao e desse numero (RN10).
export function setCardClosingDay(fromNumber: string, paymentMethodId: number, day: number | null): boolean {
  if (day !== null && !isValidClosingDay(day)) return false;
  const previous = getCardClosingDay(fromNumber, paymentMethodId);
  const result = db.prepare(`UPDATE payment_methods SET closing_day = ? WHERE id = ? AND from_number = ?`).run(day, paymentMethodId, fromNumber);
  // o fechamento muda o vencimento da fatura: a pergunta "ja pagou?" aberta falaria de uma fatura que mudou (Card 26)
  if (result.changes === 1 && previous !== day) removeCardFromInvoicePaid(fromNumber, paymentMethodId);
  return result.changes === 1;
}

export function getCardClosingDay(fromNumber: string, paymentMethodId: number): number | null {
  const row = db.prepare(`SELECT closing_day FROM payment_methods WHERE id = ? AND from_number = ?`).get(paymentMethodId, fromNumber) as
    | { closing_day: number | null }
    | undefined;
  return row?.closing_day ?? null;
}

// dia de fechamento de cada forma de pagamento do numero (so as que tem), pro painel
export function getClosingDays(fromNumber: string): Map<number, number> {
  const rows = db
    .prepare(`SELECT id, closing_day FROM payment_methods WHERE from_number = ? AND closing_day IS NOT NULL`)
    .all(fromNumber) as unknown as { id: number; closing_day: number }[];
  return new Map(rows.map((r) => [r.id, r.closing_day]));
}

const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();

// "o cartao nubank" / "cartão do Nubank" -> "nubank" (a IA as vezes devolve a palavra "cartao" junto do nome)
function stripCardWords(text: string): string {
  return normalize(text)
    .replace(/^(o|a)\s+/, "")
    .replace(/^cartao(\s+(de\s+credito|do|da|de))?\s+/, "")
    .trim();
}

// acha a forma de pagamento citada SEM criar nenhuma (premissa: erro de digitacao nao vira cartao novo). Ordem: nome exato,
// nome cadastrado contido no texto ("cartao nubank" acha "Nubank") e, por fim, um unico nome que contenha o texto ("roxo" acha "Cartão Roxo").
export function findCardForClosing(fromNumber: string, query: string): PaymentMethod | null {
  const text = query.trim();
  if (!text) return null;
  const exact = findPaymentMethodByName(fromNumber, text) ?? findPaymentMethodMentionedIn(fromNumber, text);
  if (exact) return exact;
  const containing = cardsContaining(fromNumber, text);
  return containing.length === 1 ? containing[0] : null;
}

function cardsContaining(fromNumber: string, query: string): PaymentMethod[] {
  const core = stripCardWords(query);
  if (core.length < 3) return [];
  return listPaymentMethods(fromNumber).filter((m) => normalize(m.name).includes(core));
}

// o texto casa com MAIS DE UM cartao ("cartão" com "Cartão de crédito" e "Cartão de débito"): devolve os candidatos pra perguntar qual
export function ambiguousCards(fromNumber: string, query: string): PaymentMethod[] {
  const text = query.trim();
  if (!text || findPaymentMethodByName(fromNumber, text) || findPaymentMethodMentionedIn(fromNumber, text)) return [];
  const containing = cardsContaining(fromNumber, text);
  return containing.length > 1 ? containing : [];
}

export const ambiguousCardText = (query: string, cards: PaymentMethod[]) =>
  `Achei mais de um cartão com "${query.trim()}": ${cards.map((c) => c.name).join(", ")}. Qual deles? Me manda de novo com o nome, ex: "${cards[0].name}".`;

// ---- textos do cadastro pelo WhatsApp ----------------------------------------------------------------------------

export const CLOSING_DAY_INVALID_TEXT = "O dia de fechamento precisa ser um número de 1 a 31.";
export const CLOSING_ASK_CARD_TEXT = 'Qual cartão? Me diga, ex: "o cartão Nubank fecha dia 10".';

export function cardNotFoundText(query: string, methods: PaymentMethod[]): string {
  const list = methods.length ? `Seus cartões: ${methods.map((m) => m.name).join(", ")}.` : "Você ainda não tem nenhuma forma de pagamento cadastrada.";
  return `Não achei o cartão "${query.trim()}". ${list}`;
}

export function cardClosingSavedText(cardName: string, day: number): string {
  const shortMonths = day > 28 ? `
Nos meses que não têm dia ${day}, a fatura fecha no último dia do mês.` : "";
  return `✅ Fechamento do cartão *${cardName}* salvo: dia ${day}.
Todo dia ${day}, à noite, te mando o resumo da fatura.${shortMonths}`;
}

export const cardClosingRemovedText = (cardName: string) => `✅ Pronto, não vou mais enviar o resumo da fatura do *${cardName}*.`;
export const cardClosingNotSetText = (cardName: string) => `O cartão *${cardName}* não tem dia de fechamento cadastrado, então não estou enviando o resumo da fatura dele.`;

// ---- ciclo da fatura (puro) ------------------------------------------------------------------------------------

export interface InvoiceCycle {
  start: string; // primeiro dia do ciclo, inclusive
  end: string; // dia do fechamento, inclusive (RN02: compra no dia do fechamento entra nesta fatura)
}

const previousYearMonth = (date: string): string => {
  const [y, m] = date.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

// data efetiva do fechamento no mes "YYYY-MM": dia 31 em abril = 30/04, em fevereiro = 28 ou 29 (RN03)
export function closingDateInMonth(closingDay: number, yearMonth: string): string {
  return `${yearMonth}-${String(effectiveDayOfMonth(closingDay, yearMonth)).padStart(2, "0")}`;
}

// a data e o dia em que a fatura fecha?
export function isClosingDate(closingDay: number, date: string): boolean {
  return closingDateInMonth(closingDay, date.slice(0, 7)) === date;
}

// a fatura que fecha em closingDate cobre do dia seguinte ao fechamento efetivo do mes anterior ate closingDate, inclusive
export function getCardInvoiceCycle(closingDay: number, closingDate: string): InvoiceCycle {
  const previousClosing = closingDateInMonth(closingDay, previousYearMonth(closingDate));
  return { start: addDaysToDateString(previousClosing, 1), end: closingDate };
}

// o ciclo imediatamente anterior (mesmo dia de fechamento): termina na vespera do inicio deste
export function previousInvoiceCycle(closingDay: number, cycle: InvoiceCycle): InvoiceCycle {
  return getCardInvoiceCycle(closingDay, addDaysToDateString(cycle.start, -1));
}

// ---- resumo do ciclo -------------------------------------------------------------------------------------------

export interface CardInvoiceSummary {
  total: number;
  count: number;
  categoryTotals: NamedTotal[]; // maior primeiro
  installmentCount: number; // parcelas (de compra parcelada) que caem no ciclo
  installmentTotal: number;
}

// cada parcela de compra parcelada ja e um gasto proprio, com a data do mes dela e a descricao "X (parcela i/N)" (RN04)
const INSTALLMENT_RE = /\(parcela \d+\/\d+\)$/;

// Cards 28 e 29: lancamentos do cartao (parcelas e compras ja gravadas) com data em [start, end] (end inclusivo; null = sem fim).
// UMA regra pros lancamentos futuros do limite (Card 28, parte c) e pra projecao das proximas faturas (Card 29).
export interface CardEntriesTotal {
  total: number;
  count: number;
  installments: number; // quantos desses lancamentos sao parcelas de compra parcelada
}

export function sumCardEntries(fromNumber: string, paymentMethodId: number, start: string, end: string | null): CardEntriesTotal {
  const rows = (
    end === null
      ? db.prepare(`SELECT amount, description FROM expenses WHERE from_number = ? AND payment_method_id = ? AND date >= ?`).all(fromNumber, paymentMethodId, start)
      : db
          .prepare(`SELECT amount, description FROM expenses WHERE from_number = ? AND payment_method_id = ? AND date >= ? AND date < ?`)
          .all(fromNumber, paymentMethodId, start, addDaysToDateString(end, 1))
  ) as unknown as { amount: number; description: string }[];
  return {
    total: rows.reduce((sum, r) => sum + r.amount, 0),
    count: rows.length,
    installments: rows.filter((r) => INSTALLMENT_RE.test(r.description)).length,
  };
}

export function getCardInvoiceSummary(fromNumber: string, paymentMethodId: number, cycle: InvoiceCycle): CardInvoiceSummary {
  // fim exclusivo no dia seguinte ao fechamento: vale tambem pra data gravada com horario
  const rows = db
    .prepare(
      `SELECT e.amount, e.description, COALESCE(c.name, 'Sem categoria') AS category
       FROM expenses e
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE e.from_number = ? AND e.date >= ? AND e.date < ? AND e.payment_method_id = ?`
    )
    .all(fromNumber, cycle.start, addDaysToDateString(cycle.end, 1), paymentMethodId) as unknown as {
    amount: number;
    description: string;
    category: string;
  }[];

  let total = 0;
  let installmentCount = 0;
  let installmentTotal = 0;
  const byCategory = new Map<string, number>();
  for (const r of rows) {
    total += r.amount;
    byCategory.set(r.category, (byCategory.get(r.category) ?? 0) + r.amount);
    if (INSTALLMENT_RE.test(r.description)) {
      installmentCount++;
      installmentTotal += r.amount;
    }
  }
  const categoryTotals = [...byCategory.entries()].map(([name, value]) => ({ name, total: value })).sort((a, b) => b.total - a.total);
  return { total, count: rows.length, categoryTotals, installmentCount, installmentTotal };
}

// ---- texto da fatura (secao 9 do card) -------------------------------------------------------------------------

export const MAX_INVOICE_CATEGORIES = 5; // ate 5 itens na linha de categorias; passou disso, o resto soma em "Outros"
const OTHERS = "Outros";

const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;

function categoriesLine(categoryTotals: NamedTotal[]): string {
  const isOthers = (name: string) => normalize(name) === normalize(OTHERS);
  const named = categoryTotals.filter((c) => !isOthers(c.name));
  let others = categoryTotals.filter((c) => isOthers(c.name)).reduce((sum, c) => sum + c.total, 0);
  let shown = named;
  if (named.length + (others > 0 ? 1 : 0) > MAX_INVOICE_CATEGORIES) {
    shown = named.slice(0, MAX_INVOICE_CATEGORIES - 1);
    others += named.slice(MAX_INVOICE_CATEGORIES - 1).reduce((sum, c) => sum + c.total, 0);
  }
  const items = shown.map((c) => `${c.name} ${formatBRL(c.total)}`);
  if (others > 0) items.push(`${OTHERS} ${formatBRL(others)}`);
  return `🏷️ ${items.join(" · ")}`;
}

function changeText(current: number, previous: number): string {
  const pct = Math.round(((current - previous) / previous) * 100);
  return pct > 0 ? `+${pct}%` : `${pct}%`;
}

export interface CardInvoiceTextParams {
  cardName: string;
  cycle: InvoiceCycle;
  summary: CardInvoiceSummary;
  previousTotal?: number; // total da fatura anterior do mesmo cartao; so aparece quando > 0 (RN11)
  dueDate?: string | null; // vencimento desta fatura, quando o cartao tem dia de vencimento (Card 26)
}

export function buildCardInvoiceText({ cardName, cycle, summary, previousTotal, dueDate }: CardInvoiceTextParams): string {
  const lines = [`💳 Fatura do *${cardName}* fechou`, `📅 ${shortDate(cycle.start)} a ${shortDate(cycle.end)}`];
  if (dueDate) lines.push(`📆 Vence dia ${shortDate(dueDate)}`);
  lines.push(
    `💰 Total: ${formatBRL(summary.total)} (${summary.count} ${summary.count === 1 ? "compra" : "compras"})`
  );
  if (summary.categoryTotals.length) lines.push(categoriesLine(summary.categoryTotals));
  if (summary.installmentCount > 0) lines.push(`📦 Parcelas neste ciclo: ${summary.installmentCount} (${formatBRL(summary.installmentTotal)})`);
  if (previousTotal !== undefined && previousTotal > 0) lines.push(`📊 Fatura anterior: ${formatBRL(previousTotal)} (${changeText(summary.total, previousTotal)})`);
  return lines.join("\n");
}

// ---- rotina: quem fecha hoje e o registro de "fatura enviada" (RN06) -------------------------------------------

export interface ClosingCard {
  id: number;
  from_number: string;
  name: string;
  closing_day: number;
  due_day: number | null;
}

// cartoes (de todos os numeros) cujo fechamento EFETIVO cai nesta data -- com o dia vigente agora (RN09)
export function listCardsClosingOn(date: string): ClosingCard[] {
  const rows = db
    .prepare(`SELECT id, from_number, name, closing_day, due_day FROM payment_methods WHERE closing_day IS NOT NULL ORDER BY from_number, name`)
    .all() as unknown as ClosingCard[];
  return rows.filter((r) => isValidClosingDay(r.closing_day) && isClosingDate(r.closing_day, date));
}

export const invoiceSentKey = (fromNumber: string, paymentMethodId: number, closingDate: string) => `fatura:${fromNumber}:${paymentMethodId}:${closingDate}`;

export function wasInvoiceSent(fromNumber: string, paymentMethodId: number, closingDate: string): boolean {
  return db.prepare(`SELECT 1 FROM app_meta WHERE key = ?`).get(invoiceSentKey(fromNumber, paymentMethodId, closingDate)) !== undefined;
}

export function markInvoiceSent(fromNumber: string, paymentMethodId: number, closingDate: string, now: Date) {
  db.prepare(`INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)`).run(invoiceSentKey(fromNumber, paymentMethodId, closingDate), now.toISOString());
}

// ==== Card 26: dia de vencimento da fatura e o "ja paguei" ======================================================

// grava (1 a 31) ou limpa (null) o dia de vencimento. Mesmas regras do fechamento (1 a 31, so do proprio numero).
export function setCardDueDay(fromNumber: string, paymentMethodId: number, day: number | null): boolean {
  if (day !== null && !isValidClosingDay(day)) return false;
  const previous = getCardDueDay(fromNumber, paymentMethodId);
  const result = db.prepare(`UPDATE payment_methods SET due_day = ? WHERE id = ? AND from_number = ?`).run(day, paymentMethodId, fromNumber);
  // trocou ou tirou o vencimento: a pergunta "ja pagou?" aberta deste cartao falaria de outro vencimento -- sai da fila
  if (result.changes === 1 && previous !== day) removeCardFromInvoicePaid(fromNumber, paymentMethodId);
  return result.changes === 1;
}

export function getCardDueDay(fromNumber: string, paymentMethodId: number): number | null {
  const row = db.prepare(`SELECT due_day FROM payment_methods WHERE id = ? AND from_number = ?`).get(paymentMethodId, fromNumber) as
    | { due_day: number | null }
    | undefined;
  return row?.due_day ?? null;
}

// dia de vencimento de cada forma de pagamento do numero (so as que tem), pro painel
export function getDueDays(fromNumber: string): Map<number, number> {
  const rows = db
    .prepare(`SELECT id, due_day FROM payment_methods WHERE from_number = ? AND due_day IS NOT NULL`)
    .all(fromNumber) as unknown as { id: number; due_day: number }[];
  return new Map(rows.map((r) => [r.id, r.due_day]));
}

// "YYYY-MM" + N meses
export function addMonths(yearMonth: string, months: number): string {
  const [y, m] = yearMonth.split("-").map(Number);
  const index = y * 12 + (m - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

// RN01: a fatura que fecha em closingDate vence no primeiro dia DEPOIS do fechamento cujo dia seja o dueDay (mes curto: ultimo dia do mes).
// Vencimento no mesmo dia do fechamento vai pro mes seguinte. closingDay e o dia cadastrado (so documenta de qual fechamento se trata).
export function getCardInvoiceDueDate(closingDay: number, dueDay: number, closingDate: string): string {
  void closingDay;
  const sameMonth = closingDateInMonth(dueDay, closingDate.slice(0, 7));
  return sameMonth > closingDate ? sameMonth : closingDateInMonth(dueDay, addMonths(closingDate.slice(0, 7), 1));
}

// sem fechamento cadastrado: o proximo dia (hoje ou depois) cujo dia seja o dueDay, com a mesma regra de mes curto
export function getNextDueDate(dueDay: number, today: string): string {
  const thisMonth = closingDateInMonth(dueDay, today.slice(0, 7));
  return thisMonth >= today ? thisMonth : closingDateInMonth(dueDay, addMonths(today.slice(0, 7), 1));
}

export function markCardInvoicePaid(fromNumber: string, paymentMethodId: number, dueDate: string): boolean {
  const result = db
    .prepare(`INSERT OR IGNORE INTO card_invoice_payments (from_number, payment_method_id, due_date) VALUES (?, ?, ?)`)
    .run(fromNumber, paymentMethodId, dueDate);
  return result.changes === 1;
}

// a data que identifica a fatura em card_invoice_payments.due_date: o vencimento; sem dia de vencimento cadastrado, o fechamento (assim a
// fatura de um cartao sem vencimento tambem pode ser marcada como paga e deixa de ocupar o limite na hora, Card 28)
export function invoicePaymentDate(card: { closing_day: number; due_day: number | null }, closingDate: string): string {
  return card.due_day !== null ? getCardInvoiceDueDate(card.closing_day, card.due_day, closingDate) : closingDate;
}

export function isCardInvoicePaid(fromNumber: string, paymentMethodId: number, dueDate: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM card_invoice_payments WHERE from_number = ? AND payment_method_id = ? AND due_date = ?`).get(fromNumber, paymentMethodId, dueDate) !==
    undefined
  );
}

// lembretes: ate 2 dias antes do vencimento; o aviso de atraso vale ate 3 dias depois
export const DUE_REMINDER_DAYS_BEFORE = 2;
export const DUE_LATE_MAX_DAYS = 3;

export interface OpenInvoice {
  paymentMethodId: number;
  cardName: string;
  dueDate: string;
  closingDate: string | null; // sem fechamento cadastrado: null (lembrete sem valor)
  cycle: InvoiceCycle | null;
  total: number | null; // total atual do ciclo (RN02); null sem fechamento
}

interface DueCardRow {
  id: number;
  name: string;
  closing_day: number | null;
  due_day: number;
}

// datas de vencimento (de uma fatura deste cartao) que caem em [hoje - 3, hoje + 2]; com fechamento, so de fatura ja fechada (F < hoje, RN03)
function candidateInvoices(card: DueCardRow, today: string): { dueDate: string; closingDate: string | null }[] {
  const from = addDaysToDateString(today, -DUE_LATE_MAX_DAYS);
  const to = addDaysToDateString(today, DUE_REMINDER_DAYS_BEFORE);
  const found = new Map<string, string | null>();
  const month = today.slice(0, 7);
  if (isValidClosingDay(card.closing_day)) {
    for (const offset of [-2, -1, 0]) {
      const closingDate = closingDateInMonth(card.closing_day, addMonths(month, offset));
      const dueDate = getCardInvoiceDueDate(card.closing_day, card.due_day, closingDate);
      if (closingDate < today && dueDate >= from && dueDate <= to) found.set(dueDate, closingDate);
    }
  } else {
    for (const offset of [-1, 0, 1]) {
      const dueDate = closingDateInMonth(card.due_day, addMonths(month, offset));
      if (dueDate >= from && dueDate <= to) found.set(dueDate, null);
    }
  }
  return [...found.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([dueDate, closingDate]) => ({ dueDate, closingDate }));
}

// faturas em aberto do numero com vencimento de hoje - 3 dias ate hoje + 2: nao pagas e, com fechamento, com total > 0 (RN03)
export function getOpenInvoices(fromNumber: string, today: string): OpenInvoice[] {
  const cards = db
    .prepare(`SELECT id, name, closing_day, due_day FROM payment_methods WHERE from_number = ? AND due_day IS NOT NULL ORDER BY name`)
    .all(fromNumber) as unknown as DueCardRow[];
  const open: OpenInvoice[] = [];
  for (const card of cards) {
    if (!isValidClosingDay(card.due_day)) continue;
    for (const { dueDate, closingDate } of candidateInvoices(card, today)) {
      if (isCardInvoicePaid(fromNumber, card.id, dueDate)) continue;
      let cycle: InvoiceCycle | null = null;
      let total: number | null = null;
      if (closingDate && card.closing_day !== null) {
        cycle = getCardInvoiceCycle(card.closing_day, closingDate);
        total = getCardInvoiceSummary(fromNumber, card.id, cycle).total;
        if (total <= 0) continue; // nada a pagar
      }
      open.push({ paymentMethodId: card.id, cardName: card.name, dueDate, closingDate, cycle, total });
    }
  }
  return open;
}

// numeros com pelo menos um cartao com vencimento (a rotina percorre so esses)
export function listNumbersWithDueDay(): string[] {
  const rows = db.prepare(`SELECT DISTINCT from_number FROM payment_methods WHERE due_day IS NOT NULL ORDER BY from_number`).all() as unknown as { from_number: string }[];
  return rows.map((r) => r.from_number);
}

// ---- textos do vencimento (Card 26) ------------------------------------------------------------------------------

export const DUE_DAY_INVALID_TEXT = "O dia de vencimento precisa ser um número de 1 a 31.";
export const DUE_ASK_CARD_TEXT = 'Qual cartão? Me diga, ex: "o cartão Nubank vence dia 17".';

export function cardDueSavedText(cardName: string, day: number, hasClosing: boolean): string {
  const noClosing = hasClosing
    ? ""
    : `\nVou te lembrar do vencimento, mas sem o valor da fatura. Pra eu mostrar o valor, cadastre também o fechamento: "o cartão ${cardName} fecha dia 10".`;
  return `✅ Vencimento do cartão *${cardName}* salvo: dia ${day}. Te aviso 2 dias antes, na véspera e no dia.${noClosing}`;
}

export const cardDueRemovedText = (cardName: string) => `✅ Pronto, não vou mais te lembrar do vencimento da fatura do *${cardName}*.`;
export const cardDueNotSetText = (cardName: string) => `O cartão *${cardName}* não tem dia de vencimento cadastrado.`;

// qual aviso: 2 dias antes, vespera, no dia ou o unico de atraso (ate 3 dias depois)
export type DueReminderType = "d2" | "d1" | "d0" | "late";

export const INVOICE_PAID_OPTIONS = "1 ✅ Já paguei\n2 ⏰ Ainda não";

export interface InvoiceReminderParams {
  cardName: string;
  dueDate: string;
  closingDate: string | null;
  total: number | null;
  type: DueReminderType;
}

export function buildInvoiceReminderText({ cardName, dueDate, closingDate, total, type }: InvoiceReminderParams): string {
  const due = shortDate(dueDate);
  const head =
    type === "d2"
      ? `💳 A fatura do *${cardName}* vence em 2 dias (${due})`
      : type === "d1"
        ? `💳 A fatura do *${cardName}* vence amanhã (${due})`
        : type === "d0"
          ? `🔔 A fatura do *${cardName}* vence HOJE (${due}).`
          : `⚠️ A fatura do *${cardName}* venceu em ${due} e ainda está em aberto.`;
  const lines = [head];
  if (total !== null && total > 0) lines.push(`💰 ${formatBRL(total)}${closingDate ? ` (fechada em ${shortDate(closingDate)})` : ""}`);
  lines.push("Já pagou?", INVOICE_PAID_OPTIONS);
  return lines.join("\n");
}

// a pergunta de novo (fila: outra pergunta acabou de ser resolvida e esta vira a da vez)
export const invoicePaidQuestionAgain = (cardName: string, dueDate: string) =>
  `Sobre a fatura do *${cardName}* (vence ${shortDate(dueDate)}): já pagou?\n${INVOICE_PAID_OPTIONS}`;

export const invoicePaidRepeatText = (cardName: string) => `Não entendi 🤔 Sobre a fatura do *${cardName}*, responde *1* ou *2*:\n${INVOICE_PAID_OPTIONS}`;

export const invoicePaidDoneText = (cardName: string) => `✅ Fatura do *${cardName}* marcada como paga. Não te aviso mais dela.`;

// "2 ainda nao": a fatura continua em aberto; diz o que ainda vem (RN08)
export function invoiceNotYetText(cardName: string, type: DueReminderType): string {
  const next =
    type === "d2" || type === "d1"
      ? "Te lembro de novo amanhã."
      : type === "d0"
        ? "Se ela passar do vencimento sem pagamento, te aviso mais uma vez."
        : "Não vou mais te avisar dela.";
  return `Combinado, a fatura do *${cardName}* continua em aberto. ${next}`;
}

export type InvoicePaidReply = "paid" | "not_yet" | "unclear";

// leitura exata da resposta (numero ou frase clara), com o vocabulario do "ja pagou?" das contas fixas; "3"/"pular" nao existe aqui
export function classifyInvoicePaidReply(text: string): InvoicePaidReply {
  const reply = classifyBillCheckinReply(text);
  return reply === "paid" ? "paid" : reply === "snooze" ? "not_yet" : "unclear";
}

// ---- rotina do vencimento: qual aviso cabe hoje e o registro de "aviso enviado" (Card 26, RN05) ----------------

const dayNumber = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
};

// 2 dias antes, vespera, no dia, ou o unico aviso de atraso (1 a 3 dias depois); fora disso, nenhum
export function dueReminderType(dueDate: string, today: string): DueReminderType | null {
  const daysLeft = dayNumber(dueDate) - dayNumber(today);
  if (daysLeft === DUE_REMINDER_DAYS_BEFORE) return "d2";
  if (daysLeft === 1) return "d1";
  if (daysLeft === 0) return "d0";
  if (daysLeft < 0 && daysLeft >= -DUE_LATE_MAX_DAYS) return "late";
  return null;
}

export const dueReminderKey = (fromNumber: string, paymentMethodId: number, dueDate: string, type: DueReminderType) =>
  `fatura_venc:${fromNumber}:${paymentMethodId}:${dueDate}:${type}`;

export function wasDueReminderSent(fromNumber: string, paymentMethodId: number, dueDate: string, type: DueReminderType): boolean {
  return db.prepare(`SELECT 1 FROM app_meta WHERE key = ?`).get(dueReminderKey(fromNumber, paymentMethodId, dueDate, type)) !== undefined;
}

export function markDueReminderSent(fromNumber: string, paymentMethodId: number, dueDate: string, type: DueReminderType, now: Date) {
  db.prepare(`INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)`).run(dueReminderKey(fromNumber, paymentMethodId, dueDate, type), now.toISOString());
}

// ==== Card 27: consulta da fatura sob demanda ("quanto esta minha fatura do Nubank?") ============================
// Somente leitura (RN10): nao grava nada, nao abre pergunta e nao mexe nos lembretes nem no resumo automatico.

// ciclo aberto: o que fecha na proxima data E >= hoje (no dia do fechamento, ainda e o que fecha hoje)
export function getOpenInvoiceCycle(closingDay: number, today: string): InvoiceCycle {
  const thisMonth = closingDateInMonth(closingDay, today.slice(0, 7));
  return getCardInvoiceCycle(closingDay, thisMonth >= today ? thisMonth : closingDateInMonth(closingDay, addMonths(today.slice(0, 7), 1)));
}

// ultima fatura fechada: a do fechamento mais recente < hoje
export function getLastClosedInvoiceCycle(closingDay: number, today: string): InvoiceCycle {
  const thisMonth = closingDateInMonth(closingDay, today.slice(0, 7));
  return getCardInvoiceCycle(closingDay, thisMonth < today ? thisMonth : closingDateInMonth(closingDay, addMonths(today.slice(0, 7), -1)));
}

export type InvoiceQueryWhich = "current" | "last";

export interface InvoiceQueryCard {
  id: number;
  name: string;
  closing_day: number;
  due_day: number | null;
}

// cartoes do numero com fechamento cadastrado (os unicos que tem fatura)
export function listInvoiceCards(fromNumber: string): InvoiceQueryCard[] {
  return db
    .prepare(`SELECT id, name, closing_day, due_day FROM payment_methods WHERE from_number = ? AND closing_day IS NOT NULL ORDER BY name`)
    .all(fromNumber) as unknown as InvoiceQueryCard[];
}

export const MAX_INVOICE_QUERY_CARDS = 5;

export const noClosingForQueryText = (cardName: string) =>
  `O cartão *${cardName}* não tem dia de fechamento cadastrado. Cadastre assim: "o cartão ${cardName} fecha dia 10".`;
export const NO_INVOICE_CARDS_TEXT =
  'Nenhum cartão seu tem dia de fechamento cadastrado ainda, então não consigo calcular a fatura. Cadastre assim: "o cartão Nubank fecha dia 10".';

function closesInText(closingDate: string, today: string): string {
  const days = dayNumber(closingDate) - dayNumber(today);
  if (days === 0) return "fecha hoje";
  if (days === 1) return "fecha amanhã";
  return `fecha em ${days} dias (dia ${shortDate(closingDate)})`;
}

// "agora 32% menor, até agora" -- a fatura aberta e sempre parcial (RN07)
function partialComparison(current: number, previous: number): string {
  const pct = Math.round(((current - previous) / previous) * 100);
  const how = pct < 0 ? `agora ${-pct}% menor` : pct > 0 ? `agora ${pct}% maior` : "igual";
  return `📊 Fatura anterior: ${formatBRL(previous)} (${how}, até agora)`;
}

function summaryLines(summary: CardInvoiceSummary): string[] {
  const lines: string[] = [];
  if (summary.categoryTotals.length) lines.push(categoriesLine(summary.categoryTotals));
  if (summary.installmentCount > 0) lines.push(`📦 Parcelas neste ciclo: ${summary.installmentCount} (${formatBRL(summary.installmentTotal)})`);
  return lines;
}

const purchases = (count: number) => `${count} ${count === 1 ? "compra" : "compras"}`;

// linha extra por cartao (Card 28: "💳 Limite disponível: ..."), fornecida por quem chama -- o calculo do limite mora em cardLimit.ts,
// que ja depende deste arquivo (assim nao ha import circular)
export type InvoiceExtraLine = (paymentMethodId: number) => string | null;

// um bloco da consulta pra um cartao com fechamento (RN01 a RN07)
export function buildCardInvoiceQueryText(fromNumber: string, card: InvoiceQueryCard, which: InvoiceQueryWhich, today: string, extraLine?: InvoiceExtraLine): string {
  const text = invoiceQueryBlock(fromNumber, card, which, today);
  const extra = extraLine?.(card.id);
  return extra ? `${text}\n${extra}` : text;
}

function invoiceQueryBlock(fromNumber: string, card: InvoiceQueryCard, which: InvoiceQueryWhich, today: string): string {
  if (which === "current") {
    const cycle = getOpenInvoiceCycle(card.closing_day, today);
    const summary = getCardInvoiceSummary(fromNumber, card.id, cycle);
    if (summary.count === 0) return `Sua fatura do *${card.name}* (${shortDate(cycle.start)} a ${shortDate(cycle.end)}) está zerada até agora.`;
    const lines = [
      `💳 Fatura do *${card.name}* (parcial)`,
      `📅 ${shortDate(cycle.start)} a ${shortDate(cycle.end)} · ${closesInText(cycle.end, today)}`,
      `💰 ${formatBRL(summary.total)} até agora (${purchases(summary.count)})`,
      ...summaryLines(summary),
    ];
    if (card.due_day !== null) lines.push(`📆 Vence dia ${shortDate(getCardInvoiceDueDate(card.closing_day, card.due_day, cycle.end))}`);
    const previous = getCardInvoiceSummary(fromNumber, card.id, previousInvoiceCycle(card.closing_day, cycle));
    if (previous.total > 0) lines.push(partialComparison(summary.total, previous.total));
    return lines.join("\n");
  }

  const cycle = getLastClosedInvoiceCycle(card.closing_day, today);
  const summary = getCardInvoiceSummary(fromNumber, card.id, cycle);
  if (summary.count === 0) return `Ainda não tenho uma fatura fechada do *${card.name}* com gastos.`;
  const lines = [
    `💳 Fatura do *${card.name}* (fechada em ${shortDate(cycle.end)})`,
    `📅 ${shortDate(cycle.start)} a ${shortDate(cycle.end)}`,
    `💰 ${formatBRL(summary.total)} (${purchases(summary.count)})`,
    ...summaryLines(summary),
  ];
  if (card.due_day !== null) {
    const dueDate = getCardInvoiceDueDate(card.closing_day, card.due_day, cycle.end);
    const due = shortDate(dueDate);
    if (isCardInvoicePaid(fromNumber, card.id, dueDate)) lines.push(`📆 ${dueDate < today ? "Venceu" : "Vence"} dia ${due} · ✅ paga`);
    else if (dueDate < today) lines.push(`📆 Venceu em ${due} e está em aberto`);
    else lines.push(`📆 Vence dia ${due} · ⏳ em aberto`);
  } else if (isCardInvoicePaid(fromNumber, card.id, cycle.end)) {
    lines.push("✅ paga"); // sem vencimento, a fatura e identificada pelo fechamento (invoicePaymentDate)
  }
  return lines.join("\n");
}

// sem cartao citado: um bloco por cartao com fechamento, no maximo 5; os demais viram "e mais N cartões: ..." (RN04)
export function buildAllCardsInvoiceText(fromNumber: string, which: InvoiceQueryWhich, today: string, extraLine?: InvoiceExtraLine): string {
  const cards = listInvoiceCards(fromNumber);
  if (cards.length === 0) return NO_INVOICE_CARDS_TEXT;
  const shown = cards.slice(0, MAX_INVOICE_QUERY_CARDS);
  const blocks = shown.map((card) => buildCardInvoiceQueryText(fromNumber, card, which, today, extraLine));
  const rest = cards.slice(MAX_INVOICE_QUERY_CARDS);
  if (rest.length) blocks.push(`e mais ${rest.length} ${rest.length === 1 ? "cartão" : "cartões"}: ${rest.map((c) => c.name).join(", ")}`);
  return blocks.join("\n\n");
}

export function getInvoiceCard(fromNumber: string, paymentMethodId: number): InvoiceQueryCard | { id: number; name: string; closing_day: null } | null {
  const row = db.prepare(`SELECT id, name, closing_day, due_day FROM payment_methods WHERE id = ? AND from_number = ?`).get(paymentMethodId, fromNumber) as
    | { id: number; name: string; closing_day: number | null; due_day: number | null }
    | undefined;
  if (!row) return null;
  return row.closing_day === null ? { id: row.id, name: row.name, closing_day: null } : (row as InvoiceQueryCard);
}

// ---- "paguei a fatura do Nubank": marca a ultima fatura fechada como paga, sem lancar nada (Cards 26 e 28) -----------

export interface MarkLastPaidResult {
  status: "paid" | "already_paid" | "empty";
  cycle: InvoiceCycle;
  paymentDate: string;
  total: number;
}

export function markLastClosedInvoicePaid(fromNumber: string, card: InvoiceQueryCard, today: string): MarkLastPaidResult {
  const cycle = getLastClosedInvoiceCycle(card.closing_day, today);
  const paymentDate = invoicePaymentDate(card, cycle.end);
  const total = getCardInvoiceSummary(fromNumber, card.id, cycle).total;
  if (total <= 0) return { status: "empty", cycle, paymentDate, total };
  if (!markCardInvoicePaid(fromNumber, card.id, paymentDate)) return { status: "already_paid", cycle, paymentDate, total };
  removeCardFromInvoicePaid(fromNumber, card.id); // a pergunta "ja pagou?" aberta desse cartao ja foi respondida
  return { status: "paid", cycle, paymentDate, total };
}

export function markLastPaidText(cardName: string, result: MarkLastPaidResult): string {
  const closed = shortDate(result.cycle.end);
  if (result.status === "empty") return `Ainda não tenho uma fatura fechada do *${cardName}* com gastos.`;
  if (result.status === "already_paid") return `A fatura do *${cardName}* que fechou em ${closed} já estava marcada como paga.`;
  return `✅ Fatura do *${cardName}* que fechou em ${closed} (${formatBRL(result.total)}) marcada como paga. Não lancei nenhum gasto: as compras dela já estão registradas.`;
}

export const whichCardToPayText = (cards: InvoiceQueryCard[]) =>
  `De qual cartão? ${cards.map((c) => c.name).join(", ")}. Ex: "paguei a fatura do ${cards[0].name}".`;
