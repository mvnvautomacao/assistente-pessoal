// Card 26: dia de vencimento da fatura -- calculo puro do vencimento, pagamentos e faturas em aberto (SQLite de teste).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyInvoicePaidReply,
  getCardDueDay,
  getCardInvoiceDueDate,
  getDueDays,
  getNextDueDate,
  getOpenInvoices,
  isCardInvoicePaid,
  listNumbersWithDueDay,
  markCardInvoicePaid,
  setCardClosingDay,
  setCardDueDay,
} from "../../src/expenses/cardInvoice";
import { deletePaymentMethod, ensureUserSeeded, getOrCreatePaymentMethod, insertExpense } from "../../src/expenses/service";
import { getRangeBalance } from "../../src/expenses/balance";
import { db } from "../../src/db";

let seq = 0;
function user(): string {
  const n = `55110026${String(seq++).padStart(4, "0")}`;
  ensureUserSeeded(n);
  return n;
}

test("getCardInvoiceDueDate: tabela (due > fechamento, due < fechamento, iguais, +1, meses curtos, virada de ano)", () => {
  const cases: [number, number, string, string][] = [
    // [fechamento, vencimento, data do fechamento, vencimento esperado]
    [10, 17, "2026-10-10", "2026-10-17"],
    [25, 5, "2026-10-25", "2026-11-05"],
    [10, 10, "2026-10-10", "2026-11-10"], // mesmo dia do fechamento: mes seguinte
    [10, 11, "2026-10-10", "2026-10-11"], // dia seguinte
    [25, 5, "2026-12-25", "2027-01-05"], // virada de ano
    [31, 5, "2026-04-30", "2026-05-05"], // fechou 30/04 (efetivo)
    [20, 31, "2026-04-20", "2026-04-30"], // vence 31 em abril: dia 30
    [28, 31, "2027-02-28", "2027-03-31"], // fevereiro: 28 nao e depois de 28 -> marco
    [20, 30, "2027-02-20", "2027-02-28"], // vence 30 em fevereiro: dia 28
    [20, 30, "2028-02-20", "2028-02-29"], // bissexto
    [31, 30, "2027-02-28", "2027-03-30"], // fecha 28/02 (efetivo), vence 30 -> 28/02 nao e depois -> 30/03
    [31, 30, "2026-04-30", "2026-05-30"], // fecha 30/04 e vence 30: mes seguinte
  ];
  for (const [closing, due, closingDate, expected] of cases) {
    assert.equal(getCardInvoiceDueDate(closing, due, closingDate), expected, `fecha ${closing} (${closingDate}), vence ${due}`);
  }
});

test("getNextDueDate: hoje ou depois; mes curto e virada de ano", () => {
  assert.equal(getNextDueDate(17, "2026-10-15"), "2026-10-17");
  assert.equal(getNextDueDate(17, "2026-10-17"), "2026-10-17", "hoje conta");
  assert.equal(getNextDueDate(17, "2026-10-18"), "2026-11-17");
  assert.equal(getNextDueDate(31, "2026-04-10"), "2026-04-30");
  assert.equal(getNextDueDate(31, "2027-02-01"), "2027-02-28");
  assert.equal(getNextDueDate(5, "2026-12-20"), "2027-01-05");
});

test("setCardDueDay: salva, limpa, recusa invalido e outro numero; getDueDays e listNumbersWithDueDay", () => {
  const a = user();
  const b = user();
  const card = getOrCreatePaymentMethod(a, "Nubank");
  assert.equal(setCardDueDay(a, card.id, 17), true);
  assert.equal(getCardDueDay(a, card.id), 17);
  assert.deepEqual([...getDueDays(a).entries()], [[card.id, 17]]);
  assert.ok(listNumbersWithDueDay().includes(a));
  assert.equal(setCardDueDay(a, card.id, 0), false);
  assert.equal(setCardDueDay(a, card.id, 32), false);
  assert.equal(setCardDueDay(b, card.id, 5), false);
  assert.equal(getCardDueDay(a, card.id), 17);
  assert.equal(setCardDueDay(a, card.id, null), true);
  assert.equal(getCardDueDay(a, card.id), null);
  assert.ok(!listNumbersWithDueDay().includes(a));
});

