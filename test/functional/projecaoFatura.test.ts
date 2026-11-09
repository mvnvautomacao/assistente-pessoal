// Card 29: "quanto vou pagar nas proximas faturas?" pelo WhatsApp. IA e envio simulados; relogio fixo em 09/11/2026 (helpers/botApp).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Interpretation } from "../../src/ai/interpret";
import { bootApp, msg, BotApp } from "../helpers/botApp";
import { ensureUserSeeded, getOrCreatePaymentMethod, insertExpense, listPaymentMethods, setDefaultPaymentMethod } from "../../src/expenses/service";
import { setCardClosingDay, setCardDueDay } from "../../src/expenses/cardInvoice";
import { createRecurringExpense } from "../../src/expenses/recurring";
import { allowNumber } from "../../src/access/allowlist";
import { db } from "../../src/db";

const NOW = new Date("2026-11-09T12:00:00-03:00").getTime();

let seq = 0;
function user(): string {
  const n = `55110029${String(7000 + seq++)}`;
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

function nubank(n: string, name = "Nubank", closing = 10, due: number | null = 17) {
  const pm = getOrCreatePaymentMethod(n, name);
  setCardClosingDay(n, pm.id, closing);
  if (due !== null) setCardDueDay(n, pm.id, due);
  return pm;
}

const spend = (n: string, pmId: number, amount: number, date: string, description = "compra") =>
  insertExpense({ fromNumber: n, amount, description, categoryId: null, paymentMethodId: pmId, date });

function setupExample(n: string) {
  const pm = nubank(n);
  // compra em 5x: parcela 1 no ciclo aberto (fecha 10/11), as outras nas proximas faturas
  ["2026-11-05", "2026-11-20", "2026-12-20", "2027-01-20", "2027-02-20"].forEach((date, i) => spend(n, pm.id, 100, date, `TV (parcela ${i + 1}/5)`));
  createRecurringExpense({ fromNumber: n, description: "Netflix", amount: 50, categoryId: null, paymentMethodId: pm.id, dayOfMonth: 15 });
  return pm;
}

test("'proximas faturas do nubank': 3 faturas depois da aberta, parcelas por ciclo e fixos previstos; registra a consulta", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  setupExample(n);
  const reply = await say(app, n, "quanto vou pagar nas próximas faturas do nubank?", { type: "card_forecast", payment_method: "nubank" });
  assert.equal(
    reply,
    [
      "💳 Próximas faturas do *Nubank* (o que já está comprometido)",
      "📆 Vence 17/12 · ciclo 11/11 a 10/12",
      "💰 R$ 150,00 — parcelas R$ 100,00 + fixos previstos R$ 50,00",
      "📆 Vence 17/01 · ciclo 11/12 a 10/01",
      "💰 R$ 150,00 — parcelas R$ 100,00 + fixos previstos R$ 50,00",
      "📆 Vence 17/02 · ciclo 11/01 a 10/02",
      "💰 R$ 150,00 — parcelas R$ 100,00 + fixos previstos R$ 50,00",
      "ℹ️ Compras novas ainda vão entrar nessas faturas.",
    ].join("\n")
  );
  assert.doesNotMatch(reply, /10\/11/, "a fatura aberta nao entra");
  const logged = db.prepare(`SELECT summary FROM activity_log WHERE from_number = ? AND type = 'card_forecast'`).all(n) as { summary: string }[];
  assert.deepEqual(logged.map((r) => r.summary), ['projecao das faturas do "Nubank"']);
});

test("'fatura de dezembro do nubank' (month): so a fatura que vence em dezembro, com o detalhamento", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  setupExample(n);
  assert.equal(
    await say(app, n, "fatura de dezembro do nubank", { type: "card_forecast", payment_method: "Nubank", month: "2026-12" }),
    "💳 Fatura do *Nubank* que vence 17/12\n📅 11/11 a 10/12\n💰 R$ 150,00 comprometidos até agora\n• Parcelas: R$ 100,00 (1 lançamento)\n• Gastos fixos previstos: R$ 50,00 (Netflix)\nℹ️ Compras novas ainda vão entrar."
  );
});

test("pedido de 10 faturas responde 6 e avisa; nada comprometido; sem fechamento; inexistente", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const pm = nubank(n);
  spend(n, pm.id, 10, "2026-12-01");
  for (let m = 0; m < 8; m++) spend(n, pm.id, 10, `2027-${String(m + 1).padStart(2, "0")}-01`);
  const ten = await say(app, n, "proximas 10 faturas do nubank", { type: "card_forecast", payment_method: "Nubank", count: 10 });
  assert.equal((ten.match(/📆/g) ?? []).length, 6);
  assert.ok(ten.endsWith("\n\nMostrei as próximas 6 faturas, que é o máximo."));

  const m2 = user();
  nubank(m2);
  assert.equal(
    await say(app, m2, "proximas faturas do nubank", { type: "card_forecast", payment_method: "Nubank" }),
    "Por enquanto não tenho nada lançado nas próximas faturas do *Nubank*. Novas compras e parcelas aparecem aqui."
  );
  getOrCreatePaymentMethod(m2, "Inter");
  assert.equal(
    await say(app, m2, "proximas faturas do inter", { type: "card_forecast", payment_method: "Inter" }),
    'O cartão *Inter* não tem dia de fechamento cadastrado. Cadastre assim: "o cartão Inter fecha dia 10".'
  );
  const before = listPaymentMethods(m2).map((x) => x.name);
  assert.equal(await say(app, m2, "proximas faturas do itau", { type: "card_forecast", payment_method: "Itaú" }), `Não achei o cartão "Itaú". Seus cartões: ${before.join(", ")}.`);
  assert.deepEqual(listPaymentMethods(m2).map((x) => x.name), before);
});

test("sem nomear: um bloco por cartao com fechamento; sem nenhum, explica; isolamento entre numeros", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  setupExample(n);
  const roxo = nubank(n, "Roxo", 25, null);
  spend(n, roxo.id, 40, "2026-12-01");
  const blocks = (await say(app, n, "proximas faturas", { type: "card_forecast" })).split("\n\n");
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /^💳 Próximas faturas do \*Nubank\*/);
  assert.match(blocks[1], /^💳 Próximas faturas do \*Roxo\* \(o que já está comprometido\)\n📆 Fecha 25\/12 · ciclo 26\/11 a 25\/12\n💰 R\$ 40,00 — lançamentos R\$ 40,00/);

  const other = user();
  assert.match(await say(app, other, "proximas faturas", { type: "card_forecast" }), /^Nenhum cartão seu tem dia de fechamento cadastrado/);
  nubank(other);
  assert.match(await say(app, other, "proximas faturas do nubank", { type: "card_forecast", payment_method: "Nubank" }), /^Por enquanto não tenho nada lançado/);
});

test("'quanto esta minha fatura' continua no Card 27 e 'proximas parcelas' na agenda financeira (Card 22)", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  setupExample(n);
  assert.match(await say(app, n, "quanto esta minha fatura do nubank", { type: "card_invoice", payment_method: "Nubank" }), /^💳 Fatura do \*Nubank\* \(parcial\)/);
  assert.doesNotMatch(await say(app, n, "proximas parcelas", { type: "report", scope: "finance" }), /Próximas faturas/);
});

test("ajuda cita a projecao das proximas faturas", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  assert.match(await say(app, n, "como vejo as proximas faturas", { type: "help", topic: "payment_method" }), /próximas faturas do Nubank\?/);
  assert.match(await say(app, n, "o que voce faz", { type: "help" }), /"próximas faturas"/);
});
