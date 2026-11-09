// Card 29: projecao das proximas faturas do cartao -- o que JA esta comprometido em cada fatura depois da aberta: lancamentos gravados com data
// no ciclo (parcelas futuras, compras agendadas) e gastos fixos no cartao ainda nao lancados ("previstos"). Nao estima compras novas.
// Reaproveita o ciclo e o vencimento dos Cards 25 e 26 e a soma de lancamentos do Card 28 (sumCardEntries). Somente leitura (RN10).
import { db } from "../db";
import { formatBRL } from "../confirmation/preview";
import { effectiveDayOfMonth } from "../timeSP";
import {
  addMonths,
  CardEntriesTotal,
  closingDateInMonth,
  getCardInvoiceCycle,
  getCardInvoiceDueDate,
  getOpenInvoiceCycle,
  InvoiceCycle,
  InvoiceQueryCard,
  listInvoiceCards,
  MAX_INVOICE_QUERY_CARDS,
  NO_INVOICE_CARDS_TEXT,
  sumCardEntries,
} from "./cardInvoice";

export const DEFAULT_FORECAST_INVOICES = 3;
export const MAX_FORECAST_INVOICES = 6;
// pedido por mes ("fatura de dezembro"): procura ate este numero de faturas a frente
const MONTH_SEARCH_HORIZON = 12;

export const FORECAST_MAX_NOTE = `Mostrei as próximas ${MAX_FORECAST_INVOICES} faturas, que é o máximo.`;

// RN01: as N faturas DEPOIS da aberta (a aberta e do Card 27). A primeira futura comeca no dia seguinte ao fechamento da aberta.
export function getFutureInvoiceCycles(closingDay: number, today: string, count: number): InvoiceCycle[] {
  const open = getOpenInvoiceCycle(closingDay, today);
  const cycles: InvoiceCycle[] = [];
  for (let i = 1; i <= count; i++) cycles.push(getCardInvoiceCycle(closingDay, closingDateInMonth(closingDay, addMonths(open.end.slice(0, 7), i))));
  return cycles;
}

interface RecurringRow {
  description: string;
  amount: number;
  day_of_month: number;
  last_run_month: string | null;
}

export interface PredictedFixed {
  total: number;
  names: string[];
}

// RN03/RN04: uma ocorrencia por mes cujo dia efetivo caia no ciclo e ainda nao tenha sido lancada (data > hoje, ou hoje com o mes nao lancado)
export function predictFixedInCycle(recurring: RecurringRow[], cycle: InvoiceCycle, today: string): PredictedFixed {
  const months = new Set([cycle.start.slice(0, 7), cycle.end.slice(0, 7)]);
  let total = 0;
  const names: string[] = [];
  for (const r of recurring) {
    for (const ym of months) {
      const date = `${ym}-${String(effectiveDayOfMonth(r.day_of_month, ym)).padStart(2, "0")}`;
      if (date < cycle.start || date > cycle.end) continue;
      const pending = date > today || (date === today && r.last_run_month !== ym);
      if (!pending) continue;
      total += r.amount;
      if (!names.includes(r.description)) names.push(r.description);
    }
  }
  return { total, names };
}

function activeRecurringOnCard(fromNumber: string, paymentMethodId: number): RecurringRow[] {
  return db
    .prepare(`SELECT description, amount, day_of_month, last_run_month FROM recurring_expenses WHERE from_number = ? AND payment_method_id = ? AND active = 1 ORDER BY description`)
    .all(fromNumber, paymentMethodId) as unknown as RecurringRow[];
}

export interface CommittedInvoice {
  cycle: InvoiceCycle;
  dueDate: string | null;
  entries: CardEntriesTotal;
  fixed: PredictedFixed;
  total: number;
}

// RF01: o comprometido de cada ciclo -- lancamentos (RN02) e fixos previstos (RN03) separados
export function getCommittedByCycle(fromNumber: string, card: InvoiceQueryCard, cycles: InvoiceCycle[], today: string): CommittedInvoice[] {
  const recurring = activeRecurringOnCard(fromNumber, card.id);
  return cycles.map((cycle) => {
    const entries = sumCardEntries(fromNumber, card.id, cycle.start, cycle.end);
    const fixed = predictFixedInCycle(recurring, cycle, today);
    const dueDate = card.due_day !== null ? getCardInvoiceDueDate(card.closing_day, card.due_day, cycle.end) : null;
    return { cycle, dueDate, entries, fixed, total: entries.total + fixed.total };
  });
}

// ---- textos ------------------------------------------------------------------------------------------------------

const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const entriesWord = (entries: CardEntriesTotal) => (entries.installments === entries.count ? "parcelas" : "lançamentos");

export const nothingCommittedText = (cardName: string) =>
  `Por enquanto não tenho nada lançado nas próximas faturas do *${cardName}*. Novas compras e parcelas aparecem aqui.`;

// RN05: "Vence 17/12" com vencimento cadastrado, senao "Fecha 10/12"
const invoiceLabel = (invoice: CommittedInvoice) => (invoice.dueDate ? `Vence ${shortDate(invoice.dueDate)}` : `Fecha ${shortDate(invoice.cycle.end)}`);

function splitText(invoice: CommittedInvoice): string {
  const parts: string[] = [];
  if (invoice.entries.total > 0) parts.push(`${entriesWord(invoice.entries)} ${formatBRL(invoice.entries.total)}`);
  if (invoice.fixed.total > 0) parts.push(`fixos previstos ${formatBRL(invoice.fixed.total)}`);
  return parts.join(" + ");
}

