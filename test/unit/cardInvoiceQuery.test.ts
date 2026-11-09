// Card 27: consulta da fatura sob demanda -- ciclo aberto e ultimo fechado (puros) e o texto da consulta (SQLite de teste).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildAllCardsInvoiceText,
  buildCardInvoiceQueryText,
  getLastClosedInvoiceCycle,
  getOpenInvoiceCycle,
  listInvoiceCards,
  markCardInvoicePaid,
  setCardClosingDay,
  setCardDueDay,
} from "../../src/expenses/cardInvoice";
import { classifyLooseCommand } from "../../src/intents/looseCommands";
import { ensureUserSeeded, getOrCreateCategory, getOrCreatePaymentMethod, insertExpense } from "../../src/expenses/service";
import { db } from "../../src/db";

let seq = 0;
function user(): string {
  const n = `55110027${String(seq++).padStart(4, "0")}`;
  ensureUserSeeded(n);
  return n;
}

function card(n: string, name: string, closingDay: number, dueDay?: number) {
  const pm = getOrCreatePaymentMethod(n, name);
  setCardClosingDay(n, pm.id, closingDay);
  if (dueDay !== undefined) setCardDueDay(n, pm.id, dueDay);
  return listInvoiceCards(n).find((c) => c.id === pm.id)!;
}

const spend = (n: string, pmId: number, amount: number, date: string, category = "Mercado", description = "compra") =>
  insertExpense({ fromNumber: n, amount, description, categoryId: getOrCreateCategory(n, category).id, paymentMethodId: pmId, date });

test("getOpenInvoiceCycle / getLastClosedInvoiceCycle: antes, no dia e depois do fechamento; meses curtos; virada de ano", () => {
  const cases: [number, string, string, string, string, string][] = [
    // [fechamento, hoje, aberto inicio, aberto fim, fechado inicio, fechado fim]
    [10, "2026-11-08", "2026-10-11", "2026-11-10", "2026-09-11", "2026-10-10"],
    [10, "2026-11-10", "2026-10-11", "2026-11-10", "2026-09-11", "2026-10-10"], // no dia: ainda e a que fecha hoje
    [10, "2026-11-11", "2026-11-11", "2026-12-10", "2026-10-11", "2026-11-10"], // depois: comeca o ciclo seguinte
    [1, "2026-11-01", "2026-10-02", "2026-11-01", "2026-09-02", "2026-10-01"],
    [1, "2026-11-02", "2026-11-02", "2026-12-01", "2026-10-02", "2026-11-01"],
    [28, "2027-02-28", "2027-01-29", "2027-02-28", "2026-12-29", "2027-01-28"],
    [29, "2027-02-28", "2027-01-30", "2027-02-28", "2026-12-30", "2027-01-29"],
    [30, "2027-03-01", "2027-03-01", "2027-03-30", "2027-01-31", "2027-02-28"],
    [31, "2026-04-15", "2026-04-01", "2026-04-30", "2026-03-01", "2026-03-31"],
    [31, "2028-02-29", "2028-02-01", "2028-02-29", "2028-01-01", "2028-01-31"],
    [10, "2027-01-05", "2026-12-11", "2027-01-10", "2026-11-11", "2026-12-10"], // virada de ano
    [10, "2026-12-15", "2026-12-11", "2027-01-10", "2026-11-11", "2026-12-10"],
  ];
  for (const [day, today, os, oe, cs, ce] of cases) {
    assert.deepEqual(getOpenInvoiceCycle(day, today), { start: os, end: oe }, `aberto: dia ${day}, hoje ${today}`);
    assert.deepEqual(getLastClosedInvoiceCycle(day, today), { start: cs, end: ce }, `fechado: dia ${day}, hoje ${today}`);
  }
});

test("fatura aberta: parcial, 'fecha em N dias', compra do dia do fechamento entra, parcelas, vencimento e comparacao", () => {
  const n = user();
  const nubank = card(n, "Nubank", 10, 17);
  spend(n, nubank.id, 1000, "2026-10-01"); // fatura anterior (11/09 a 10/10)
  spend(n, nubank.id, 300, "2026-10-11", "Lazer");
  spend(n, nubank.id, 200, "2026-11-10"); // no dia do fechamento: entra
  spend(n, nubank.id, 999, "2026-11-11"); // proximo ciclo
  spend(n, nubank.id, 100, "2026-11-05", "Lazer", "TV (parcela 1/3)");
  assert.equal(
    buildCardInvoiceQueryText(n, nubank, "current", "2026-11-05"),
    [
      "💳 Fatura do *Nubank* (parcial)",
      "📅 11/10 a 10/11 · fecha em 5 dias (dia 10/11)",
      "💰 R$ 600,00 até agora (3 compras)",
      "🏷️ Lazer R$ 400,00 · Mercado R$ 200,00",
      "📦 Parcelas neste ciclo: 1 (R$ 100,00)",
      "📆 Vence dia 17/11",
      "📊 Fatura anterior: R$ 1.000,00 (agora 40% menor, até agora)",
    ].join("\n")
  );
  assert.match(buildCardInvoiceQueryText(n, nubank, "current", "2026-11-09"), /· fecha amanhã\n/);
  assert.match(buildCardInvoiceQueryText(n, nubank, "current", "2026-11-10"), /· fecha hoje\n/);
});

