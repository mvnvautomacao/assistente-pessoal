// Card 27: "quanto esta minha fatura do Nubank?" pelo WhatsApp. IA e envio simulados; relogio fixo em 05/11/2026 (helpers/botApp).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Interpretation } from "../../src/ai/interpret";
import { bootApp, msg, BotApp } from "../helpers/botApp";
import { ensureUserSeeded, getOrCreatePaymentMethod, insertExpense, listPaymentMethods, setDefaultPaymentMethod } from "../../src/expenses/service";
import { allowNumber } from "../../src/access/allowlist";
import { setCardClosingDay, setCardDueDay } from "../../src/expenses/cardInvoice";
import { db } from "../../src/db";

const NOW = new Date("2026-11-05T12:00:00-03:00").getTime();

let seq = 0;
function user(): string {
  const n = `55110027${String(7000 + seq++)}`;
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

function nubank(n: string, closing = 10, due: number | null = 17) {
  const pm = getOrCreatePaymentMethod(n, "Nubank");
  setCardClosingDay(n, pm.id, closing);
  if (due !== null) setCardDueDay(n, pm.id, due);
  return pm;
}

const spend = (n: string, pmId: number, amount: number, date: string) =>
  insertExpense({ fromNumber: n, amount, description: "compra", categoryId: null, paymentMethodId: pmId, date });

test("'quanto esta minha fatura do nubank?': parcial do ciclo aberto, com fechamento e vencimento; registra a consulta", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const card = nubank(n);
  spend(n, card.id, 842.3, "2026-10-20");
  const reply = await say(app, n, "quanto está minha fatura do nubank?", { type: "card_invoice", payment_method: "nubank" });
  assert.equal(reply, "💳 Fatura do *Nubank* (parcial)\n📅 11/10 a 10/11 · fecha em 5 dias (dia 10/11)\n💰 R$ 842,30 até agora (1 compra)\n🏷️ Sem categoria R$ 842,30\n📆 Vence dia 17/11");
  const logged = db.prepare(`SELECT summary FROM activity_log WHERE from_number = ? AND type = 'card_invoice'`).all(n) as { summary: string }[];
  assert.deepEqual(logged.map((r) => r.summary), ['consultou a fatura aberta do "Nubank"']);
});

test("'ultima fatura do nubank' (which=last): fatura fechada mais recente, com status", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const card = nubank(n);
  spend(n, card.id, 100, "2026-10-01");
  const reply = await say(app, n, "qual foi minha última fatura do nubank?", { type: "card_invoice", payment_method: "Nubank", which: "last" });
  assert.equal(reply, "💳 Fatura do *Nubank* (fechada em 10/10)\n📅 11/09 a 10/10\n💰 R$ 100,00 (1 compra)\n🏷️ Sem categoria R$ 100,00\n📆 Venceu em 17/10 e está em aberto");
});

test("cartao sem fechamento orienta o cadastro; cartao inexistente lista e nao cria; sem nenhum cartao com fechamento explica", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  getOrCreatePaymentMethod(n, "Inter");
  assert.equal(
    await say(app, n, "fatura do inter", { type: "card_invoice", payment_method: "Inter" }),
    'O cartão *Inter* não tem dia de fechamento cadastrado. Cadastre assim: "o cartão Inter fecha dia 10".'
  );
  const before = listPaymentMethods(n).map((m) => m.name);
  assert.equal(await say(app, n, "fatura do itau", { type: "card_invoice", payment_method: "Itaú" }), `Não achei o cartão "Itaú". Seus cartões: ${before.join(", ")}.`);
  assert.deepEqual(listPaymentMethods(n).map((m) => m.name), before);
  assert.match(await say(app, n, "quanto ta minha fatura", { type: "card_invoice" }), /^Nenhum cartão seu tem dia de fechamento cadastrado/);
});

test("palavra solta 'fatura' responde sem chamar a IA, um bloco por cartao com fechamento", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const card = nubank(n);
  spend(n, card.id, 50, "2026-11-01");
  const roxo = getOrCreatePaymentMethod(n, "Roxo");
  setCardClosingDay(n, roxo.id, 25);
  const calls = app.calls.length;
  const reply = await say(app, n, "fatura");
  assert.equal(app.calls.length, calls, "nao passou pela IA");
  const blocks = reply.split("\n\n");
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /^💳 Fatura do \*Nubank\* \(parcial\)/);
  assert.equal(blocks[1], "Sua fatura do *Roxo* (26/10 a 25/11) está zerada até agora.");
  assert.match(await say(app, n, "minha fatura"), /^💳 Fatura do \*Nubank\* \(parcial\)/);
});

test("isolamento: outro numero com o mesmo nome de cartao nao aparece", async (t) => {
  const app = bootApp(t, NOW);
  const a = user();
  const b = user();
  spend(a, nubank(a).id, 999, "2026-11-01");
  nubank(b);
  assert.equal(await say(app, b, "fatura do nubank", { type: "card_invoice", payment_method: "Nubank" }), "Sua fatura do *Nubank* (11/10 a 10/11) está zerada até agora.");
});

test("'quanto gastei no cartao nubank esse mes' continua no relatorio de gastos (mes civil)", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const card = nubank(n);
  spend(n, card.id, 40, "2026-11-02");
  const reply = await say(app, n, "quanto gastei no cartão nubank esse mês", { type: "expense_report", period: "month", payment_method: "Nubank" });
  assert.match(reply, /^💰 Nubank — /);
  assert.doesNotMatch(reply, /Fatura/);
});

test("ajuda e catalogo citam a consulta da fatura", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  assert.match(await say(app, n, "como vejo minha fatura?", { type: "help", topic: "payment_method" }), /quanto está minha fatura do Nubank/);
  assert.match(await say(app, n, "o que voce faz", { type: "help" }), /\*Fatura do cartão\*\n.*"Quanto está minha fatura\?"/);
});
