// Card 26: vencimento do cartao pelo WhatsApp (set_card_due / remove_card_due) e a pergunta "ja pagou a fatura?" (1 / 2, frase livre e audio do
// Card 24, fila com o aviso de conta fixa). IA, Whisper e envio sao simulados (helpers/botApp).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Interpretation } from "../../src/ai/interpret";
import { audioMsg, bootApp, msg, BotApp } from "../helpers/botApp";
import { ensureUserSeeded, getOrCreatePaymentMethod, insertExpense, listPaymentMethods, setDefaultPaymentMethod } from "../../src/expenses/service";
import { allowNumber } from "../../src/access/allowlist";
import { getCardDueDay, isCardInvoicePaid, setCardClosingDay } from "../../src/expenses/cardInvoice";
import { enqueueInvoicePaid, getPendingInvoicePaid } from "../../src/expenses/pendingInvoicePaid";
import { createBillAlert } from "../../src/bills/service";
import { setPendingBillCheckin } from "../../src/bills/pendingCheckin";
import { db } from "../../src/db";

const NOW = new Date("2026-10-15T12:00:00-03:00").getTime();
const OPTIONS = "1 ✅ Já paguei\n2 ⏰ Ainda não";
const CONFIRM_TAIL = "1 Sim, é isso\n2 Não, ver as opções";

let seq = 0;
function user(): string {
  const n = `55110026${String(7000 + seq++)}`;
  ensureUserSeeded(n);
  allowNumber(n);
  setDefaultPaymentMethod(n, getOrCreatePaymentMethod(n, "Pix").id);
  return n;
}

async function say(app: BotApp, n: string, text: string, ...actions: Interpretation[]) {
  if (actions.length) app.queueReply(actions);
  app.resetLimit();
  await app.handle(msg(n, text));
  return app.last();
}

async function speak(app: BotApp, n: string, transcript: string) {
  app.queueTranscription(transcript);
  app.resetLimit();
  await app.handle(audioMsg(n));
  return app.last();
}

const expenseCount = (n: string) => (db.prepare(`SELECT COUNT(*) AS c FROM expenses WHERE from_number = ?`).get(n) as { c: number }).c;

function openQuestion(n: string, cardName = "Nubank", dueDate = "2026-10-17", type: "d2" | "d1" | "d0" | "late" = "d2") {
  const card = getOrCreatePaymentMethod(n, cardName);
  enqueueInvoicePaid(n, { paymentMethodId: card.id, cardName: card.name, dueDate, type });
  return card;
}

test("'o cartao nubank vence dia 17': salva e confirma; sem fechamento orienta a cadastrar o fechamento", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const card = getOrCreatePaymentMethod(n, "Nubank");
  const reply = await say(app, n, "o cartão nubank vence dia 17", { type: "set_card_due", payment_method: "nubank", day_of_month: 17 });
  assert.equal(getCardDueDay(n, card.id), 17);
  assert.equal(
    reply,
    '✅ Vencimento do cartão *Nubank* salvo: dia 17. Te aviso 2 dias antes, na véspera e no dia.\nVou te lembrar do vencimento, mas sem o valor da fatura. Pra eu mostrar o valor, cadastre também o fechamento: "o cartão Nubank fecha dia 10".'
  );

  setCardClosingDay(n, card.id, 10);
  assert.equal(
    await say(app, n, "o nubank vence dia 18", { type: "set_card_due", payment_method: "Nubank", day_of_month: 18 }),
    "✅ Vencimento do cartão *Nubank* salvo: dia 18. Te aviso 2 dias antes, na véspera e no dia."
  );
  assert.equal(getCardDueDay(n, card.id), 18);
});

test("vencimento: dia invalido, cartao inexistente (nao cria), sem nome, remover e remover sem vencimento", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const card = getOrCreatePaymentMethod(n, "Nubank");
  for (const day of [0, 32, 7.5, undefined, "x" as unknown as number]) {
    assert.equal(await say(app, n, "o nubank vence dia x", { type: "set_card_due", payment_method: "Nubank", day_of_month: day }), "O dia de vencimento precisa ser um número de 1 a 31.");
  }
  assert.equal(getCardDueDay(n, card.id), null);

  const before = listPaymentMethods(n).map((m) => m.name);
  assert.equal(await say(app, n, "o itau vence dia 5", { type: "set_card_due", payment_method: "Itaú", day_of_month: 5 }), `Não achei o cartão "Itaú". Seus cartões: ${before.join(", ")}.`);
  assert.deepEqual(listPaymentMethods(n).map((m) => m.name), before);
  assert.equal(await say(app, n, "o cartao vence dia 5", { type: "set_card_due", day_of_month: 5 }), 'Qual cartão? Me diga, ex: "o cartão Nubank vence dia 17".');

  assert.equal(await say(app, n, "tira o vencimento do nubank", { type: "remove_card_due", payment_method: "nubank" }), "O cartão *Nubank* não tem dia de vencimento cadastrado.");
  await say(app, n, "o nubank vence dia 17", { type: "set_card_due", payment_method: "Nubank", day_of_month: 17 });
  assert.equal(await say(app, n, "tira o vencimento do nubank", { type: "remove_card_due", payment_method: "nubank" }), "✅ Pronto, não vou mais te lembrar do vencimento da fatura do *Nubank*.");
  assert.equal(getCardDueDay(n, card.id), null);
});

