// Card 28: "qual meu limite do Nubank?", linha de limite no saldo e na consulta da fatura. IA e envio simulados; relogio fixo em 05/11/2026.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Interpretation } from "../../src/ai/interpret";
import { bootApp, msg, BotApp } from "../helpers/botApp";
import { ensureUserSeeded, getOrCreatePaymentMethod, insertExpense, listPaymentMethods, setDefaultPaymentMethod } from "../../src/expenses/service";
import { setPaymentMethodLimit } from "../../src/expenses/balance";
import { setCardClosingDay, setCardDueDay } from "../../src/expenses/cardInvoice";
import { insertIncome } from "../../src/incomes/service";
import { allowNumber } from "../../src/access/allowlist";

const NOW = new Date("2026-11-05T12:00:00-03:00").getTime();

let seq = 0;
function user(): string {
  const n = `55110028${String(7000 + seq++)}`;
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

function card(n: string, name: string, opts: { limit?: number; closing?: number; due?: number } = {}) {
  const pm = getOrCreatePaymentMethod(n, name);
  if (opts.limit !== undefined) setPaymentMethodLimit(n, pm.id, opts.limit);
  if (opts.closing !== undefined) setCardClosingDay(n, pm.id, opts.closing);
  if (opts.due !== undefined) setCardDueDay(n, pm.id, opts.due);
  return pm;
}

const spend = (n: string, pmId: number, amount: number, date: string, description = "compra") =>
  insertExpense({ fromNumber: n, amount, description, categoryId: null, paymentMethodId: pmId, date });

test("'qual meu limite do nubank?': disponivel e detalhamento (aberta, fechada em aberto, parcelas futuras)", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const pm = card(n, "Nubank", { limit: 8000, closing: 30, due: 10 });
  spend(n, pm.id, 1234.56, "2026-10-20"); // fatura de 30/10, vence 10/11, em aberto
  spend(n, pm.id, 842.3, "2026-11-02"); // fatura aberta (31/10 a 30/11)
  spend(n, pm.id, 300, "2026-12-05", "Sofa (parcela 2/3)");
  spend(n, pm.id, 300, "2027-01-05", "Sofa (parcela 3/3)");
  const reply = await say(app, n, "qual meu limite do nubank?", { type: "card_limit", payment_method: "nubank" });
  assert.equal(
    reply,
    [
      "💳 Limite do *Nubank* (agora)",
      "✅ Disponível: R$ 5.323,14 de R$ 8.000,00",
      "📊 Em uso: R$ 2.676,86",
      "• Fatura aberta (parcial): R$ 842,30",
      "• Fatura fechada em 30/10, vence 10/11 (em aberto): R$ 1.234,56",
      "• Parcelas e lançamentos futuros: R$ 600,00 (2 parcelas)",
    ].join("\n")
  );
});

test("'limite' sem nomear: um bloco por cartao com limite; sem nenhum, explica", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  assert.equal(await say(app, n, "qual meu limite", { type: "card_limit" }), "Nenhum cartão seu tem limite cadastrado ainda. Cadastre no painel, em formas de pagamento.");
  card(n, "Nubank", { limit: 1000, closing: 10 });
  card(n, "Roxo", { limit: 500, closing: 20 });
  card(n, "Sem limite", { closing: 5 });
  const blocks = (await say(app, n, "qual meu limite", { type: "card_limit" })).split("\n\n");
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /^💳 Limite do \*Nubank\* \(agora\)\n✅ Disponível: R\$ 1\.000,00 de R\$ 1\.000,00/);
  assert.match(blocks[1], /^💳 Limite do \*Roxo\* \(agora\)/);
});

