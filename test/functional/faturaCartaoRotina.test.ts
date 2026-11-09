// Card 25: rotina da fatura do cartao (fatura_cartao). Relogio simulado: runDueDailyJobs recebe o "agora"; sendText e simulado.
import { test, TestContext } from "node:test";
import assert from "node:assert/strict";
import * as whatsappClient from "../../src/whatsapp/client";
import { ensureUserSeeded, getOrCreateCategory, getOrCreatePaymentMethod, insertExpense } from "../../src/expenses/service";
import { buildCardInvoiceText, setCardClosingDay, setCardDueDay, wasInvoiceSent } from "../../src/expenses/cardInvoice";
import { cardInvoiceRunDates, CARD_INVOICE_JOB_NAME, startCardInvoiceScheduler } from "../../src/expenses/cardInvoiceScheduler";
import { resetDailyJobsForTests, runDueDailyJobs } from "../../src/scheduler/dailyJobs";
import { getJobRun, resetJobRunsForTests } from "../../src/scheduler/jobRuns";
import { blockNumber } from "../../src/access/blocklist";
import { db } from "../../src/db";

const at = (iso: string) => new Date(iso);

let seq = 0;
function user(): string {
  const n = `55110025${String(5000 + seq++)}`;
  ensureUserSeeded(n);
  return n;
}

function setup(t: TestContext) {
  db.exec(`UPDATE payment_methods SET closing_day = NULL`);
  db.exec(`DELETE FROM app_meta WHERE key LIKE 'fatura:%'`);
  resetJobRunsForTests();
  resetDailyJobsForTests();
  const sent: { to: string; text: string }[] = [];
  const failing = new Set<string>();
  t.mock.method(whatsappClient, "sendText", async (to: string, text: string) => {
    if (failing.has(to)) throw new Error("Evolution fora do ar (simulado)");
    sent.push({ to, text });
  });
  startCardInvoiceScheduler();
  return { sent, failing };
}

function card(n: string, name: string, closingDay: number) {
  const pm = getOrCreatePaymentMethod(n, name);
  assert.equal(setCardClosingDay(n, pm.id, closingDay), true);
  return pm;
}

function spend(n: string, pmId: number, amount: number, date: string, category = "Mercado", description = "compra") {
  insertExpense({ fromNumber: n, amount, description, categoryId: getOrCreateCategory(n, category).id, paymentMethodId: pmId, date });
}

const textsOf = (sent: { to: string; text: string }[], n: string) => sent.filter((m) => m.to === n).map((m) => m.text);

// ---- texto (puro) ----

const cycle = { start: "2026-09-11", end: "2026-10-10" };
const base = { total: 1234.56, count: 23, installmentCount: 0, installmentTotal: 0 };

test("texto da fatura: exemplo do card (categorias, parcelas e comparacao com a anterior)", () => {
  const text = buildCardInvoiceText({
    cardName: "Nubank",
    cycle,
    summary: {
      ...base,
      categoryTotals: [
        { name: "Mercado", total: 520 },
        { name: "Lazer", total: 310 },
        { name: "Transporte", total: 150 },
        { name: "Outros", total: 254.56 },
      ],
      installmentCount: 3,
      installmentTotal: 450,
    },
    previousTotal: 1100,
  });
  assert.equal(
    text,
    [
      "💳 Fatura do *Nubank* fechou",
      "📅 11/09 a 10/10",
      "💰 Total: R$ 1.234,56 (23 compras)",
      "🏷️ Mercado R$ 520,00 · Lazer R$ 310,00 · Transporte R$ 150,00 · Outros R$ 254,56",
      "📦 Parcelas neste ciclo: 3 (R$ 450,00)",
      "📊 Fatura anterior: R$ 1.100,00 (+12%)",
    ].join("\n")
  );
});

