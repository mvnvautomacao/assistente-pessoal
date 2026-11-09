// Card 26: rotina fatura_vencimento (lembretes de pagar a fatura). Relogio simulado: runDueDailyJobs recebe o "agora"; sendText e simulado.
import { test, TestContext } from "node:test";
import assert from "node:assert/strict";
import * as whatsappClient from "../../src/whatsapp/client";
import { ensureUserSeeded, getOrCreatePaymentMethod, insertExpense } from "../../src/expenses/service";
import { buildInvoiceReminderText, dueReminderType, markCardInvoicePaid, setCardClosingDay, setCardDueDay, wasDueReminderSent } from "../../src/expenses/cardInvoice";
import { getPendingInvoicePaid } from "../../src/expenses/pendingInvoicePaid";
import { CARD_INVOICE_DUE_JOB_NAME, startCardInvoiceDueScheduler } from "../../src/expenses/cardInvoiceDueScheduler";
import { resetDailyJobsForTests, runDueDailyJobs } from "../../src/scheduler/dailyJobs";
import { getJobRun, resetJobRunsForTests } from "../../src/scheduler/jobRuns";
import { db } from "../../src/db";

const at = (iso: string) => new Date(iso);
const OPTIONS = "Já pagou?\n1 ✅ Já paguei\n2 ⏰ Ainda não";

let seq = 0;
function user(): string {
  const n = `55110026${String(5000 + seq++)}`;
  ensureUserSeeded(n);
  return n;
}

function setup(t: TestContext) {
  db.exec(`UPDATE payment_methods SET due_day = NULL, closing_day = NULL`);
  db.exec(`DELETE FROM app_meta WHERE key LIKE 'fatura_venc:%'`);
  db.exec(`DELETE FROM pending_state WHERE kind = 'invoice_paid'`);
  resetJobRunsForTests();
  resetDailyJobsForTests();
  const sent: { to: string; text: string }[] = [];
  const failing = new Set<string>();
  t.mock.method(whatsappClient, "sendText", async (to: string, text: string) => {
    if (failing.has(to)) throw new Error("Evolution fora do ar (simulado)");
    sent.push({ to, text });
  });
  startCardInvoiceDueScheduler();
  return { sent, failing };
}

function card(n: string, name: string, dueDay: number, closingDay?: number) {
  const pm = getOrCreatePaymentMethod(n, name);
  setCardDueDay(n, pm.id, dueDay);
  if (closingDay !== undefined) setCardClosingDay(n, pm.id, closingDay);
  return pm;
}

const spend = (n: string, pmId: number, amount: number, date: string) =>
  insertExpense({ fromNumber: n, amount, description: "compra", categoryId: null, paymentMethodId: pmId, date });
const textsOf = (sent: { to: string; text: string }[], n: string) => sent.filter((m) => m.to === n).map((m) => m.text);
const nine = (date: string) => at(`${date}T09:00:00-03:00`);

// ---- puro ----

test("dueReminderType: 2 dias antes, vespera, no dia, atraso de 1 a 3 dias; fora disso nada", () => {
  assert.equal(dueReminderType("2026-10-17", "2026-10-14"), null);
  assert.equal(dueReminderType("2026-10-17", "2026-10-15"), "d2");
  assert.equal(dueReminderType("2026-10-17", "2026-10-16"), "d1");
  assert.equal(dueReminderType("2026-10-17", "2026-10-17"), "d0");
  assert.equal(dueReminderType("2026-10-17", "2026-10-18"), "late");
  assert.equal(dueReminderType("2026-10-17", "2026-10-20"), "late");
  assert.equal(dueReminderType("2026-10-17", "2026-10-21"), null);
  assert.equal(dueReminderType("2027-01-01", "2026-12-30"), "d2", "virada de ano");
});

test("textos dos lembretes: com e sem valor, nos quatro avisos", () => {
  const base = { cardName: "Nubank", dueDate: "2026-10-17", closingDate: "2026-10-10", total: 1234.56 };
  assert.equal(buildInvoiceReminderText({ ...base, type: "d2" }), `💳 A fatura do *Nubank* vence em 2 dias (17/10)\n💰 R$ 1.234,56 (fechada em 10/10)\n${OPTIONS}`);
  assert.equal(buildInvoiceReminderText({ ...base, type: "d1" }), `💳 A fatura do *Nubank* vence amanhã (17/10)\n💰 R$ 1.234,56 (fechada em 10/10)\n${OPTIONS}`);
  assert.equal(buildInvoiceReminderText({ ...base, type: "d0" }), `🔔 A fatura do *Nubank* vence HOJE (17/10).\n💰 R$ 1.234,56 (fechada em 10/10)\n${OPTIONS}`);
  assert.equal(buildInvoiceReminderText({ ...base, type: "late" }), `⚠️ A fatura do *Nubank* venceu em 17/10 e ainda está em aberto.\n💰 R$ 1.234,56 (fechada em 10/10)\n${OPTIONS}`);
  assert.equal(buildInvoiceReminderText({ cardName: "Nubank", dueDate: "2026-10-17", closingDate: null, total: null, type: "d2" }), `💳 A fatura do *Nubank* vence em 2 dias (17/10)\n${OPTIONS}`);
});

