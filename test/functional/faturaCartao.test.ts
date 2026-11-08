// Card 25: dia de fechamento do cartao pelo WhatsApp (set_card_closing / remove_card_closing) e ajuda. A IA e o envio sao simulados.
import { test, TestContext } from "node:test";
import assert from "node:assert/strict";
import * as whatsappClient from "../../src/whatsapp/client";
import * as aiInterpret from "../../src/ai/interpret";
import { handleIncomingMessage } from "../../src/router";
import { Interpretation } from "../../src/ai/interpret";
import { ensureUserSeeded, getOrCreatePaymentMethod, listPaymentMethods, setDefaultPaymentMethod } from "../../src/expenses/service";
import { getCardClosingDay } from "../../src/expenses/cardInvoice";
import { allowNumber } from "../../src/access/allowlist";
import { resetRateLimitForTests } from "../../src/access/rateLimit";
import { resetOwnerAlertForTests } from "../../src/access/ownerAlert";
import { getRecentActivity } from "../../src/activity/service";

function message(from: string, text: string) {
  return {
    key: { remoteJid: `${from}@s.whatsapp.net`, id: `fc-${Math.random().toString(36).slice(2)}`, fromMe: false },
    messageType: "conversation" as const,
    message: { conversation: text },
  };
}

function withMocks(t: TestContext) {
  resetRateLimitForTests();
  resetOwnerAlertForTests();
  const sent: { to: string; text: string }[] = [];
  t.mock.method(whatsappClient, "sendText", async (to: string, text: string) => {
    sent.push({ to, text });
  });
  const queue: Interpretation[][] = [];
  t.mock.method(aiInterpret, "interpretText", async () => queue.shift() ?? []);
  return { sent, say: async (from: string, text: string, actions: Interpretation[]) => {
    queue.push(actions);
    await handleIncomingMessage(message(from, text));
  } };
}

let seq = 0;
function user(): string {
  const n = `55110025${String(9000 + seq++)}`;
  ensureUserSeeded(n);
  allowNumber(n);
  setDefaultPaymentMethod(n, getOrCreatePaymentMethod(n, "Pix").id);
  return n;
}

test("'o cartao nubank fecha dia 10': salva o dia e confirma; registra no log de atividade", async (t) => {
  const { sent, say } = withMocks(t);
  const n = user();
  const nubank = getOrCreatePaymentMethod(n, "Nubank");
  await say(n, "o cartão nubank fecha dia 10", [{ type: "set_card_closing", payment_method: "nubank", day_of_month: 10 }]);
  assert.equal(getCardClosingDay(n, nubank.id), 10);
  assert.equal(sent.at(-1)?.text, "✅ Fechamento do cartão *Nubank* salvo: dia 10.\nTodo dia 10, à noite, te mando o resumo da fatura.");
  assert.ok(getRecentActivity(10).some((a) => a.from_number === n && a.type === "set_card_closing" && a.summary.includes("dia 10")));

  // trocar o dia vale (RN09); dia 31 avisa dos meses curtos
  await say(n, "fechamento do cartao roxo e dia 31", [{ type: "set_card_closing", payment_method: "cartão Nubank", day_of_month: 31 }]);
  assert.equal(getCardClosingDay(n, nubank.id), 31);
  assert.match(sent.at(-1)!.text, /dia 31\.\nTodo dia 31, à noite, te mando o resumo da fatura\.\nNos meses que não têm dia 31, a fatura fecha no último dia do mês\.$/);
});

test("dia invalido (0, 32, texto, vazio): nada e salvo e o bot explica", async (t) => {
  const { sent, say } = withMocks(t);
  const n = user();
  const card = getOrCreatePaymentMethod(n, "Nubank");
  const invalid: (number | undefined)[] = [0, 32, -5, 10.5, undefined];
  for (const day of invalid) {
    await say(n, `o nubank fecha dia ${day}`, [{ type: "set_card_closing", payment_method: "Nubank", day_of_month: day }]);
    assert.equal(sent.at(-1)?.text, "O dia de fechamento precisa ser um número de 1 a 31.", String(day));
  }
  // a IA as vezes devolve o texto cru no campo numerico
  await say(n, "o nubank fecha dia x", [{ type: "set_card_closing", payment_method: "Nubank", day_of_month: "x" as unknown as number }]);
  assert.equal(sent.at(-1)?.text, "O dia de fechamento precisa ser um número de 1 a 31.");
  assert.equal(getCardClosingDay(n, card.id), null);
});