test("texto da fatura: sem parcelas e sem fatura anterior as linhas somem; 1 compra no singular; queda em %", () => {
  const single = buildCardInvoiceText({ cardName: "Roxo", cycle, summary: { total: 50, count: 1, categoryTotals: [{ name: "Lazer", total: 50 }], installmentCount: 0, installmentTotal: 0 } });
  assert.equal(single, "💳 Fatura do *Roxo* fechou\n📅 11/09 a 10/10\n💰 Total: R$ 50,00 (1 compra)\n🏷️ Lazer R$ 50,00");
  const zeroPrevious = buildCardInvoiceText({ cardName: "Roxo", cycle, summary: { total: 50, count: 1, categoryTotals: [], installmentCount: 0, installmentTotal: 0 }, previousTotal: 0 });
  assert.doesNotMatch(zeroPrevious, /anterior/);
  const down = buildCardInvoiceText({ cardName: "Roxo", cycle, summary: { total: 75, count: 2, categoryTotals: [], installmentCount: 0, installmentTotal: 0 }, previousTotal: 100 });
  assert.match(down, /📊 Fatura anterior: R\$ 100,00 \(-25%\)$/);
  const same = buildCardInvoiceText({ cardName: "Roxo", cycle, summary: { total: 100, count: 2, categoryTotals: [], installmentCount: 0, installmentTotal: 0 }, previousTotal: 100 });
  assert.match(same, /\(0%\)$/);
});

test("texto da fatura: mais de 5 categorias -- as 4 maiores e o resto (inclusive a categoria Outros) somado em Outros", () => {
  const text = buildCardInvoiceText({
    cardName: "Nubank",
    cycle,
    summary: {
      ...base,
      total: 210,
      categoryTotals: [
        { name: "A", total: 60 },
        { name: "B", total: 50 },
        { name: "outros", total: 40 },
        { name: "C", total: 30 },
        { name: "D", total: 20 },
        { name: "E", total: 10 },
      ],
    },
  });
  assert.match(text, /\n🏷️ A R\$ 60,00 · B R\$ 50,00 · C R\$ 30,00 · D R\$ 20,00 · Outros R\$ 50,00$/);
  const five = buildCardInvoiceText({
    cardName: "Nubank",
    cycle,
    summary: { ...base, categoryTotals: ["A", "B", "C", "D", "E"].map((name, i) => ({ name, total: 50 - i })) },
  });
  assert.match(five, /🏷️ A R\$ 50,00 · B R\$ 49,00 · C R\$ 48,00 · D R\$ 47,00 · E R\$ 46,00$/, "exatamente 5: mostra todas");
});

test("cardInvoiceRunDates: ultimos 2 dias sempre; hoje so a partir das 21h (SP)", () => {
  assert.deepEqual(cardInvoiceRunDates(at("2026-10-10T20:59:00-03:00")), ["2026-10-08", "2026-10-09"]);
  assert.deepEqual(cardInvoiceRunDates(at("2026-10-10T21:00:00-03:00")), ["2026-10-08", "2026-10-09", "2026-10-10"]);
  assert.deepEqual(cardInvoiceRunDates(at("2027-01-01T22:00:00-03:00")), ["2026-12-30", "2026-12-31", "2027-01-01"]);
});

// ---- rotina ----

test("no dia do fechamento as 21h: uma mensagem por cartao, so com o ciclo dele; antes das 21h nada; outro numero nao recebe", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const b = user();
  const nubank = card(a, "Nubank", 10);
  const roxo = card(a, "Cartão Roxo", 10); // dois cartoes no mesmo dia
  const semFechamento = getOrCreatePaymentMethod(a, "Inter");
  const outro = card(b, "Itaú", 15);
  spend(a, nubank.id, 100, "2026-09-10"); // fatura anterior
  spend(a, nubank.id, 40, "2026-09-11");
  spend(a, nubank.id, 60, "2026-10-10", "Lazer"); // no dia do fechamento: entra
  spend(a, nubank.id, 999, "2026-10-11"); // proximo ciclo
  spend(a, nubank.id, 300, "2026-10-05", "Lazer", "TV (parcela 2/3)");
  spend(a, roxo.id, 25, "2026-10-01");
  spend(a, semFechamento.id, 77, "2026-10-01");
  spend(b, outro.id, 500, "2026-10-01");

  await runDueDailyJobs(at("2026-10-10T20:59:00-03:00"));
  assert.equal(sent.length, 0);

  await runDueDailyJobs(at("2026-10-10T21:00:00-03:00"));
  const texts = textsOf(sent, a);
  assert.equal(texts.length, 2);
  assert.equal(
    texts.find((x) => x.includes("*Nubank*")),
    [
      "💳 Fatura do *Nubank* fechou",
      "📅 11/09 a 10/10",
      "💰 Total: R$ 400,00 (3 compras)",
      "🏷️ Lazer R$ 360,00 · Mercado R$ 40,00",
      "📦 Parcelas neste ciclo: 1 (R$ 300,00)",
      "📊 Fatura anterior: R$ 100,00 (+300%)",
    ].join("\n")
  );
  assert.equal(texts.find((x) => x.includes("*Cartão Roxo*")), "💳 Fatura do *Cartão Roxo* fechou\n📅 11/09 a 10/10\n💰 Total: R$ 25,00 (1 compra)\n🏷️ Mercado R$ 25,00");
  assert.equal(textsOf(sent, b).length, 0, "o cartao de B fecha em outro dia");
  assert.ok(!sent.some((m) => m.text.includes("Inter")), "forma de pagamento sem fechamento nao muda nada");
  assert.equal(getJobRun(CARD_INVOICE_JOB_NAME, "2026-10-10")?.status, "done");
  assert.equal(getJobRun(CARD_INVOICE_JOB_NAME, "2026-10-10")?.items, 2);
});