// ---- rotina ----

test("fecha 10, vence 17: avisos em 15, 16 e 17 as 9h com o valor; antes das 9h nada; abre a pergunta 'ja pagou?'", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 17, 10);
  spend(a, nubank.id, 300, "2026-10-01");

  await runDueDailyJobs(nine("2026-10-14"));
  await runDueDailyJobs(at("2026-10-15T08:59:00-03:00"));
  assert.equal(sent.length, 0);

  await runDueDailyJobs(nine("2026-10-15"));
  assert.deepEqual(textsOf(sent, a), [`💳 A fatura do *Nubank* vence em 2 dias (17/10)\n💰 R$ 300,00 (fechada em 10/10)\n${OPTIONS}`]);
  const { askedAt, ...head } = getPendingInvoicePaid(a)!.head;
  assert.deepEqual(head, { paymentMethodId: nubank.id, cardName: "Nubank", dueDate: "2026-10-17", type: "d2" });
  assert.equal(typeof askedAt, "number", "cada pergunta guarda quando foi feita (validade propria)");

  spend(a, nubank.id, 50, "2026-10-08"); // lancado depois: o valor reflete o total atual (RN02)
  await runDueDailyJobs(nine("2026-10-16"));
  assert.match(textsOf(sent, a)[1], /^💳 A fatura do \*Nubank\* vence amanhã \(17\/10\)\n💰 R\$ 350,00/);
  assert.equal(getPendingInvoicePaid(a)?.head.type, "d1", "a pergunta nova substitui a anterior do mesmo cartao");

  await runDueDailyJobs(nine("2026-10-17"));
  assert.match(textsOf(sent, a)[2], /^🔔 A fatura do \*Nubank\* vence HOJE \(17\/10\)\./);
  assert.equal(getJobRun(CARD_INVOICE_DUE_JOB_NAME, "2026-10-17")?.status, "done");

  // sem resposta: um unico aviso de atraso, e depois silencio
  await runDueDailyJobs(nine("2026-10-18"));
  await runDueDailyJobs(nine("2026-10-19"));
  await runDueDailyJobs(nine("2026-10-21"));
  assert.equal(textsOf(sent, a).length, 4);
  assert.match(textsOf(sent, a)[3], /^⚠️ A fatura do \*Nubank\* venceu em 17\/10 e ainda está em aberto\./);
});

test("fatura paga nao recebe mais aviso; ciclo sem gasto nao avisa (nada a pagar)", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 17, 10);
  spend(a, nubank.id, 300, "2026-10-01");
  await runDueDailyJobs(nine("2026-10-15"));
  markCardInvoicePaid(a, nubank.id, "2026-10-17");
  await runDueDailyJobs(nine("2026-10-16"));
  await runDueDailyJobs(nine("2026-10-17"));
  await runDueDailyJobs(nine("2026-10-18"));
  assert.equal(textsOf(sent, a).length, 1);

  // novembro: nenhuma compra no ciclo de 11/10 a 10/11
  await runDueDailyJobs(nine("2026-11-15"));
  await runDueDailyJobs(nine("2026-11-17"));
  assert.equal(textsOf(sent, a).length, 1);
});

test("sem fechamento cadastrado: os tres avisos saem sem valor", async (t) => {
  const { sent } = setup(t);
  const a = user();
  card(a, "Nubank", 17);
  await runDueDailyJobs(nine("2026-10-15"));
  await runDueDailyJobs(nine("2026-10-16"));
  await runDueDailyJobs(nine("2026-10-17"));
  const texts = textsOf(sent, a);
  assert.equal(texts.length, 3);
  assert.equal(texts[0], `💳 A fatura do *Nubank* vence em 2 dias (17/10)\n${OPTIONS}`);
  assert.ok(texts.every((x) => !x.includes("R$")));
});