test("cartao inexistente: nao cria forma de pagamento e lista os cartoes do cliente; sem nome pergunta qual", async (t) => {
  const { sent, say } = withMocks(t);
  const n = user();
  getOrCreatePaymentMethod(n, "Nubank");
  const before = listPaymentMethods(n).map((m) => m.name);
  await say(n, "o cartao itau fecha dia 5", [{ type: "set_card_closing", payment_method: "Itaú", day_of_month: 5 }]);
  assert.deepEqual(listPaymentMethods(n).map((m) => m.name), before, "nenhuma forma de pagamento criada");
  assert.equal(sent.at(-1)?.text, `Não achei o cartão "Itaú". Seus cartões: ${before.join(", ")}.`);
  assert.ok(before.includes("Nubank"));

  await say(n, "tira o fechamento do itau", [{ type: "remove_card_closing", payment_method: "Itaú" }]);
  assert.match(sent.at(-1)!.text, /^Não achei o cartão "Itaú"\. Seus cartões: /);

  await say(n, "o cartao fecha dia 5", [{ type: "set_card_closing", day_of_month: 5 }]);
  assert.equal(sent.at(-1)?.text, 'Qual cartão? Me diga, ex: "o cartão Nubank fecha dia 10".');
});

test("'tira o fechamento do nubank': limpa o dia; sem fechamento cadastrado avisa", async (t) => {
  const { sent, say } = withMocks(t);
  const n = user();
  const card = getOrCreatePaymentMethod(n, "Nubank");
  await say(n, "o nubank fecha dia 10", [{ type: "set_card_closing", payment_method: "Nubank", day_of_month: 10 }]);
  await say(n, "tira o fechamento do nubank", [{ type: "remove_card_closing", payment_method: "nubank" }]);
  assert.equal(getCardClosingDay(n, card.id), null);
  assert.equal(sent.at(-1)?.text, "✅ Pronto, não vou mais enviar o resumo da fatura do *Nubank*.");
  assert.ok(getRecentActivity(10).some((a) => a.from_number === n && a.type === "remove_card_closing"));

  await say(n, "tira o fechamento do nubank", [{ type: "remove_card_closing", payment_method: "nubank" }]);
  assert.match(sent.at(-1)!.text, /não tem dia de fechamento cadastrado/);
});

test("isolamento: o mesmo nome de cartao em dois numeros -- cada um mexe so no seu", async (t) => {
  const { say } = withMocks(t);
  const a = user();
  const b = user();
  const cardA = getOrCreatePaymentMethod(a, "Nubank");
  const cardB = getOrCreatePaymentMethod(b, "Nubank");
  await say(a, "o nubank fecha dia 10", [{ type: "set_card_closing", payment_method: "Nubank", day_of_month: 10 }]);
  assert.equal(getCardClosingDay(a, cardA.id), 10);
  assert.equal(getCardClosingDay(b, cardB.id), null);
  await say(b, "tira o fechamento do nubank", [{ type: "remove_card_closing", payment_method: "Nubank" }]);
  assert.equal(getCardClosingDay(a, cardA.id), 10);
});

test("ajuda de forma de pagamento explica o fechamento do cartao", async (t) => {
  const { sent, say } = withMocks(t);
  const n = user();
  await say(n, "como funciona a fatura do cartao?", [{ type: "help", topic: "payment_method" }]);
  const text = sent.at(-1)!.text;
  assert.match(text, /o cartão Nubank fecha dia 10/);
  assert.match(text, /tira o fechamento do Nubank/);
  assert.match(text, /21h/);
});