test("fatura aberta: zerada; sem vencimento nao mostra a linha; anterior sem gasto nao compara; maior que a anterior", () => {
  const n = user();
  const nubank = card(n, "Nubank", 10);
  assert.equal(buildCardInvoiceQueryText(n, nubank, "current", "2026-11-05"), "Sua fatura do *Nubank* (11/10 a 10/11) está zerada até agora.");
  spend(n, nubank.id, 50, "2026-11-01");
  const text = buildCardInvoiceQueryText(n, nubank, "current", "2026-11-05");
  assert.doesNotMatch(text, /Vence|anterior/);
  spend(n, nubank.id, 25, "2026-10-05");
  assert.match(buildCardInvoiceQueryText(n, nubank, "current", "2026-11-05"), /📊 Fatura anterior: R\$ 25,00 \(agora 100% maior, até agora\)$/);
});

test("ultima fatura fechada: status em aberto, paga e vencida; sem gasto avisa; sem vencimento nao mostra status", () => {
  const n = user();
  const nubank = card(n, "Nubank", 10, 17);
  assert.equal(buildCardInvoiceQueryText(n, nubank, "last", "2026-10-12"), "Ainda não tenho uma fatura fechada do *Nubank* com gastos.");
  spend(n, nubank.id, 1234.56, "2026-10-01");
  const head = "💳 Fatura do *Nubank* (fechada em 10/10)\n📅 11/09 a 10/10\n💰 R$ 1.234,56 (1 compra)\n🏷️ Mercado R$ 1.234,56";
  assert.equal(buildCardInvoiceQueryText(n, nubank, "last", "2026-10-12"), `${head}\n📆 Vence dia 17/10 · ⏳ em aberto`);
  assert.equal(buildCardInvoiceQueryText(n, nubank, "last", "2026-10-20"), `${head}\n📆 Venceu em 17/10 e está em aberto`);
  markCardInvoicePaid(n, nubank.id, "2026-10-17");
  assert.equal(buildCardInvoiceQueryText(n, nubank, "last", "2026-10-20"), `${head}\n📆 Venceu dia 17/10 · ✅ paga`);
  assert.equal(buildCardInvoiceQueryText(n, nubank, "last", "2026-10-15"), `${head}\n📆 Vence dia 17/10 · ✅ paga`);

  const m = user();
  const roxo = card(m, "Roxo", 10);
  spend(m, roxo.id, 10, "2026-10-01");
  assert.doesNotMatch(buildCardInvoiceQueryText(m, roxo, "last", "2026-10-20"), /Venc/);
});

test("todos os cartoes: um bloco por cartao, no maximo 5 e 'e mais N cartões'; sem cartao com fechamento explica; isolamento", () => {
  const n = user();
  assert.match(buildAllCardsInvoiceText(n, "current", "2026-11-05"), /^Nenhum cartão seu tem dia de fechamento cadastrado/);
  const a = card(n, "A Cartao", 10);
  card(n, "B Cartao", 20);
  spend(n, a.id, 30, "2026-11-01");
  const two = buildAllCardsInvoiceText(n, "current", "2026-11-05");
  assert.equal(two.split("\n\n").length, 2);
  assert.match(two, /^💳 Fatura do \*A Cartao\* \(parcial\)/);
  assert.match(two, /\n\nSua fatura do \*B Cartao\* \(21\/10 a 20\/11\) está zerada até agora\.$/);
  for (const name of ["C Cartao", "D Cartao", "E Cartao", "F Cartao", "G Cartao"]) card(n, name, 5);
  const many = buildAllCardsInvoiceText(n, "current", "2026-11-05");
  assert.equal(many.split("\n\n").length, 6);
  assert.match(many, /\n\ne mais 2 cartões: F Cartao, G Cartao$/);
  const other = user();
  assert.match(buildAllCardsInvoiceText(other, "current", "2026-11-05"), /^Nenhum cartão/);
});

test("a consulta e somente leitura (RN10): nao grava em app_meta, pending_state nem pagamentos", () => {
  const n = user();
  const nubank = card(n, "Nubank", 10, 17);
  spend(n, nubank.id, 30, "2026-10-01");
  const count = () =>
    ["app_meta", "pending_state", "card_invoice_payments", "expenses"].map((table) => (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
  const before = count();
  buildCardInvoiceQueryText(n, nubank, "current", "2026-10-05");
  buildCardInvoiceQueryText(n, nubank, "last", "2026-10-20");
  buildAllCardsInvoiceText(n, "current", "2026-10-05");
  assert.deepEqual(count(), before);
});

test("palavra solta: 'fatura', 'faturas', 'minha fatura', 'ver fatura' consultam; frase com cartao vai pra IA", () => {
  for (const text of ["fatura", "Faturas", "minha fatura", "a fatura", "ver fatura", "mostra a fatura do cartão", "fatura do cartão"]) {
    assert.deepEqual(classifyLooseCommand(text), { type: "action", action: { type: "view", what: "card_invoice" } }, text);
  }
  for (const text of ["fatura do nubank", "quanto está minha fatura", "fatura de 500"]) assert.equal(classifyLooseCommand(text), null, text);
});