test("markCardInvoicePaid: idempotente, por numero e por vencimento; nao cria gasto nem mexe no saldo (RN07)", () => {
  const a = user();
  const b = user();
  const card = getOrCreatePaymentMethod(a, "Nubank");
  insertExpense({ fromNumber: a, amount: 100, description: "x", categoryId: null, paymentMethodId: card.id, date: "2026-10-05" });
  const countBefore = (db.prepare(`SELECT COUNT(*) AS n FROM expenses WHERE from_number = ?`).get(a) as { n: number }).n;
  const balanceBefore = getRangeBalance(a, "2026-10-01", "2026-11-01");
  assert.equal(isCardInvoicePaid(a, card.id, "2026-10-17"), false);
  assert.equal(markCardInvoicePaid(a, card.id, "2026-10-17"), true);
  assert.equal(markCardInvoicePaid(a, card.id, "2026-10-17"), false, "segunda vez nao duplica");
  assert.equal(isCardInvoicePaid(a, card.id, "2026-10-17"), true);
  assert.equal(isCardInvoicePaid(a, card.id, "2026-11-17"), false, "outra fatura");
  assert.equal(isCardInvoicePaid(b, card.id, "2026-10-17"), false, "outro numero");
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM expenses WHERE from_number = ?`).get(a) as { n: number }).n, countBefore);
  assert.deepEqual(getRangeBalance(a, "2026-10-01", "2026-11-01"), balanceBefore);
  deletePaymentMethod(a, card.id);
  assert.equal(isCardInvoicePaid(a, card.id, "2026-10-17"), false, "cartao apagado leva junto os pagamentos");
});

test("getOpenInvoices com fechamento: total atual, paga some, zerada some, antes do fechamento some, mais de 3 dias some", () => {
  const a = user();
  const card = getOrCreatePaymentMethod(a, "Nubank");
  setCardClosingDay(a, card.id, 10);
  setCardDueDay(a, card.id, 17);
  insertExpense({ fromNumber: a, amount: 300, description: "x", categoryId: null, paymentMethodId: card.id, date: "2026-10-01" });

  const open = getOpenInvoices(a, "2026-10-15");
  assert.deepEqual(open, [
    { paymentMethodId: card.id, cardName: "Nubank", dueDate: "2026-10-17", closingDate: "2026-10-10", cycle: { start: "2026-09-11", end: "2026-10-10" }, total: 300 },
  ]);
  insertExpense({ fromNumber: a, amount: 50, description: "y", categoryId: null, paymentMethodId: card.id, date: "2026-10-09" }); // lancado depois (RN02)
  assert.equal(getOpenInvoices(a, "2026-10-16")[0].total, 350);
  assert.equal(getOpenInvoices(a, "2026-10-20")[0].dueDate, "2026-10-17", "3 dias de atraso ainda conta");
  assert.deepEqual(getOpenInvoices(a, "2026-10-21"), [], "mais de 3 dias: silencio");
  assert.deepEqual(getOpenInvoices(a, "2026-10-14"), [], "faltando 3 dias: ainda nao");

  markCardInvoicePaid(a, card.id, "2026-10-17");
  assert.deepEqual(getOpenInvoices(a, "2026-10-16"), []);

  // fatura de novembro sem gasto no ciclo: nada a pagar
  assert.deepEqual(getOpenInvoices(a, "2026-11-15"), []);

  // fecha 10 e vence 11: so no dia 11 (no dia 10 a fatura ainda nao fechou)
  setCardDueDay(a, card.id, 11);
  insertExpense({ fromNumber: a, amount: 20, description: "z", categoryId: null, paymentMethodId: card.id, date: "2026-12-01" });
  assert.deepEqual(getOpenInvoices(a, "2026-12-09"), []);
  assert.deepEqual(getOpenInvoices(a, "2026-12-10"), []);
  assert.equal(getOpenInvoices(a, "2026-12-11")[0].dueDate, "2026-12-11");
});

test("getOpenInvoices sem fechamento: proxima data do dia de vencimento, sem valor; isolamento por numero", () => {
  const a = user();
  const b = user();
  const card = getOrCreatePaymentMethod(a, "Nubank");
  setCardDueDay(a, card.id, 17);
  assert.deepEqual(getOpenInvoices(a, "2026-10-15"), [
    { paymentMethodId: card.id, cardName: "Nubank", dueDate: "2026-10-17", closingDate: null, cycle: null, total: null },
  ]);
  assert.equal(getOpenInvoices(a, "2026-10-19")[0].dueDate, "2026-10-17", "atraso de 2 dias");
  assert.deepEqual(getOpenInvoices(a, "2026-10-21"), []);
  assert.equal(getOpenInvoices(a, "2026-11-16")[0].dueDate, "2026-11-17");
  assert.deepEqual(getOpenInvoices(b, "2026-10-15"), []);
});

test("classifyInvoicePaidReply: 1/2, frases claras; 3 e 'pular' nao existem aqui", () => {
  for (const text of ["1", "um", "já paguei", "paguei", "sim", "pago"]) assert.equal(classifyInvoicePaidReply(text), "paid", text);
  for (const text of ["2", "dois", "ainda não", "não", "nao paguei"]) assert.equal(classifyInvoicePaidReply(text), "not_yet", text);
  for (const text of ["3", "pular", "talvez", "já paguei a fatura", ""]) assert.equal(classifyInvoicePaidReply(text), "unclear", text);
});
