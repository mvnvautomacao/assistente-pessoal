// Card 28: limite do cartao como o banco calcula -- tudo o que ainda nao foi pago ocupa o limite: faturas fechadas em aberto, a fatura aberta
// (parcial) e os lancamentos com data depois do ciclo aberto (parcelas futuras: cada parcela ja e um gasto com a data do mes dela). Reaproveita
// o ciclo, o vencimento, o total e o "paga" dos Cards 25 a 27. Somente leitura (RN10).
import { db } from "../db";
import { formatBRL } from "../confirmation/preview";
import { addDaysToDateString, effectiveDayOfMonth } from "../timeSP";
import {
  DUE_LATE_MAX_DAYS,
  InvoiceCycle,
  getCardInvoiceDueDate,
  getCardInvoiceSummary,
  getOpenInvoiceCycle,
  isCardInvoicePaid,
  previousInvoiceCycle,
} from "./cardInvoice";

// sem vencimento cadastrado, a fatura fechada e presumida paga este numero de dias depois do fechamento (RN03)
export const LIMIT_ASSUMED_PAID_DAYS_WITHOUT_DUE = 10;
// quantos ciclos fechados olhar pra tras (a janela de RN03 nunca passa de ~35 dias; 3 ciclos sobra)
const MAX_CLOSED_CYCLES = 3;

export type CardLimitMode = "invoice" | "calendar";

export interface ClosedOpenInvoice {
  closingDate: string;
  dueDate: string | null;
  total: number;
}

export interface CardLimitUsage {
  id: number;
  name: string;
  limit: number;
  used: number;
  available: number; // pode ser negativo: acima do limite (RN06)
  mode: CardLimitMode;
  breakdown: {
    closedOpen: ClosedOpenInvoice[];
    open: { cycle: InvoiceCycle; total: number };
    future: { total: number; count: number; installments: number };
  };
}

interface LimitCardRow {
  id: number;
  name: string;
  credit_limit: number | null;
  closing_day: number | null;
  due_day: number | null;
}

const INSTALLMENT_RE = /\(parcela \d+\/\d+\)$/;

function cardRow(fromNumber: string, paymentMethodId: number): LimitCardRow | null {
  const row = db
    .prepare(`SELECT id, name, credit_limit, closing_day, due_day FROM payment_methods WHERE id = ? AND from_number = ?`)
    .get(paymentMethodId, fromNumber) as LimitCardRow | undefined;
  return row ?? null;
}

// lancamentos do cartao com data DEPOIS do fim do ciclo aberto (RN05)
function futureUsage(fromNumber: string, paymentMethodId: number, afterDate: string) {
  const rows = db
    .prepare(`SELECT amount, description FROM expenses WHERE from_number = ? AND payment_method_id = ? AND date >= ?`)
    .all(fromNumber, paymentMethodId, addDaysToDateString(afterDate, 1)) as unknown as { amount: number; description: string }[];
  return {
    total: rows.reduce((sum, r) => sum + r.amount, 0),
    count: rows.length,
    installments: rows.filter((r) => INSTALLMENT_RE.test(r.description)).length,
  };
}

// a fatura fechada ainda ocupa o limite hoje? Ate 3 dias depois do vencimento (ou 10 depois do fechamento, sem vencimento) -- RN03
function closedInvoiceDeadline(closingDate: string, dueDate: string | null): string {
  return dueDate ? addDaysToDateString(dueDate, DUE_LATE_MAX_DAYS) : addDaysToDateString(closingDate, LIMIT_ASSUMED_PAID_DAYS_WITHOUT_DUE);
}

// RF01: limite usado e disponivel HOJE (RN07). null = forma de pagamento inexistente (ou de outro numero) ou sem limite cadastrado.
export function getCardLimitUsage(fromNumber: string, paymentMethodId: number, today: string): CardLimitUsage | null {
  const card = cardRow(fromNumber, paymentMethodId);
  if (!card || card.credit_limit === null) return null;
  const limit = card.credit_limit;

  if (card.closing_day === null) {
    // sem fechamento: calculo antigo, gastos do mes civil (de hoje), com a orientacao de cadastrar o fechamento
    const ym = today.slice(0, 7);
    const cycle = { start: `${ym}-01`, end: `${ym}-${String(effectiveDayOfMonth(31, ym)).padStart(2, "0")}` };
    const total = getCardInvoiceSummary(fromNumber, card.id, cycle).total;
    return {
      id: card.id,
      name: card.name,
      limit,
      used: total,
      available: limit - total,
      mode: "calendar",
      breakdown: { closedOpen: [], open: { cycle, total }, future: { total: 0, count: 0, installments: 0 } },
    };
  }

  const openCycle = getOpenInvoiceCycle(card.closing_day, today);
  const openTotal = getCardInvoiceSummary(fromNumber, card.id, openCycle).total;

  const closedOpen: ClosedOpenInvoice[] = [];
  let cycle = openCycle;
  for (let i = 0; i < MAX_CLOSED_CYCLES; i++) {
    cycle = previousInvoiceCycle(card.closing_day, cycle);
    const dueDate = card.due_day !== null ? getCardInvoiceDueDate(card.closing_day, card.due_day, cycle.end) : null;
    if (today > closedInvoiceDeadline(cycle.end, dueDate)) break; // fora da janela: presumida paga (e as mais antigas tambem)
    if (dueDate && isCardInvoicePaid(fromNumber, card.id, dueDate)) continue; // marcada como paga: deixa de contar na hora
    const total = getCardInvoiceSummary(fromNumber, card.id, cycle).total;
    if (total > 0) closedOpen.push({ closingDate: cycle.end, dueDate, total });
  }

  const future = futureUsage(fromNumber, card.id, openCycle.end);
  const used = openTotal + closedOpen.reduce((sum, c) => sum + c.total, 0) + future.total;
  return {
    id: card.id,
    name: card.name,
    limit,
    used,
    available: limit - used,
    mode: "invoice",
    breakdown: { closedOpen, open: { cycle: openCycle, total: openTotal }, future },
  };
}

