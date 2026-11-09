// Correcoes da revisao dos Cards 25 a 29: "fatura" solta nao apaga perguntas abertas; cartao ambiguo pergunta qual; "paguei a fatura" (inclusive
// cartao sem vencimento) libera o limite; trocar/tirar vencimento ou fechamento fecha a pergunta "ja pagou?"; validade por pergunta na fila.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Interpretation } from "../../src/ai/interpret";
import { bootApp, msg, BotApp } from "../helpers/botApp";
import {
  addPendingCategorization,
  ensureUserSeeded,
  getNextPendingCategorization,
  getOrCreatePaymentMethod,
  insertExpense,
  setDefaultPaymentMethod,
} from "../../src/expenses/service";
import { setPaymentMethodLimit } from "../../src/expenses/balance";
import { getCardClosingDay, isCardInvoicePaid, listInvoiceCards, markLastClosedInvoicePaid, setCardClosingDay, setCardDueDay } from "../../src/expenses/cardInvoice";
import { getCardLimitUsage } from "../../src/expenses/cardLimit";
import { enqueueInvoicePaid, getPendingInvoicePaid, INVOICE_PAID_TTL_MS } from "../../src/expenses/pendingInvoicePaid";
import { allowNumber } from "../../src/access/allowlist";

const NOW = new Date("2026-11-15T12:00:00-03:00").getTime();

let seq = 0;
function user(): string {
  const n = `55110030${String(7000 + seq++)}`;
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

const spend = (n: string, pmId: number, amount: number, date: string) =>
  insertExpense({ fromNumber: n, amount, description: "compra", categoryId: null, paymentMethodId: pmId, date });

test("1) 'fatura' solta responde a consulta e NAO apaga a pergunta de categoria aberta", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const pm = getOrCreatePaymentMethod(n, "Nubank");
  setCardClosingDay(n, pm.id, 10);
  addPendingCategorization({ from_number: n, amount: 50, description: "loja nova", date: "2026-11-15", suggested_category: null, suggested_payment_method: null });
  assert.match(await say(app, n, "fatura"), /Fatura do \*Nubank\*|está zerada até agora/);
  assert.ok(getNextPendingCategorization(n), "a pergunta da categoria continua aberta");
});

test("2) 'o cartao fecha dia 10' com dois cartoes que casam pergunta qual (nao diz 'nao achei')", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const credito = getOrCreatePaymentMethod(n, "Cartão de crédito");
  getOrCreatePaymentMethod(n, "Cartão de débito");
  const reply = await say(app, n, "o cartão fecha dia 10", { type: "set_card_closing", payment_method: "cartão", day_of_month: 10 });
  assert.match(reply, /^Achei mais de um cartão com "cartão": .*Cartão de crédito.*Cartão de débito.*Qual deles\?/);
  assert.equal(getCardClosingDay(n, credito.id), null, "nada salvo");
});

test("3) 'paguei a fatura do nubank' em cartao SEM vencimento: marca a ultima fechada e libera o limite na hora; sem gasto novo", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const pm = getOrCreatePaymentMethod(n, "Nubank");
  setPaymentMethodLimit(n, pm.id, 1000);
  setCardClosingDay(n, pm.id, 10);
  spend(n, pm.id, 600, "2026-11-01"); // fatura que fechou 10/11, sem vencimento: ocuparia o limite ate 20/11
  assert.equal(getCardLimitUsage(n, pm.id, "2026-11-15")!.available, 400);
  const reply = await say(app, n, "paguei a fatura do nubank", { type: "card_invoice_paid", payment_method: "Nubank" });
  assert.equal(reply, "✅ Fatura do *Nubank* que fechou em 10/11 (R$ 600,00) marcada como paga. Não lancei nenhum gasto: as compras dela já estão registradas.");
  assert.equal(isCardInvoicePaid(n, pm.id, "2026-11-10"), true);
  assert.equal(getCardLimitUsage(n, pm.id, "2026-11-15")!.available, 1000);
  assert.match(await say(app, n, "ultima fatura do nubank", { type: "card_invoice", payment_method: "Nubank", which: "last" }), /\n✅ paga\n💳 Limite disponível/);
  assert.equal(await say(app, n, "paguei a fatura do nubank", { type: "card_invoice_paid", payment_method: "Nubank" }), "A fatura do *Nubank* que fechou em 10/11 já estava marcada como paga.");
});