test("cartao sem limite orienta; inexistente lista sem criar; sem fechamento usa o mes e orienta; acima do limite", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  card(n, "Inter");
  assert.equal(await say(app, n, "limite do inter", { type: "card_limit", payment_method: "Inter" }), "O cartão *Inter* não tem limite cadastrado. Cadastre no painel, em formas de pagamento.");
  const before = listPaymentMethods(n).map((m) => m.name);
  assert.equal(await say(app, n, "limite do itau", { type: "card_limit", payment_method: "Itaú" }), `Não achei o cartão "Itaú". Seus cartões: ${before.join(", ")}.`);
  assert.deepEqual(listPaymentMethods(n).map((m) => m.name), before);

  const c6 = card(n, "C6", { limit: 300 });
  spend(n, c6.id, 50, "2026-11-01");
  assert.match(await say(app, n, "limite do c6", { type: "card_limit", payment_method: "C6" }), /• Gastos deste mês: R\$ 50,00\nCadastre o fechamento \("o cartão C6 fecha dia 10"\) pra eu calcular pelo ciclo da fatura\.$/);

  const small = card(n, "Pequeno", { limit: 100, closing: 10 });
  spend(n, small.id, 220, "2026-11-01");
  assert.match(await say(app, n, "limite do pequeno", { type: "card_limit", payment_method: "Pequeno" }), /⚠️ Você está R\$ 120,00 acima do limite do \*Pequeno\* \(R\$ 100,00\)\./);
});

test("saldo: linha do cartao pela nova regra; o saldo (entradas - Pix) nao muda; periodo passado diz '(agora)'", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const pix = getOrCreatePaymentMethod(n, "Pix");
  const pm = card(n, "Nubank", { limit: 1000, closing: 30, due: 10 });
  insertIncome({ fromNumber: n, amount: 2000, description: "salario", date: "2026-11-01" });
  spend(n, pix.id, 100, "2026-11-02");
  spend(n, pm.id, 600, "2026-10-20"); // mes passado, fatura em aberto
  spend(n, pm.id, 50, "2026-11-03");
  const reply = await say(app, n, "qual meu saldo", { type: "balance", period: "month" });
  assert.match(reply, /✅ Saldo: R\$ 1\.900,00/);
  assert.match(reply, /💳 No cartão: R\$ 50,00 \(não abate do saldo\)\n   • Nubank: limite disponível R\$ 350,00 de R\$ 1\.000,00$/);
  const past = await say(app, n, "qual meu saldo de outubro", { type: "balance", month: "2026-10" });
  assert.match(past, /• Nubank: limite disponível \(agora\) R\$ 350,00 de R\$ 1\.000,00$/);

  spend(n, pm.id, 500, "2026-11-04");
  assert.match(await say(app, n, "qual meu saldo", { type: "balance", period: "month" }), /• Nubank: R\$ 150,00 acima do limite de R\$ 1\.000,00$/);
});

test("consulta da fatura (Card 27) ganha a linha de limite disponivel quando ha limite", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const pm = card(n, "Nubank", { limit: 1000, closing: 10 });
  spend(n, pm.id, 200, "2026-11-01");
  const reply = await say(app, n, "quanto esta minha fatura do nubank", { type: "card_invoice", payment_method: "Nubank" });
  assert.match(reply, /^💳 Fatura do \*Nubank\* \(parcial\)/);
  assert.match(reply, /\n💳 Limite disponível: R\$ 800,00 de R\$ 1\.000,00$/);
  card(n, "Roxo", { closing: 20 });
  const all = await say(app, n, "fatura");
  assert.match(all, /Limite disponível: R\$ 800,00/);
  assert.match(all, /\n\nSua fatura do \*Roxo\* \(21\/10 a 20\/11\) está zerada até agora\.$/, "sem limite: sem a linha");
});

test("isolamento: o limite de outro numero nao aparece", async (t) => {
  const app = bootApp(t, NOW);
  const a = user();
  const b = user();
  spend(a, card(a, "Nubank", { limit: 1000, closing: 10 }).id, 900, "2026-11-01");
  card(b, "Nubank", { limit: 1000, closing: 10 });
  assert.match(await say(app, b, "limite do nubank", { type: "card_limit", payment_method: "Nubank" }), /Disponível: R\$ 1\.000,00 de R\$ 1\.000,00/);
});

test("ajuda cita a consulta do limite", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  assert.match(await say(app, n, "como vejo meu limite", { type: "help", topic: "payment_method" }), /qual meu limite do Nubank\?/);
});