// cartoes do numero com limite cadastrado (os unicos que tem limite pra mostrar)
export function listLimitCardIds(fromNumber: string): number[] {
  const rows = db
    .prepare(`SELECT id FROM payment_methods WHERE from_number = ? AND credit_limit IS NOT NULL ORDER BY name`)
    .all(fromNumber) as unknown as { id: number }[];
  return rows.map((r) => r.id);
}

// ---- textos ------------------------------------------------------------------------------------------------------

const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;

export const noLimitText = (cardName: string) => `O cartão *${cardName}* não tem limite cadastrado. Cadastre no painel, em formas de pagamento.`;
export const NO_LIMIT_CARDS_TEXT = "Nenhum cartão seu tem limite cadastrado ainda. Cadastre no painel, em formas de pagamento.";
export const calendarModeNote = (cardName: string) => `Cadastre o fechamento ("o cartão ${cardName} fecha dia 10") pra eu calcular pelo ciclo da fatura.`;

// "R$ 3.420,00 de R$ 8.000,00" ou, acima do limite, "R$ 120,00 acima do limite de R$ 8.000,00" (nunca numero negativo solto, RN06)
export function limitAvailableText(usage: Pick<CardLimitUsage, "available" | "limit">): string {
  return usage.available >= 0
    ? `${formatBRL(usage.available)} de ${formatBRL(usage.limit)}`
    : `${formatBRL(-usage.available)} acima do limite de ${formatBRL(usage.limit)}`;
}

function futureLabel(future: CardLimitUsage["breakdown"]["future"]): string {
  const { count, installments } = future;
  if (installments === count) return `${count} ${count === 1 ? "parcela" : "parcelas"}`;
  return `${count} ${count === 1 ? "lançamento" : "lançamentos"}`;
}

// a resposta de "qual meu limite do Nubank?" (secao 9)
export function buildCardLimitText(usage: CardLimitUsage): string {
  const head = `💳 Limite do *${usage.name}* (agora)`;
  const status =
    usage.available >= 0
      ? `✅ Disponível: ${formatBRL(usage.available)} de ${formatBRL(usage.limit)}`
      : `⚠️ Você está ${formatBRL(-usage.available)} acima do limite do *${usage.name}* (${formatBRL(usage.limit)}).`;
  const lines = [head, status, `📊 Em uso: ${formatBRL(usage.used)}`];
  if (usage.mode === "calendar") {
    lines.push(`• Gastos deste mês: ${formatBRL(usage.breakdown.open.total)}`, calendarModeNote(usage.name));
    return lines.join("\n");
  }
  lines.push(`• Fatura aberta (parcial): ${formatBRL(usage.breakdown.open.total)}`);
  for (const closed of usage.breakdown.closedOpen) {
    const due = closed.dueDate ? `, vence ${shortDate(closed.dueDate)}` : "";
    lines.push(`• Fatura fechada em ${shortDate(closed.closingDate)}${due} (em aberto): ${formatBRL(closed.total)}`);
  }
  const future = usage.breakdown.future;
  if (future.count > 0) lines.push(`• Parcelas e lançamentos futuros: ${formatBRL(future.total)} (${futureLabel(future)})`);
  return lines.join("\n");
}

// linha da consulta da fatura (Card 27) quando o cartao tem limite (RF04)
export function invoiceLimitLine(fromNumber: string, paymentMethodId: number, today: string): string | null {
  const usage = getCardLimitUsage(fromNumber, paymentMethodId, today);
  if (!usage) return null;
  return usage.available >= 0 ? `💳 Limite disponível: ${limitAvailableText(usage)}` : `💳 Limite: ${limitAvailableText(usage)}`;
}

// sem cartao citado: um bloco por cartao com limite (separados por linha em branco)
export function buildAllCardsLimitText(fromNumber: string, today: string): string {
  const usages = listLimitCardIds(fromNumber)
    .map((id) => getCardLimitUsage(fromNumber, id, today))
    .filter((u): u is CardLimitUsage => u !== null);
  return usages.length ? usages.map(buildCardLimitText).join("\n\n") : NO_LIMIT_CARDS_TEXT;
}