test("3b) com vencimento marca pelo vencimento e fecha a pergunta aberta; sem nomear com um cartao so; com dois pergunta qual", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const pm = getOrCreatePaymentMethod(n, "Nubank");
  setCardClosingDay(n, pm.id, 10);
  setCardDueDay(n, pm.id, 17);
  spend(n, pm.id, 100, "2026-11-01");
  assert.match(await say(app, n, "paguei a fatura", { type: "card_invoice_paid" }), /^✅ Fatura do \*Nubank\* que fechou em 10\/11/);
  assert.equal(isCardInvoicePaid(n, pm.id, "2026-11-17"), true, "com vencimento: pela data do vencimento");

  // marcar pela frase tambem fecha a pergunta "ja pagou?" aberta desse cartao (com ela aberta, a mensagem vai pra pergunta; aqui chama direto)
  const m = user();
  const other = getOrCreatePaymentMethod(m, "Nubank");
  setCardClosingDay(m, other.id, 10);
  setCardDueDay(m, other.id, 17);
  spend(m, other.id, 100, "2026-11-01");
  enqueueInvoicePaid(m, { paymentMethodId: other.id, cardName: "Nubank", dueDate: "2026-11-17", type: "d2" });
  assert.equal(markLastClosedInvoicePaid(m, listInvoiceCards(m)[0], "2026-11-15").status, "paid");
  assert.equal(getPendingInvoicePaid(m), null);
  const roxo = getOrCreatePaymentMethod(n, "Roxo");
  setCardClosingDay(n, roxo.id, 5);
  assert.equal(await say(app, n, "paguei a fatura", { type: "card_invoice_paid" }), 'De qual cartão? Nubank, Roxo. Ex: "paguei a fatura do Nubank".');
});

test("4) tirar ou trocar o vencimento (ou o fechamento) tira a pergunta 'ja pagou?' daquele cartao; o '1' seguinte nao marca nada", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const nubank = getOrCreatePaymentMethod(n, "Nubank");
  const roxo = getOrCreatePaymentMethod(n, "Roxo");
  setCardDueDay(n, nubank.id, 17);
  setCardDueDay(n, roxo.id, 17);
  enqueueInvoicePaid(n, { paymentMethodId: nubank.id, cardName: "Nubank", dueDate: "2026-11-17", type: "d2" });
  enqueueInvoicePaid(n, { paymentMethodId: roxo.id, cardName: "Roxo", dueDate: "2026-11-17", type: "d2" });
  setCardDueDay(n, nubank.id, null); // o mesmo que "tira o vencimento do nubank" e o painel fazem
  assert.deepEqual(getPendingInvoicePaid(n)?.head.cardName, "Roxo", "a do Nubank saiu; a do Roxo vira a da vez");
  setCardDueDay(n, roxo.id, 20); // trocou o dia (vale tambem pelo painel)
  assert.equal(getPendingInvoicePaid(n), null);
  app.resetLimit();
  await app.handle(msg(n, "1")); // sem pergunta aberta: nada a marcar
  assert.equal(isCardInvoicePaid(n, nubank.id, "2026-11-17"), false);
  assert.equal(isCardInvoicePaid(n, roxo.id, "2026-11-17"), false);

  enqueueInvoicePaid(n, { paymentMethodId: roxo.id, cardName: "Roxo", dueDate: "2026-11-20", type: "d2" });
  setCardDueDay(n, roxo.id, 20); // mesmo dia: nada muda
  assert.equal(getPendingInvoicePaid(n)?.head.cardName, "Roxo");
  setCardClosingDay(n, roxo.id, 10); // o fechamento muda o vencimento
  assert.equal(getPendingInvoicePaid(n), null);
});

test("5) cada pergunta da fila vence no seu prazo: aviso novo nao renova a antiga", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const nubank = getOrCreatePaymentMethod(n, "Nubank");
  const roxo = getOrCreatePaymentMethod(n, "Roxo");
  const itau = getOrCreatePaymentMethod(n, "Itau");
  enqueueInvoicePaid(n, { paymentMethodId: nubank.id, cardName: "Nubank", dueDate: "2026-11-17", type: "d2" });
  enqueueInvoicePaid(n, { paymentMethodId: roxo.id, cardName: "Roxo", dueDate: "2026-11-17", type: "d2" });
  app.advance(INVOICE_PAID_TTL_MS - 60_000);
  enqueueInvoicePaid(n, { paymentMethodId: itau.id, cardName: "Itau", dueDate: "2026-11-19", type: "d2" }); // quase 20 h depois
  assert.deepEqual([getPendingInvoicePaid(n)!.head, ...getPendingInvoicePaid(n)!.queued].map((i) => i.cardName), ["Nubank", "Roxo", "Itau"]);
  app.advance(2 * 60_000); // as duas primeiras passaram de 20 h
  const pending = getPendingInvoicePaid(n)!;
  assert.equal(pending.head.cardName, "Itau");
  assert.equal(pending.queued.length, 0);
  app.advance(INVOICE_PAID_TTL_MS);
  assert.equal(getPendingInvoicePaid(n), null);
});
