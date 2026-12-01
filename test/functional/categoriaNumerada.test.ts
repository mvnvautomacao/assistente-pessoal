// Pergunta de categoria numerada no WhatsApp (gasto comum, compra parcelada e foto de comprovante): resposta por numero ou nome, numero preso a
// lista mostrada, prazo de 1 minuto contado de quando a pergunta saiu e pedido novo atendido sem virar nome de categoria.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Interpretation } from "../../src/ai/interpret";
import { audioMsg, bootApp, msg, BotApp } from "../helpers/botApp";
import {
  backdatePendingCategorizationForTests,
  ensureUserSeeded,
  findCategoryByName,
  getNextPendingCategorization,
  getOrCreateCategory,
  getOrCreatePaymentMethod,
  setDefaultPaymentMethod,
} from "../../src/expenses/service";
import { allowNumber } from "../../src/access/allowlist";
import { db } from "../../src/db";

const NOW = new Date("2026-12-01T12:00:00-03:00").getTime();
const LIST = "1. Assinaturas\n2. Compras\n3. Educação\n4. Lazer\n5. Mercado\n6. Moradia\n7. Saúde\n8. Transporte\n9. Veículo\n10. Outros";
const HOW_TO = 'Responda com o *número* ou o *nome*. Pra criar uma categoria nova, é só escrever o nome dela.\n(Pra desistir, diga "cancelar".)';

let seq = 0;
function user(): string {
  const n = `55110007${String(100 + seq++)}`;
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

const unknownExpense = (description: string, amount = 45): Interpretation => ({ type: "expense", amount, description, date: "2026-12-01" });

const expensesOf = (n: string) =>
  db.prepare(`SELECT e.amount, e.description, c.name AS category FROM expenses e LEFT JOIN categories c ON c.id = e.category_id WHERE e.from_number = ? ORDER BY e.id`).all(n) as {
    amount: number;
    description: string;
    category: string | null;
  }[];
const categoryNames = (n: string) => (db.prepare(`SELECT name FROM categories WHERE from_number = ?`).all(n) as { name: string }[]).map((r) => r.name);

test("gasto sem categoria: pergunta numerada em ordem alfabetica com 'Outros' por ultimo; responder o numero categoriza", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const question = await say(app, n, "gastei 45 num presente pra Ana", unknownExpense("presente da Ana"));
  assert.equal(question, `🏷️ Qual é a categoria desse gasto de R$ 45,00 (presente da Ana)?\n\n${LIST}\n\n${HOW_TO}`);
  const calls = app.calls.length;
  const done = await say(app, n, "2");
  assert.match(done, /^✅ Categorizado como "Compras"\. R\$ 45,00 — presente da Ana\nCategoria: Compras\n/);
  assert.deepEqual({ ...expensesOf(n)[0] }, { amount: 45, description: "presente da Ana", category: "Compras" });
  assert.equal(app.calls.length, calls, "numero nao chama a IA");
  assert.ok(!categoryNames(n).includes("2"), "o numero nunca vira categoria");
});

test("tambem vale o nome (sem acento ou caixa), 'opcao 7' e um nome novo", async (t) => {
  const app = bootApp(t, NOW);
  for (const [answer, expected] of [["compras", "Compras"], ["saude", "Saúde"], ["opção 7", "Saúde"], ["10", "Outros"], ["Presentes", "Presentes"]] as const) {
    const n = user();
    await say(app, n, "gastei 45 numa coisa", unknownExpense(`coisa ${answer}`));
    await say(app, n, answer);
    assert.equal(expensesOf(n)[0]?.category, expected, answer);
  }
});

test("audio 'Dois.' escolhe a opcao 2", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  await say(app, n, "gastei 45 num presente", unknownExpense("presente audio"));
  app.queueTranscription("Dois.");
  app.resetLimit();
  await app.handle(audioMsg(n));
  assert.equal(expensesOf(n)[0]?.category, "Compras");
});

