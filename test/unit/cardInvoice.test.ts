// Card 25: dia de fechamento do cartao -- ciclo puro, cadastro e resumo do ciclo (SQLite de teste).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  closingDateInMonth,
  findCardForClosing,
  getCardClosingDay,
  getCardInvoiceCycle,
  getCardInvoiceSummary,
  getClosingDays,
  isClosingDate,
  isValidClosingDay,
  previousInvoiceCycle,
  setCardClosingDay,
} from "../../src/expenses/cardInvoice";
import { ensureUserSeeded, getOrCreateCategory, getOrCreatePaymentMethod, insertExpense } from "../../src/expenses/service";

let seq = 0;
function user(): string {
  const n = `55110025${String(seq++).padStart(4, "0")}`;
  ensureUserSeeded(n);
  return n;
}

test("getCardInvoiceCycle: tabela de dias de fechamento (mes curto, bissexto, virada de ano)", () => {
  const cases: [number, string, string][] = [
    // [dia de fechamento, data do fechamento, inicio esperado]
    [10, "2026-10-10", "2026-09-11"],
    [1, "2026-10-01", "2026-09-02"], // fechamento no dia 1: do dia 2 do mes anterior ao dia 1
    [1, "2027-01-01", "2026-12-02"],
    [10, "2027-01-10", "2026-12-11"], // virada de ano
    [28, "2027-02-28", "2027-01-29"],
    [29, "2027-02-28", "2027-01-30"], // fevereiro sem dia 29
    [29, "2028-02-29", "2028-01-30"], // ano bissexto
    [29, "2027-03-29", "2027-03-01"], // fechou 28/02 (efetivo) -> comeca 01/03
    [30, "2027-02-28", "2027-01-31"],
    [30, "2026-12-30", "2026-12-01"],
    [31, "2026-04-30", "2026-04-01"], // abril fecha dia 30
    [31, "2026-05-31", "2026-05-01"], // o ciclo seguinte comeca no dia seguinte ao 30/04
    [31, "2027-02-28", "2027-02-01"],
    [31, "2028-02-29", "2028-02-01"],
    [31, "2027-03-31", "2027-03-01"], // depois de 28/02
    [31, "2026-12-31", "2026-12-01"],
    [31, "2027-01-31", "2027-01-01"],
  ];
  for (const [day, closing, start] of cases) {
    assert.deepEqual(getCardInvoiceCycle(day, closing), { start, end: closing }, `dia ${day} em ${closing}`);
  }
});

test("closingDateInMonth / isClosingDate: dia efetivo do fechamento", () => {
  assert.equal(closingDateInMonth(31, "2026-04"), "2026-04-30");
  assert.equal(closingDateInMonth(31, "2027-02"), "2027-02-28");
  assert.equal(closingDateInMonth(30, "2028-02"), "2028-02-29");
  assert.equal(closingDateInMonth(5, "2026-11"), "2026-11-05");
  assert.equal(isClosingDate(31, "2026-04-30"), true);
  assert.equal(isClosingDate(31, "2026-05-30"), false);
  assert.equal(isClosingDate(10, "2026-10-10"), true);
  assert.equal(isClosingDate(10, "2026-10-11"), false);
  assert.equal(isClosingDate(29, "2027-02-28"), true);
});

test("previousInvoiceCycle: ciclo anterior com o mesmo dia de fechamento", () => {
  assert.deepEqual(previousInvoiceCycle(10, getCardInvoiceCycle(10, "2026-10-10")), { start: "2026-08-11", end: "2026-09-10" });
  assert.deepEqual(previousInvoiceCycle(31, getCardInvoiceCycle(31, "2026-05-31")), { start: "2026-04-01", end: "2026-04-30" });
});

test("isValidClosingDay: so inteiro de 1 a 31", () => {
  for (const ok of [1, 10, 31]) assert.equal(isValidClosingDay(ok), true, String(ok));
  for (const bad of [0, 32, -1, 10.5, NaN, "10", null, undefined]) assert.equal(isValidClosingDay(bad), false, String(bad));
});