test("ciclo sem gasto: nada e enviado e a execucao nao conta como falha", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 10);
  spend(a, nubank.id, 50, "2026-10-11"); // fora do ciclo que fecha em 10/10
  await runDueDailyJobs(at("2026-10-10T21:30:00-03:00"));
  assert.equal(sent.length, 0);
  const run = getJobRun(CARD_INVOICE_JOB_NAME, "2026-10-10");
  assert.equal(run?.status, "done");
  assert.equal(run?.items, 0);
});

test("reexecucao no mesmo dia (inclusive com job_runs apagado) e gasto retroativo nao reenviam a fatura (RN06)", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 10);
  spend(a, nubank.id, 50, "2026-10-01");
  await runDueDailyJobs(at("2026-10-10T21:00:00-03:00"));
  await runDueDailyJobs(at("2026-10-10T21:01:00-03:00"));
  assert.equal(textsOf(sent, a).length, 1);
  assert.equal(wasInvoiceSent(a, nubank.id, "2026-10-10"), true);

  resetJobRunsForTests(); // simula a rotina rodando de novo do zero (ex.: banco de job_runs perdido)
  spend(a, nubank.id, 20, "2026-10-02"); // lancado depois do envio, com data dentro do ciclo ja enviado
  await runDueDailyJobs(at("2026-10-11T09:00:00-03:00"));
  assert.equal(textsOf(sent, a).length, 1);
});

test("rotina perdida (fora do ar as 21h): recupera em ate 2 dias com as datas do ciclo; no 3o dia ignora", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const b = user();
  const nubank = card(a, "Nubank", 10);
  spend(a, nubank.id, 80, "2026-10-03");
  const itau = card(b, "Itaú", 10);
  spend(b, itau.id, 90, "2026-10-03");

  // A: servidor volta no dia seguinte de manha
  await runDueDailyJobs(at("2026-10-11T08:00:00-03:00"));
  assert.deepEqual(textsOf(sent, a), ["💳 Fatura do *Nubank* fechou\n📅 11/09 a 10/10\n💰 Total: R$ 80,00 (1 compra)\n🏷️ Mercado R$ 80,00"]);
  assert.equal(textsOf(sent, b).length, 1);
  assert.equal(getJobRun(CARD_INVOICE_JOB_NAME, "2026-10-10")?.status, "done");

  // a noite do dia 11 (o proprio dia 11 nao e fechamento) e o dia 12 nao repetem a de 10/10
  await runDueDailyJobs(at("2026-10-11T21:00:00-03:00"));
  await runDueDailyJobs(at("2026-10-12T21:00:00-03:00"));
  assert.equal(textsOf(sent, a).length, 1);
});

test("recuperacao no limite: fechamento 06/11 visto em 08/11 sai; visto em 09/11 nao", async (t) => {
  const first = setup(t);
  const d = user();
  const ok = card(d, "Nubank", 6);
  spend(d, ok.id, 10, "2026-11-01");
  await runDueDailyJobs(at("2026-11-08T08:00:00-03:00"));
  assert.equal(textsOf(first.sent, d).length, 1);
  assert.match(textsOf(first.sent, d)[0], /📅 07\/10 a 06\/11/);

  const second = setup(t);
  const e = user();
  const late = card(e, "Nubank", 6);
  spend(e, late.id, 10, "2026-11-01");
  await runDueDailyJobs(at("2026-11-09T08:00:00-03:00"));
  assert.equal(textsOf(second.sent, e).length, 0);
  assert.equal(getJobRun(CARD_INVOICE_JOB_NAME, "2026-11-06"), null);
});