test("numero fora da lista, 'ok' e '1 e 2' repetem a lista sem criar categoria; a pergunta continua aberta", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  await say(app, n, "gastei 45 num troco", unknownExpense("troco"));
  const before = categoryNames(n).length;
  assert.equal(await say(app, n, "15"), `Não tem a opção 15 🤔\n\n${LIST}\n\nResponda com um número de 1 a 10 ou com o nome da categoria.`);
  for (const answer of ["ok", "1 e 2"]) assert.match(await say(app, n, answer), /^Não entendi 🤔\n\n1\. Assinaturas/, answer);
  assert.equal(categoryNames(n).length, before);
  assert.equal(expensesOf(n).length, 0);
  await say(app, n, "4");
  assert.equal(expensesOf(n)[0]?.category, "Lazer");
});

test("o numero vale para a lista MOSTRADA mesmo que uma categoria seja criada antes da resposta", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  await say(app, n, "gastei 45 num item", unknownExpense("item fixo"));
  getOrCreateCategory(n, "Aaa primeira"); // entraria na posicao 1 e empurraria as outras
  await say(app, n, "2");
  assert.equal(expensesOf(n)[0]?.category, "Compras");
});

test("pedido novo com a pergunta aberta e atendido, nao vira categoria, e a lista volta com o prazo renovado", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  await say(app, n, "gastei 45 num presente", unknownExpense("presente pendente"));
  const before = app.sent.length;
  await say(app, n, "gastei 30 no uber", { type: "expense", amount: 30, description: "uber", category: "Transporte", date: "2026-12-01" });
  const texts = app.sent.slice(before).map((m) => m.text);
  assert.match(texts[0], /Gasto registrado: R\$ 30,00 — uber/);
  assert.match(texts[1], /^🏷️ Qual é a categoria desse gasto de R\$ 45,00 \(presente pendente\)\?/);
  assert.deepEqual(expensesOf(n).map((e) => [e.description, e.category]), [["uber", "Transporte"]]);

  await say(app, n, "o que tenho hoje", { type: "report", date: "2026-12-01" });
  assert.ok(!categoryNames(n).some((c) => /uber|tenho/i.test(c)), "nenhuma categoria criada com a frase");
  assert.ok(getNextPendingCategorization(n), "a pergunta continua aberta");
  await say(app, n, "4");
  assert.equal(expensesOf(n).find((e) => e.description === "presente pendente")?.category, "Lazer");
});

test("frase curta com valor ('uber 30') e outro tipo de pedido ('desfaz isso') nunca viram nome de categoria", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  await say(app, n, "gastei 45 num presente", unknownExpense("presente protegido"));
  assert.match(await say(app, n, "uber 30", { type: "expense", amount: 30, description: "uber", date: "2026-12-01" }), /^Não entendi 🤔/);
  assert.match(await say(app, n, "apaga o último gasto", { type: "delete_expense" }), /^Não entendi 🤔/);
  assert.ok(!categoryNames(n).some((c) => /uber|apaga/i.test(c)));
  assert.ok(getNextPendingCategorization(n));
});

test("prazo de 1 minuto: aos 50s o numero ainda vale; depois de 61s o gasto e salvo na sugestao ou em 'Outros' e o numero atrasado e ignorado", async (t) => {
  const app = bootApp(t, NOW);
  const dentro = user();
  await say(app, dentro, "gastei 45", unknownExpense("dentro do prazo"));
  backdatePendingCategorizationForTests(getNextPendingCategorization(dentro)!.id, 50 * 1000);
  await say(app, dentro, "2");
  assert.equal(expensesOf(dentro)[0]?.category, "Compras");

  const fora = user();
  await say(app, fora, "gastei 45", unknownExpense("fora do prazo"));
  backdatePendingCategorizationForTests(getNextPendingCategorization(fora)!.id, 61 * 1000);
  const calls = app.calls.length;
  const before = app.sent.length;
  await say(app, fora, "2");
  assert.equal(app.sent.length - before, 1, "so o aviso do prazo");
  assert.match(app.last(), /^⏱️ Não recebi a categoria a tempo, então registrei como "Outros"/);
  assert.equal(expensesOf(fora)[0]?.category, "Outros");
  assert.equal(app.calls.length, calls, "o numero atrasado nao vai pra IA");
});