test("setCardClosingDay: salva, limpa, recusa dia invalido e forma de pagamento de outro numero", () => {
  const a = user();
  const b = user();
  const card = getOrCreatePaymentMethod(a, "Nubank");
  assert.equal(getCardClosingDay(a, card.id), null);
  assert.equal(setCardClosingDay(a, card.id, 10), true);
  assert.equal(getCardClosingDay(a, card.id), 10);
  assert.deepEqual([...getClosingDays(a).entries()], [[card.id, 10]]);
  assert.equal(setCardClosingDay(a, card.id, 0), false);
  assert.equal(setCardClosingDay(a, card.id, 32), false);
  assert.equal(getCardClosingDay(a, card.id), 10, "dia invalido nao muda nada");
  assert.equal(setCardClosingDay(b, card.id, 5), false, "outro numero nao mexe no cartao");
  assert.equal(getCardClosingDay(a, card.id), 10);
  assert.equal(setCardClosingDay(a, card.id, null), true);
  assert.equal(getCardClosingDay(a, card.id), null);
  assert.equal(getClosingDays(a).size, 0);
});

test("findCardForClosing: nome exato, nome dentro do texto, parte unica do nome; nunca cria", () => {
  const a = user();
  const nubank = getOrCreatePaymentMethod(a, "Nubank");
  const roxo = getOrCreatePaymentMethod(a, "Cartão Roxo");
  getOrCreatePaymentMethod(a, "Pix");
  assert.equal(findCardForClosing(a, "nubank")?.id, nubank.id);
  assert.equal(findCardForClosing(a, "cartão nubank")?.id, nubank.id);
  assert.equal(findCardForClosing(a, "o cartao do Nubank")?.id, nubank.id);
  assert.equal(findCardForClosing(a, "roxo")?.id, roxo.id);
  assert.equal(findCardForClosing(a, "cartao roxo")?.id, roxo.id);
  assert.equal(findCardForClosing(a, "Itaú"), null);
  assert.equal(findCardForClosing(a, ""), null);
  assert.equal(findCardForClosing(a, "ro"), null, "texto curto demais nao adivinha");
});

test("getCardInvoiceSummary: compra no dia do fechamento entra, no dia seguinte nao; parcelas; so o cartao e o numero certos", () => {
  const a = user();
  const b = user();
  const card = getOrCreatePaymentMethod(a, "Nubank");
  const pix = getOrCreatePaymentMethod(a, "Pix");
  const mercado = getOrCreateCategory(a, "Mercado");
  const lazer = getOrCreateCategory(a, "Lazer");
  const add = (n: string, amount: number, date: string, opts: { pm?: number | null; cat?: number | null; description?: string } = {}) =>
    insertExpense({
      fromNumber: n,
      amount,
      description: opts.description ?? "compra",
      categoryId: opts.cat === undefined ? mercado.id : opts.cat,
      paymentMethodId: opts.pm === undefined ? card.id : opts.pm,
      date,
    });

  add(a, 10, "2026-09-10"); // ultimo dia do ciclo anterior
  add(a, 20, "2026-09-11"); // primeiro dia do ciclo
  add(a, 30, "2026-10-09", { cat: lazer.id });
  add(a, 40, "2026-10-10"); // no dia do fechamento: entra (RN02)
  add(a, 50, "2026-10-11"); // dia seguinte: fica pro proximo
  add(a, 100, "2026-10-05", { description: "TV (parcela 2/3)", cat: lazer.id });
  add(a, 7, "2026-10-01", { cat: null });
  add(a, 999, "2026-10-01", { pm: pix.id }); // outra forma de pagamento
  const otherCard = getOrCreatePaymentMethod(b, "Nubank");
  insertExpense({ fromNumber: b, amount: 555, description: "x", categoryId: null, paymentMethodId: otherCard.id, date: "2026-10-01" });

  const summary = getCardInvoiceSummary(a, card.id, getCardInvoiceCycle(10, "2026-10-10"));
  assert.equal(summary.total, 20 + 30 + 40 + 100 + 7);
  assert.equal(summary.count, 5);
  assert.equal(summary.installmentCount, 1);
  assert.equal(summary.installmentTotal, 100);
  assert.deepEqual(summary.categoryTotals, [
    { name: "Lazer", total: 130 },
    { name: "Mercado", total: 60 },
    { name: "Sem categoria", total: 7 },
  ]);

  const empty = getCardInvoiceSummary(a, card.id, getCardInvoiceCycle(10, "2026-12-10"));
  assert.deepEqual(empty, { total: 0, count: 0, categoryTotals: [], installmentCount: 0, installmentTotal: 0 });
  assert.equal(getCardInvoiceSummary(b, otherCard.id, getCardInvoiceCycle(10, "2026-10-10")).total, 555);
  assert.equal(getCardInvoiceSummary(b, card.id, getCardInvoiceCycle(10, "2026-10-10")).count, 0, "isolamento por numero");
});
