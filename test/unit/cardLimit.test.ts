// Card 28: limite do cartao pelas faturas -- getCardLimitUsage (tabela de cenarios), textos e integracao com o saldo (SQLite de teste).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCardLimitText, getCardLimitUsage, limitAvailableText, listLimitCardIds, LIMIT_ASSUMED_PAID_DAYS_WITHOUT_DUE } from "../../src/expenses/cardLimit";
import { getMonthBalance, getRangeBalance, setPaymentMethodLimit } from "../../src/expenses/balance";
import { markCardInvoicePaid, setCardClosingDay, setCardDueDay } from "../../src/expenses/cardInvoice";
import { deletePaymentMethod, ensureUserSeeded, getOrCreatePaymentMethod, insertExpense } from "../../src/expenses/service";
import { insertIncome } from "../../src/incomes/service";
import { db } from "../../src/db";

let seq = 0;
function user(): string {
  const n = `55110028${String(seq++).padStart(4, "0")}`;
  ensureUserSeeded(n);
  return n;
}

function card(n: string, opts: { limit?: number; closing?: number; due?: number; name?: string } = {}) {
  const pm = getOrCreatePaymentMethod(n, opts.name ?? "Nubank");
  if (opts.limit !== undefined) setPaymentMethodLimit(n, pm.id, opts.limit);
  if (opts.closing !== undefined) setCardClosingDay(n, pm.id, opts.closing);
  if (opts.due !== undefined) setCardDueDay(n, pm.id, opts.due);
  return pm;
}

const spend = (n: string, pmId: number, amount: number, date: string, description = "compra") =>
  insertExpense({ fromNumber: n, amount, description, categoryId: null, paymentMethodId: pmId, date });

test("REPRODUCAO do card: limite 1000, compra de 600 no mes anterior com a fatura em aberto -> disponivel 400 (antes mostrava 1000)", () => {
  const n = user();
  const pm = card(n, { limit: 1000, closing: 30, due: 10 });
  spend(n, pm.id, 600, "2026-10-20");
  assert.equal(getMonthBalance(n, "2026-11", "2026-11-05").cards[0].available, 400);
  assert.equal(getCardLimitUsage(n, pm.id, "2026-11-05")!.available, 400);
});

test("getCardLimitUsage: so fatura aberta; aberta + fechada em aberto; fechada paga sai na hora; parcelas futuras", () => {
  const n = user();
  const pm = card(n, { limit: 8000, closing: 10, due: 17 });
  spend(n, pm.id, 300, "2026-11-01"); // ciclo aberto em 05/11: 11/10 a 10/11
  let usage = getCardLimitUsage(n, pm.id, "2026-11-05")!;
  assert.equal(usage.mode, "invoice");
  assert.deepEqual(usage.breakdown.open, { cycle: { start: "2026-10-11", end: "2026-11-10" }, total: 300 });
  assert.deepEqual(usage.breakdown.closedOpen, []);
  assert.equal(usage.used, 300);
  assert.equal(usage.available, 7700);

  // fatura fechada em 10/11, vence 17/11: em 15/11 ainda esta em aberto
  usage = getCardLimitUsage(n, pm.id, "2026-11-15")!;
  assert.deepEqual(usage.breakdown.closedOpen, [{ closingDate: "2026-11-10", dueDate: "2026-11-17", total: 300 }]);
  spend(n, pm.id, 50, "2026-11-12"); // ciclo aberto novo
  usage = getCardLimitUsage(n, pm.id, "2026-11-15")!;
  assert.equal(usage.used, 350);

  markCardInvoicePaid(n, pm.id, "2026-11-17");
  usage = getCardLimitUsage(n, pm.id, "2026-11-15")!;
  assert.deepEqual(usage.breakdown.closedOpen, [], "paga: deixa de ocupar na hora");
  assert.equal(usage.used, 50);

  // compra em 3x: 1a parcela no ciclo aberto, as outras duas futuras
  spend(n, pm.id, 100, "2026-11-20", "TV (parcela 1/3)");
  spend(n, pm.id, 100, "2026-12-20", "TV (parcela 2/3)");
  spend(n, pm.id, 100, "2027-01-20", "TV (parcela 3/3)");
  usage = getCardLimitUsage(n, pm.id, "2026-11-15")!;
  assert.deepEqual(usage.breakdown.future, { total: 200, count: 2, installments: 2 });
  assert.equal(usage.used, 50 + 100 + 200);
});