test("dois gastos sem categoria: um de cada vez; o segundo so comeca a contar o prazo quando e perguntado e nunca e salvo sem ter sido perguntado", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  await say(app, n, "gastei em duas coisas", unknownExpense("primeiro", 10), unknownExpense("segundo", 20));
  const first = getNextPendingCategorization(n)!;
  assert.equal(first.description, "primeiro");
  // os dois ficaram velhos na fila, mas so o primeiro foi perguntado
  backdatePendingCategorizationForTests(first.id, 61 * 1000);
  db.prepare(`UPDATE pending_categorizations SET created_at = ? WHERE from_number = ? AND asked_at IS NULL`).run(new Date(NOW - 10 * 60 * 1000).toISOString(), n);
  const before = app.sent.length;
  await say(app, n, "3");
  const texts = app.sent.slice(before).map((m) => m.text);
  assert.match(texts[0], /^⏱️ .*primeiro/s);
  assert.match(texts[1], /^🏷️ Qual é a categoria desse gasto de R\$ 20,00 \(segundo\)\?/);
  assert.equal(texts.length, 2);
  assert.deepEqual(expensesOf(n).map((e) => e.description), ["primeiro"], "o segundo so foi perguntado agora");
  await say(app, n, "3");
  assert.equal(expensesOf(n)[1]?.category, "Educação");
});

test("compra parcelada sem categoria: mesma lista numerada; o numero registra a compra", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const question = await say(app, n, "comprei um tenis de 300 em 3x", { type: "installment_expense", description: "tênis", total_amount: 300, installments: 3, payment_method: "Pix" });
  assert.equal(question, `🏷️ Qual é a categoria dessa compra parcelada de R$ 300,00 em 3x (tênis)?\n\n${LIST}\n\n${HOW_TO}`);
  assert.match(await say(app, n, "15"), /^Não tem a opção 15 🤔/);
  await say(app, n, "2");
  const rows = expensesOf(n);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.category === "Compras"));
});

test("foto de comprovante sem categoria: mesma lista numerada; o numero segue para a confirmacao", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  const ai = require("../../src/ai/interpret");
  t.mock.method(ai, "interpretReceiptImage", async () => ({ isReceipt: true, totalAmount: 80, description: "Loja Zzz", date: "2026-12-01" }));
  app.resetLimit();
  await app.handle({ key: { remoteJid: `${n}@s.whatsapp.net`, id: "img-1", fromMe: false }, messageType: "imageMessage" as const, message: { base64: "QUFB", imageMessage: { mimetype: "image/jpeg" } } });
  assert.equal(app.last(), `📷 Não identifiquei a categoria dessa compra de R$ 80,00 (Loja Zzz). Qual é?\n\n${LIST}\n\n${HOW_TO}`);
  assert.match(await say(app, n, "ok"), /^Não entendi 🤔\n\n1\. Assinaturas/);
  const summary = await say(app, n, "5");
  assert.match(summary, /Loja Zzz \(Mercado, no Pix\)/);
  await say(app, n, "sim");
  assert.equal(expensesOf(n)[0]?.category, "Mercado");
  assert.equal(findCategoryByName(n, "5"), null);
});

test("aprendizado: a categoria escolhida pelo numero e usada sozinha no proximo gasto igual", async (t) => {
  const app = bootApp(t, NOW);
  const n = user();
  await say(app, n, "gastei 45 no xaveco", unknownExpense("xaveco"));
  await say(app, n, "4");
  const reply = await say(app, n, "gastei 10 no xaveco", unknownExpense("xaveco", 10));
  assert.match(reply, /Gasto registrado: R\$ 10,00 — xaveco\nCategoria: Lazer/);
});