// a lista das proximas faturas de um cartao (secao 9); faturas zeradas nao aparecem (RN08)
export function buildCardForecastText(cardName: string, invoices: CommittedInvoice[]): string {
  const withValue = invoices.filter((i) => i.total > 0);
  if (withValue.length === 0) return nothingCommittedText(cardName);
  const lines = [`💳 Próximas faturas do *${cardName}* (o que já está comprometido)`];
  for (const invoice of withValue) {
    lines.push(`📆 ${invoiceLabel(invoice)} · ciclo ${shortDate(invoice.cycle.start)} a ${shortDate(invoice.cycle.end)}`);
    lines.push(`💰 ${formatBRL(invoice.total)} — ${splitText(invoice)}`);
  }
  lines.push("ℹ️ Compras novas ainda vão entrar nessas faturas.");
  return lines.join("\n");
}

// uma fatura especifica ("fatura de dezembro"); zerada responde que esta zerada por enquanto (RN08)
export function buildSingleForecastText(cardName: string, invoice: CommittedInvoice): string {
  const which = invoice.dueDate ? `que vence ${shortDate(invoice.dueDate)}` : `que fecha ${shortDate(invoice.cycle.end)}`;
  const period = `${shortDate(invoice.cycle.start)} a ${shortDate(invoice.cycle.end)}`;
  if (invoice.total <= 0) return `A fatura do *${cardName}* ${which} (${period}) está zerada por enquanto. Compras novas ainda vão entrar.`;
  const lines = [`💳 Fatura do *${cardName}* ${which}`, `📅 ${period}`, `💰 ${formatBRL(invoice.total)} comprometidos até agora`];
  if (invoice.entries.total > 0) {
    const label = entriesWord(invoice.entries) === "parcelas" ? "Parcelas" : "Lançamentos";
    lines.push(`• ${label}: ${formatBRL(invoice.entries.total)} (${invoice.entries.count} ${invoice.entries.count === 1 ? "lançamento" : "lançamentos"})`);
  }
  if (invoice.fixed.total > 0) lines.push(`• Gastos fixos previstos: ${formatBRL(invoice.fixed.total)} (${invoice.fixed.names.join(", ")})`);
  lines.push("ℹ️ Compras novas ainda vão entrar.");
  return lines.join("\n");
}

export interface ForecastRequest {
  count?: number;
  month?: string; // "YYYY-MM"
}

const monthNames = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const monthLabel = (ym: string) => `${monthNames[Number(ym.slice(5, 7)) - 1]} de ${ym.slice(0, 4)}`;

// o bloco de UM cartao com fechamento: N proximas faturas, ou a do mes pedido (RN05: mes do vencimento; sem vencimento, do fechamento)
export function buildCardForecastBlock(fromNumber: string, card: InvoiceQueryCard, request: ForecastRequest, today: string): string {
  if (request.month && /^\d{4}-\d{2}$/.test(request.month)) {
    const ym = request.month;
    const monthOf = (invoice: { dueDate: string | null; cycle: InvoiceCycle }) => (invoice.dueDate ?? invoice.cycle.end).slice(0, 7);
    const open = getOpenInvoiceCycle(card.closing_day, today);
    const openDue = card.due_day !== null ? getCardInvoiceDueDate(card.closing_day, card.due_day, open.end) : null;
    if (monthOf({ dueDate: openDue, cycle: open }) === ym) {
      return `A fatura do *${card.name}* de ${monthLabel(ym)} é a que está aberta agora. Pra ver o parcial: "quanto está minha fatura do ${card.name}".`;
    }
    if (monthOf({ dueDate: openDue, cycle: open }) > ym) {
      return `A fatura do *${card.name}* de ${monthLabel(ym)} já fechou. Pra ver a última: "última fatura do ${card.name}".`;
    }
    const cycles = getFutureInvoiceCycles(card.closing_day, today, MONTH_SEARCH_HORIZON);
    const match = getCommittedByCycle(fromNumber, card, cycles, today).find((invoice) => monthOf(invoice) === ym);
    if (!match) return `Só consigo projetar até ${MONTH_SEARCH_HORIZON} faturas pra frente do *${card.name}*.`;
    return buildSingleForecastText(card.name, match);
  }
  const count = Math.min(Math.max(1, Math.floor(request.count ?? DEFAULT_FORECAST_INVOICES)), MAX_FORECAST_INVOICES);
  return buildCardForecastText(card.name, getCommittedByCycle(fromNumber, card, getFutureInvoiceCycles(card.closing_day, today, count), today));
}

// pediu mais que o maximo? (RN do fluxo: responde 6 e avisa)
export const forecastOverMax = (request: ForecastRequest) => !request.month && (request.count ?? 0) > MAX_FORECAST_INVOICES;

// sem cartao citado: um bloco por cartao com fechamento, no maximo 5 (RN07)
export function buildAllCardsForecastText(fromNumber: string, request: ForecastRequest, today: string): string {
  const cards = listInvoiceCards(fromNumber);
  if (cards.length === 0) return NO_INVOICE_CARDS_TEXT;
  const blocks = cards.slice(0, MAX_INVOICE_QUERY_CARDS).map((card) => buildCardForecastBlock(fromNumber, card, request, today));
  const rest = cards.slice(MAX_INVOICE_QUERY_CARDS);
  if (rest.length) blocks.push(`e mais ${rest.length} ${rest.length === 1 ? "cartão" : "cartões"}: ${rest.map((c) => c.name).join(", ")}`);
  if (forecastOverMax(request)) blocks.push(FORECAST_MAX_NOTE);
  return blocks.join("\n\n");
}