test("'1' marca a fatura como paga, sem criar gasto; '2' mantem em aberto e explica o que ainda vem", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const card = openQuestion(n);
  insertExpense({ fromNumber: n, amount: 80, description: "x", categoryId: null, paymentMethodId: card.id, date: "2026-10-01" });
  const before = expenseCount(n);
  assert.equal(await say(app, n, "1"), "✅ Fatura do *Nubank* marcada como paga. Não te aviso mais dela.");
  assert.equal(isCardInvoicePaid(n, card.id, "2026-10-17"), true);
  assert.equal(expenseCount(n), before, "pagar a fatura nao e gastar (RN07)");
  assert.equal(getPendingInvoicePaid(n), null);

  const m = user();
  const other = openQuestion(m, "Nubank", "2026-10-17", "d2");
  assert.equal(await say(app, m, "ainda não"), "Combinado, a fatura do *Nubank* continua em aberto. Te lembro de novo amanhã.");
  assert.equal(isCardInvoicePaid(m, other.id, "2026-10-17"), false);
  openQuestion(m, "Nubank", "2026-10-17", "d0");
  assert.equal(await say(app, m, "2"), "Combinado, a fatura do *Nubank* continua em aberto. Se ela passar do vencimento sem pagamento, te aviso mais uma vez.");
  openQuestion(m, "Nubank", "2026-10-17", "late");
  assert.equal(await say(app, m, "2"), "Combinado, a fatura do *Nubank* continua em aberto. Não vou mais te avisar dela.");
});

test("resposta ambigua repete a pergunta; frase livre 'ja paguei a fatura' pede confirmacao e so marca depois do 1", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const card = openQuestion(n);
  assert.equal(await say(app, n, "3"), `Não entendi 🤔 Sobre a fatura do *Nubank*, responde *1* ou *2*:\n${OPTIONS}`);
  assert.equal(await say(app, n, "já paguei a fatura"), `Entendi que foi *1 ✅ Já paguei*. Confirma?\n${CONFIRM_TAIL}`);
  assert.equal(isCardInvoicePaid(n, card.id, "2026-10-17"), false, "nada aplicado ainda");
  assert.equal(await say(app, n, "1"), "✅ Fatura do *Nubank* marcada como paga. Não te aviso mais dela.");
  assert.equal(isCardInvoicePaid(n, card.id, "2026-10-17"), true);
});

test("audio 'ja paguei a fatura': mostra o que ouviu, sugere a opcao 1 e so marca depois da confirmacao", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const card = openQuestion(n);
  assert.equal(await speak(app, n, "Já paguei a fatura."), `🎧 Ouvi: "Já paguei a fatura."\nEntendi que foi *1 ✅ Já paguei*. Confirma?\n${CONFIRM_TAIL}`);
  assert.equal(isCardInvoicePaid(n, card.id, "2026-10-17"), false);
  await say(app, n, "1");
  assert.equal(isCardInvoicePaid(n, card.id, "2026-10-17"), true);
});

test("fila: dois cartoes -- uma pergunta por vez; depois do primeiro, a do segundo sai de novo", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const nubank = openQuestion(n, "Nubank", "2026-10-17");
  const roxo = openQuestion(n, "Roxo", "2026-10-17");
  assert.equal(await say(app, n, "1"), `Sobre a fatura do *Roxo* (vence 17/10): já pagou?\n${OPTIONS}`);
  assert.equal(isCardInvoicePaid(n, nubank.id, "2026-10-17"), true);
  assert.equal(isCardInvoicePaid(n, roxo.id, "2026-10-17"), false);
  assert.equal(await say(app, n, "1"), "✅ Fatura do *Roxo* marcada como paga. Não te aviso mais dela.");
  assert.equal(isCardInvoicePaid(n, roxo.id, "2026-10-17"), true);
});

test("fila com o aviso de conta fixa (RN09): o '1' responde a conta; depois a pergunta da fatura sai de novo", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const bill = createBillAlert({ fromNumber: n, name: "Conta de luz", dayOfMonth: 15 });
  setPendingBillCheckin(n, { billAlertId: bill.id, name: bill.name, recurrenceType: bill.recurrence_type, intervalDays: bill.interval_days });
  const card = openQuestion(n);
  assert.equal(await say(app, n, "3"), `Sobre a fatura do *Nubank* (vence 17/10): já pagou?\n${OPTIONS}`);
  assert.match(app.sent.at(-2)!.text, /pulei Conta de luz/, "o 3 (pular) foi pra conta, que era a da vez");
  assert.equal(isCardInvoicePaid(n, card.id, "2026-10-17"), false);
  await say(app, n, "1");
  assert.equal(isCardInvoicePaid(n, card.id, "2026-10-17"), true);
});

test("pergunta nova do mesmo cartao substitui a anterior; cartao apagado antes da resposta e deixado de lado", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  openQuestion(n, "Nubank", "2026-10-17", "d2");
  const card = openQuestion(n, "Nubank", "2026-10-17", "d1");
  const pending = getPendingInvoicePaid(n)!;
  assert.equal(pending.head.type, "d1");
  assert.equal(pending.queued.length, 0);

  db.prepare(`DELETE FROM payment_methods WHERE id = ?`).run(card.id);
  assert.equal(await say(app, n, "1"), `O cartão "Nubank" não existe mais, então deixei a fatura de lado.`);
  assert.equal(getPendingInvoicePaid(n), null);
});

test("ajuda de forma de pagamento explica o vencimento", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const text = await say(app, n, "como funciona o vencimento?", { type: "help", topic: "payment_method" });
  assert.match(text, /o cartão Nubank vence dia 17/);
  assert.match(text, /tira o vencimento do Nubank/);
});