test("falha ao enviar pra um cliente nao derruba os outros; nova tentativa manda so pra quem faltou", async (t) => {
  const { sent, failing } = setup(t);
  const a = user();
  const b = user();
  const cardA = card(a, "Nubank", 10);
  const cardB = card(b, "Nubank", 10);
  spend(a, cardA.id, 10, "2026-10-01");
  spend(b, cardB.id, 20, "2026-10-01");
  failing.add(a);

  await runDueDailyJobs(at("2026-10-10T21:00:00-03:00"));
  assert.equal(textsOf(sent, a).length, 0);
  assert.equal(textsOf(sent, b).length, 1);
  assert.equal(getJobRun(CARD_INVOICE_JOB_NAME, "2026-10-10")?.status, "failed");

  failing.delete(a);
  await runDueDailyJobs(at("2026-10-10T21:01:00-03:00"));
  assert.equal(textsOf(sent, a).length, 1);
  assert.equal(textsOf(sent, b).length, 1, "B nao recebe em dobro");
  assert.equal(getJobRun(CARD_INVOICE_JOB_NAME, "2026-10-10")?.status, "done");
});

test("fechamento dia 31: abril fecha dia 30 e maio comeca em 01/05; troca do dia vale no proximo fechamento (RN09); nome vigente", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 31);
  spend(a, nubank.id, 10, "2026-04-30");
  spend(a, nubank.id, 20, "2026-05-01");
  await runDueDailyJobs(at("2026-04-30T21:00:00-03:00"));
  assert.match(textsOf(sent, a)[0], /📅 01\/04 a 30\/04\n💰 Total: R\$ 10,00/);

  db.prepare(`UPDATE payment_methods SET name = 'Roxinho' WHERE id = ?`).run(nubank.id);
  await runDueDailyJobs(at("2026-05-31T21:00:00-03:00"));
  assert.match(textsOf(sent, a)[1], /^💳 Fatura do \*Roxinho\* fechou\n📅 01\/05 a 31\/05\n💰 Total: R\$ 20,00 \(1 compra\)/);
  assert.match(textsOf(sent, a)[1], /📊 Fatura anterior: R\$ 10,00 \(\+100%\)/);

  setCardClosingDay(a, nubank.id, 15);
  spend(a, nubank.id, 5, "2026-06-20");
  await runDueDailyJobs(at("2026-06-30T21:00:00-03:00"));
  assert.equal(textsOf(sent, a).length, 2, "com o dia trocado pra 15, 30/06 nao e mais fechamento");
  await runDueDailyJobs(at("2026-07-15T21:00:00-03:00"));
  assert.match(textsOf(sent, a)[2], /📅 16\/06 a 15\/07/);
});

test("numero bloqueado: sendText nao entrega e a rotina segue (mesma regra de acesso dos relatorios)", async (t) => {
  setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 10);
  spend(a, nubank.id, 10, "2026-10-01");
  blockNumber(a);
  t.mock.restoreAll();
  const delivered: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    delivered.push(String(url));
    return new Response("{}", { status: 200 });
  });
  await runDueDailyJobs(at("2026-10-10T21:00:00-03:00"));
  assert.equal(delivered.length, 0, "nada chega na Evolution API pra numero bloqueado");
  assert.equal(getJobRun(CARD_INVOICE_JOB_NAME, "2026-10-10")?.status, "done");
});

test("Card 26: com dia de vencimento, o resumo da fatura traz a linha 'Vence dia'; sem vencimento, nada muda", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 10);
  setCardDueDay(a, nubank.id, 17);
  const roxo = card(a, "Roxo", 25);
  setCardDueDay(a, roxo.id, 5);
  spend(a, nubank.id, 50, "2026-10-01");
  spend(a, roxo.id, 30, "2026-10-01");
  await runDueDailyJobs(at("2026-10-10T21:00:00-03:00"));
  assert.equal(textsOf(sent, a)[0], "💳 Fatura do *Nubank* fechou\n📅 11/09 a 10/10\n📆 Vence dia 17/10\n💰 Total: R$ 50,00 (1 compra)\n🏷️ Mercado R$ 50,00");
  await runDueDailyJobs(at("2026-10-25T21:00:00-03:00"));
  assert.match(textsOf(sent, a)[1], /^💳 Fatura do \*Roxo\* fechou\n📅 26\/09 a 25\/10\n📆 Vence dia 05\/11\n💰/);
  setCardDueDay(a, nubank.id, null);
  spend(a, nubank.id, 10, "2026-10-20");
  await runDueDailyJobs(at("2026-11-10T21:00:00-03:00"));
  assert.doesNotMatch(textsOf(sent, a)[2], /Vence/);
});