test("janela da baixa presumida: com vencimento, ate 3 dias depois do vencimento; sem vencimento, ate 10 dias depois do fechamento", () => {
  const n = user();
  const comVenc = card(n, { name: "Com venc", limit: 1000, closing: 10, due: 17 });
  spend(n, comVenc.id, 200, "2026-10-01"); // fatura que fecha 10/10 e vence 17/10
  assert.equal(getCardLimitUsage(n, comVenc.id, "2026-10-20")!.breakdown.closedOpen.length, 1, "vencimento + 3 = 20/10: ainda conta");
  assert.equal(getCardLimitUsage(n, comVenc.id, "2026-10-21")!.breakdown.closedOpen.length, 0, "21/10: presumida paga");

  const semVenc = card(n, { name: "Sem venc", limit: 1000, closing: 10 });
  spend(n, semVenc.id, 200, "2026-10-01");
  assert.equal(LIMIT_ASSUMED_PAID_DAYS_WITHOUT_DUE, 10);
  assert.deepEqual(getCardLimitUsage(n, semVenc.id, "2026-10-20")!.breakdown.closedOpen, [{ closingDate: "2026-10-10", dueDate: null, total: 200 }]);
  assert.equal(getCardLimitUsage(n, semVenc.id, "2026-10-21")!.breakdown.closedOpen.length, 0);
});

test("virada do mes civil nao libera o limite: so o pagamento ou a baixa presumida", () => {
  const n = user();
  const pm = card(n, { limit: 1000, closing: 25, due: 5 });
  spend(n, pm.id, 400, "2026-10-28"); // ciclo 26/10 a 25/11, vence 05/12
  assert.equal(getCardLimitUsage(n, pm.id, "2026-10-31")!.available, 600);
  assert.equal(getCardLimitUsage(n, pm.id, "2026-11-01")!.available, 600, "virou o mes: continua ocupado");
  assert.equal(getCardLimitUsage(n, pm.id, "2026-11-30")!.available, 600, "fechou e nao venceu: continua ocupado");
  markCardInvoicePaid(n, pm.id, "2026-12-05");
  assert.equal(getCardLimitUsage(n, pm.id, "2026-11-30")!.available, 1000);
});

test("acima do limite, sem fechamento (mes civil), sem limite, cartao apagado e outro numero", () => {
  const n = user();
  const pm = card(n, { limit: 100, closing: 10 });
  spend(n, pm.id, 220, "2026-11-01");
  const over = getCardLimitUsage(n, pm.id, "2026-11-05")!;
  assert.equal(over.available, -120);
  assert.equal(limitAvailableText(over), "R$ 120,00 acima do limite de R$ 100,00");

  const cal = card(n, { name: "Inter", limit: 500 });
  spend(n, cal.id, 50, "2026-10-30");
  spend(n, cal.id, 80, "2026-11-03");
  const calendar = getCardLimitUsage(n, cal.id, "2026-11-05")!;
  assert.equal(calendar.mode, "calendar");
  assert.equal(calendar.used, 80, "so os gastos do mes civil de hoje");

  const noLimit = card(n, { name: "Sem limite", closing: 10 });
  assert.equal(getCardLimitUsage(n, noLimit.id, "2026-11-05"), null);
  assert.deepEqual(listLimitCardIds(n).sort(), [pm.id, cal.id].sort());

  const other = user();
  assert.equal(getCardLimitUsage(other, pm.id, "2026-11-05"), null, "isolamento por numero");
  deletePaymentMethod(n, cal.id);
  assert.equal(getCardLimitUsage(n, cal.id, "2026-11-05"), null);
});

test("compra no dia do fechamento entra so na fatura que fecha (sem contar em dobro); retroativa entra na fechada", () => {
  const n = user();
  const pm = card(n, { limit: 1000, closing: 10, due: 17 });
  spend(n, pm.id, 100, "2026-11-10");
  const onClosing = getCardLimitUsage(n, pm.id, "2026-11-12")!;
  assert.equal(onClosing.breakdown.open.total, 0);
  assert.equal(onClosing.breakdown.closedOpen[0].total, 100);
  assert.equal(onClosing.used, 100);
  spend(n, pm.id, 30, "2026-10-20"); // retroativa, ciclo ja fechado
  assert.equal(getCardLimitUsage(n, pm.id, "2026-11-12")!.breakdown.closedOpen[0].total, 130);
});