test("fecha 10 e vence 11: so sai o aviso do dia 11 (os anteriores cairiam antes ou no dia do fechamento)", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 11, 10);
  spend(a, nubank.id, 40, "2026-10-01");
  await runDueDailyJobs(nine("2026-10-09"));
  await runDueDailyJobs(nine("2026-10-10"));
  assert.equal(sent.length, 0);
  await runDueDailyJobs(nine("2026-10-11"));
  assert.deepEqual(textsOf(sent, a), [`🔔 A fatura do *Nubank* vence HOJE (11/10).\n💰 R$ 40,00 (fechada em 10/10)\n${OPTIONS}`]);
});

test("vencimento dia 31 em mes curto vence no ultimo dia; fecha 25 e vence 5 vira o mes", async (t) => {
  const { sent } = setup(t);
  const a = user();
  card(a, "Nubank", 31);
  await runDueDailyJobs(nine("2026-04-28"));
  assert.match(textsOf(sent, a)[0], /vence em 2 dias \(30\/04\)/);
  const b = user();
  const roxo = card(b, "Roxo", 5, 25);
  spend(b, roxo.id, 10, "2026-10-20");
  await runDueDailyJobs(nine("2026-11-03"));
  assert.match(textsOf(sent, b)[0], /^💳 A fatura do \*Roxo\* vence em 2 dias \(05\/11\)\n💰 R\$ 10,00 \(fechada em 25\/10\)/);
});

test("reexecucao (inclusive com job_runs apagado) nao repete o mesmo aviso (RN05)", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 17, 10);
  spend(a, nubank.id, 30, "2026-10-01");
  await runDueDailyJobs(nine("2026-10-15"));
  await runDueDailyJobs(at("2026-10-15T10:00:00-03:00"));
  resetJobRunsForTests();
  await runDueDailyJobs(at("2026-10-15T11:00:00-03:00"));
  assert.equal(textsOf(sent, a).length, 1);
  assert.equal(wasDueReminderSent(a, nubank.id, "2026-10-17", "d2"), true);
});

test("fora do ar nos dias anteriores: '2 dias antes' e 'vespera' nao sao reenviados, mas o aviso do dia sai; recupera no mesmo dia", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = card(a, "Nubank", 17, 10);
  spend(a, nubank.id, 30, "2026-10-01");
  // servidor volta no dia 17 a tarde (perdeu 15, 16 e as 9h de 17)
  await runDueDailyJobs(at("2026-10-17T15:30:00-03:00"));
  assert.equal(textsOf(sent, a).length, 1);
  assert.match(textsOf(sent, a)[0], /^🔔 A fatura do \*Nubank\* vence HOJE/);
});

test("falha ao enviar pra um cliente nao derruba os outros; nova tentativa manda so pra quem faltou; dois cartoes = duas mensagens", async (t) => {
  const { sent, failing } = setup(t);
  const a = user();
  const b = user();
  card(a, "Nubank", 17);
  card(a, "Roxo", 17);
  card(b, "Nubank", 17);
  failing.add(a);
  await runDueDailyJobs(nine("2026-10-15"));
  assert.equal(textsOf(sent, a).length, 0);
  assert.equal(textsOf(sent, b).length, 1, "B recebe so o dele");
  assert.equal(getPendingInvoicePaid(a), null, "envio que falhou nao abre pergunta");
  assert.equal(getJobRun(CARD_INVOICE_DUE_JOB_NAME, "2026-10-15")?.status, "failed");

  failing.delete(a);
  await runDueDailyJobs(at("2026-10-15T09:01:00-03:00"));
  assert.equal(textsOf(sent, a).length, 2);
  assert.equal(textsOf(sent, b).length, 1);
  const pending = getPendingInvoicePaid(a)!;
  assert.equal(pending.head.cardName, "Nubank");
  assert.deepEqual(pending.queued.map((q) => q.cardName), ["Roxo"], "uma pergunta por vez (RN09)");
});

test("sem vencimento cadastrado nada muda; remover o vencimento para os avisos", async (t) => {
  const { sent } = setup(t);
  const a = user();
  const nubank = getOrCreatePaymentMethod(a, "Nubank");
  setCardClosingDay(a, nubank.id, 10);
  spend(a, nubank.id, 30, "2026-10-01");
  await runDueDailyJobs(nine("2026-10-15"));
  assert.equal(sent.length, 0);
  setCardDueDay(a, nubank.id, 17);
  await runDueDailyJobs(nine("2026-10-16"));
  assert.equal(textsOf(sent, a).length, 1);
  setCardDueDay(a, nubank.id, null);
  await runDueDailyJobs(nine("2026-10-17"));
  assert.equal(textsOf(sent, a).length, 1);
});
