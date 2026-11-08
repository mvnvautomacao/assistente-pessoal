// Card 25: dia de fechamento do cartao e resumo da fatura que fechou. O "cartao" e qualquer forma de pagamento (payment_methods)
// com closing_day cadastrado -- a escolha e do cliente, sem validacao pelo nome. Datas sempre como texto YYYY-MM-DD (timeSP.ts).
import { db } from "../db";
import { formatBRL } from "../confirmation/preview";
import { addDaysToDateString, effectiveDayOfMonth } from "../timeSP";
import { findPaymentMethodByName, findPaymentMethodMentionedIn, listPaymentMethods, NamedTotal, PaymentMethod } from "./service";

export const MIN_CLOSING_DAY = 1;
export const MAX_CLOSING_DAY = 31;

export function isValidClosingDay(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MIN_CLOSING_DAY && value <= MAX_CLOSING_DAY;
}

// ---- cadastro ----------------------------------------------------------------------------------------------------

// grava (1 a 31) ou limpa (null) o dia de fechamento. false = dia invalido ou forma de pagamento que nao e desse numero (RN10).
export function setCardClosingDay(fromNumber: string, paymentMethodId: number, day: number | null): boolean {
  if (day !== null && !isValidClosingDay(day)) return false;
  const result = db.prepare(`UPDATE payment_methods SET closing_day = ? WHERE id = ? AND from_number = ?`).run(day, paymentMethodId, fromNumber);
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
  const core = stripCardWords(text);
  if (core.length < 3) return null;
  const containing = listPaymentMethods(fromNumber).filter((m) => normalize(m.name).includes(core));
  return containing.length === 1 ? containing[0] : null;
}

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
}

export function buildCardInvoiceText({ cardName, cycle, summary, previousTotal }: CardInvoiceTextParams): string {
  const lines = [
    `💳 Fatura do *${cardName}* fechou`,
    `📅 ${shortDate(cycle.start)} a ${shortDate(cycle.end)}`,
    `💰 Total: ${formatBRL(summary.total)} (${summary.count} ${summary.count === 1 ? "compra" : "compras"})`,
  ];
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
}

// cartoes (de todos os numeros) cujo fechamento EFETIVO cai nesta data -- com o dia vigente agora (RN09)
export function listCardsClosingOn(date: string): ClosingCard[] {
  const rows = db
    .prepare(`SELECT id, from_number, name, closing_day FROM payment_methods WHERE closing_day IS NOT NULL ORDER BY from_number, name`)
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