test("saldo: so os campos de limite mudam; entradas, gastos e saldo iguais; periodo passado usa o limite de hoje (RN07, RN08)", () => {
  const n = user();
  const pix = getOrCreatePaymentMethod(n, "Pix");
  const pm = card(n, { limit: 2000, closing: 10, due: 17 });
  insertIncome({ fromNumber: n, amount: 3000, description: "salario", date: "2026-10-05" });
  spend(n, pix.id, 200, "2026-10-06");
  spend(n, pm.id, 700, "2026-10-08"); // fatura que fecha 10/10
  spend(n, pm.id, 100, "2026-10-15"); // fatura que fecha 10/11
  const october = getRangeBalance(n, "2026-10-01", "2026-11-01", "2026-10-16");
  assert.equal(october.incomeTotal, 3000);
  assert.equal(october.spentNonCard, 200);
  assert.equal(october.spentCard, 800);
  assert.equal(october.balance, 2800);
  assert.deepEqual(october.cards, [{ id: pm.id, name: "Nubank", limit: 2000, spent: 800, available: 1200, mode: "invoice" }]);

  // consultando setembro em 16/10: o limite continua o de hoje
  const september = getRangeBalance(n, "2026-09-01", "2026-10-01", "2026-10-16");
  assert.equal(september.spentCard, 0);
  assert.equal(september.cards[0].available, 1200);
});

test("somente leitura: o calculo nao grava nada", () => {
  const n = user();
  const pm = card(n, { limit: 1000, closing: 10, due: 17 });
  spend(n, pm.id, 10, "2026-10-01");
  const count = () => ["app_meta", "pending_state", "card_invoice_payments", "expenses"].map((t) => (db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c);
  const before = count();
  getCardLimitUsage(n, pm.id, "2026-10-15");
  getMonthBalance(n, "2026-10", "2026-10-15");
  assert.deepEqual(count(), before);
});

test("textos: detalhamento, acima do limite, singular/plural de parcelas, mes civil com orientacao", () => {
  const n = user();
  const pm = card(n, { limit: 8000, closing: 10, due: 17 });
  spend(n, pm.id, 1234.56, "2026-10-01");
  spend(n, pm.id, 842.3, "2026-10-20");
  spend(n, pm.id, 250, "2026-11-20", "Sofa (parcela 2/3)");
  spend(n, pm.id, 250, "2026-12-20", "Sofa (parcela 3/3)");
  assert.equal(
    buildCardLimitText(getCardLimitUsage(n, pm.id, "2026-10-15")!),
    [
      "💳 Limite do *Nubank* (agora)",
      "✅ Disponível: R$ 5.423,14 de R$ 8.000,00",
      "📊 Em uso: R$ 2.576,86",
      "• Fatura aberta (parcial): R$ 842,30",
      "• Fatura fechada em 10/10, vence 17/10 (em aberto): R$ 1.234,56",
      "• Parcelas e lançamentos futuros: R$ 500,00 (2 parcelas)",
    ].join("\n")
  );
  spend(n, pm.id, 20, "2026-12-01", "assinatura");
  assert.match(buildCardLimitText(getCardLimitUsage(n, pm.id, "2026-10-15")!), /\(3 lançamentos\)$/);

  const m = user();
  const small = card(m, { limit: 100, closing: 10 });
  spend(m, small.id, 220, "2026-11-01");
  spend(m, small.id, 10, "2026-12-01", "X (parcela 2/2)");
  const overText = buildCardLimitText(getCardLimitUsage(m, small.id, "2026-11-05")!);
  assert.match(overText, /^💳 Limite do \*Nubank\* \(agora\)\n⚠️ Você está R\$ 130,00 acima do limite do \*Nubank\* \(R\$ 100,00\)\.\n📊 Em uso: R\$ 230,00\n/);
  assert.match(overText, /\(1 parcela\)$/);

  const cal = card(m, { name: "Inter", limit: 500 });
  spend(m, cal.id, 80, "2026-11-03");
  assert.equal(
    buildCardLimitText(getCardLimitUsage(m, cal.id, "2026-11-05")!),
    '💳 Limite do *Inter* (agora)\n✅ Disponível: R$ 420,00 de R$ 500,00\n📊 Em uso: R$ 80,00\n• Gastos deste mês: R$ 80,00\nCadastre o fechamento ("o cartão Inter fecha dia 10") pra eu calcular pelo ciclo da fatura.'
  );
});
