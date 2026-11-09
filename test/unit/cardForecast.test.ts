// Card 29: projecao das proximas faturas -- ciclos futuros (puros), fixos previstos, comprometido por ciclo, textos e regressao do Card 28.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildAllCardsForecastText,
  buildCardForecastBlock,
  buildCardForecastText,
  buildSingleForecastText,
  getCommittedByCycle,
  getFutureInvoiceCycles,
  predictFixedInCycle,
  FORECAST_MAX_NOTE,
} from "../../src/expenses/cardForecast";
import { listInvoiceCards, setCardClosingDay, setCardDueDay, sumCardEntries } from "../../src/expenses/cardInvoice";
import { getCardLimitUsage } from "../../src/expenses/cardLimit";
import { setPaymentMethodLimit } from "../../src/expenses/balance";
import { createRecurringExpense, deactivateRecurringExpense } from "../../src/expenses/recurring";
import { ensureUserSeeded, getOrCreatePaymentMethod, insertExpense } from "../../src/expenses/service";
import { db } from "../../src/db";

let seq = 0;
function user(): string {
  const n = `55110029${String(seq++).padStart(4, "0")}`;
  ensureUserSeeded(n);
  return n;
}

function card(n: string, name: string, closing: number, due?: number) {
  const pm = getOrCreatePaymentMethod(n, name);
  setCardClosingDay(n, pm.id, closing);
  if (due !== undefined) setCardDueDay(n, pm.id, due);
  return listInvoiceCards(n).find((c) => c.id === pm.id)!;
}

const spend = (n: string, pmId: number, amount: number, date: string, description = "compra") =>
  insertExpense({ fromNumber: n, amount, description, categoryId: null, paymentMethodId: pmId, date });
const fixed = (n: string, pmId: number | null, description: string, amount: number, day: number) =>
  createRecurringExpense({ fromNumber: n, description, amount, categoryId: null, paymentMethodId: pmId, dayOfMonth: day });

test("getFutureInvoiceCycles: depois da aberta; antes, no dia e depois do fechamento; meses curtos, bissexto e virada de ano", () => {
  assert.deepEqual(getFutureInvoiceCycles(10, "2026-11-09", 3), [
    { start: "2026-11-11", end: "2026-12-10" },
    { start: "2026-12-11", end: "2027-01-10" },
    { start: "2027-01-11", end: "2027-02-10" },
  ]);
  assert.deepEqual(getFutureInvoiceCycles(10, "2026-11-10", 1), [{ start: "2026-11-11", end: "2026-12-10" }], "no dia do fechamento a aberta ainda e a que fecha hoje");
  assert.deepEqual(getFutureInvoiceCycles(10, "2026-11-11", 1), [{ start: "2026-12-11", end: "2027-01-10" }]);
  assert.deepEqual(getFutureInvoiceCycles(1, "2026-11-09", 2), [
    { start: "2026-12-02", end: "2027-01-01" },
    { start: "2027-01-02", end: "2027-02-01" },
  ]);
  assert.deepEqual(getFutureInvoiceCycles(31, "2027-01-15", 3), [
    { start: "2027-02-01", end: "2027-02-28" },
    { start: "2027-03-01", end: "2027-03-31" },
    { start: "2027-04-01", end: "2027-04-30" },
  ]);
  assert.deepEqual(getFutureInvoiceCycles(30, "2028-01-10", 2), [
    { start: "2028-01-31", end: "2028-02-29" },
    { start: "2028-03-01", end: "2028-03-30" },
  ]);
  assert.deepEqual(getFutureInvoiceCycles(29, "2027-01-10", 1), [{ start: "2027-01-30", end: "2027-02-28" }]);
  assert.deepEqual(getFutureInvoiceCycles(28, "2026-12-29", 1), [{ start: "2027-01-29", end: "2027-02-28" }], "hoje depois do fechamento de dezembro");
});

test("predictFixedInCycle: dia 31 em mes curto, dia 29 em fevereiro, hoje = dia do fixo (lancado e nao lancado)", () => {
  const row = (day: number, last: string | null = null) => ({ description: `Fixo ${day}`, amount: 10, day_of_month: day, last_run_month: last });
  assert.deepEqual(predictFixedInCycle([row(31)], { start: "2027-02-01", end: "2027-02-28" }, "2027-01-15"), { total: 10, names: ["Fixo 31"] });
  assert.deepEqual(predictFixedInCycle([row(31)], { start: "2026-11-01", end: "2026-11-29" }, "2026-10-15"), { total: 0, names: [] }, "30/11 fica fora do ciclo que fecha 29/11");
  assert.deepEqual(predictFixedInCycle([row(29)], { start: "2027-02-01", end: "2027-02-28" }, "2027-01-15").total, 10, "29 em fevereiro sem bissexto: dia 28");
  assert.equal(predictFixedInCycle([row(10)], { start: "2026-11-11", end: "2026-12-10" }, "2026-11-09").total, 10, "um mes so (o dia 10 de novembro esta fora)");
  assert.equal(predictFixedInCycle([row(15)], { start: "2026-11-11", end: "2026-12-10" }, "2026-11-09").total, 10);
  // hoje e o dia do fixo: previsto enquanto o job das 7h nao lancou o mes; lancado, sai (vira gasto)
  assert.equal(predictFixedInCycle([row(15, "2026-10")], { start: "2026-11-11", end: "2026-12-10" }, "2026-11-15").total, 10);
  assert.equal(predictFixedInCycle([row(15, "2026-11")], { start: "2026-11-11", end: "2026-12-10" }, "2026-11-15").total, 0);
});

test("getCommittedByCycle: parcelas em ciclos diferentes, fixo previsto, fixo ja lancado nao duplica, outro cartao e outro numero nao entram", () => {
  const n = user();
  const nubank = card(n, "Nubank", 10, 17);
  const outro = card(n, "Outro", 10);
  for (let i = 1; i <= 5; i++) spend(n, nubank.id, 100, `2026-${String(10 + i).padStart(2, "0")}-20`.replace("2026-13", "2027-01").replace("2026-14", "2027-02").replace("2026-15", "2027-03"), `Geladeira (parcela ${i}/5)`);
  spend(n, outro.id, 999, "2026-11-20");
  const other = user();
  spend(other, getOrCreatePaymentMethod(other, "Nubank").id, 777, "2026-11-20");
  fixed(n, nubank.id, "Netflix", 50, 15);
  fixed(n, nubank.id, "Spotify", 20, 5);
  fixed(n, outro.id, "No outro", 99, 15);
  fixed(n, null, "Sem forma", 99, 15);
  const desligado = fixed(n, nubank.id, "Desligado", 99, 15);
  deactivateRecurringExpense(n, desligado.id);

  const today = "2026-11-09";
  const committed = getCommittedByCycle(n, nubank, getFutureInvoiceCycles(10, today, 3), today);
  // ciclos 11/11-10/12, 11/12-10/01, 11/01-10/02: parcelas de 20/11, 20/12 e 20/01
  assert.deepEqual(committed.map((c) => c.entries.total), [100, 100, 100]);
  assert.deepEqual(committed.map((c) => c.fixed), [
    { total: 70, names: ["Netflix", "Spotify"] }, // Netflix 15/11 + Spotify 05/12
    { total: 70, names: ["Netflix", "Spotify"] },
    { total: 70, names: ["Netflix", "Spotify"] },
  ]);
  assert.deepEqual(committed.map((c) => c.dueDate), ["2026-12-17", "2027-01-17", "2027-02-17"]);
  assert.equal(committed[0].total, 170);

  // o fixo de 15/11 foi lancado (o job marca o mes e grava o gasto): sai dos previstos e entra nos lancamentos, sem duplicar
  db.prepare(`UPDATE recurring_expenses SET last_run_month = '2026-11' WHERE from_number = ? AND description = 'Netflix'`).run(n);
  spend(n, nubank.id, 50, "2026-11-15", "Netflix");
  // (em 15/11 esse ciclo ja e o aberto; o ciclo vai explicito so pra checar a regra de nao duplicar)
  const after = getCommittedByCycle(n, nubank, [{ start: "2026-11-11", end: "2026-12-10" }], "2026-11-15");
  assert.equal(after[0].entries.total, 150);
  assert.deepEqual(after[0].fixed, { total: 20, names: ["Spotify"] });
  assert.equal(after[0].total, 170, "mesmo total: so mudou de linha");
});

test("regressao Card 28: a parte (c) do limite usa a soma comum e o resultado nao muda", () => {
  const n = user();
  const pm = getOrCreatePaymentMethod(n, "Nubank");
  setPaymentMethodLimit(n, pm.id, 8000);
  setCardClosingDay(n, pm.id, 10);
  setCardDueDay(n, pm.id, 17);
  spend(n, pm.id, 1234.56, "2026-10-01");
  spend(n, pm.id, 842.3, "2026-10-20");
  spend(n, pm.id, 250, "2026-11-20", "Sofa (parcela 2/3)");
  spend(n, pm.id, 250, "2026-12-20", "Sofa (parcela 3/3)");
  spend(n, pm.id, 20, "2026-12-01", "assinatura");
  const usage = getCardLimitUsage(n, pm.id, "2026-10-15")!;
  assert.deepEqual(usage.breakdown.future, { total: 520, count: 3, installments: 2 });
  assert.deepEqual(usage.breakdown.future, sumCardEntries(n, pm.id, "2026-11-11", null));
  assert.equal(Math.round(usage.used * 100) / 100, 2596.86);
});

test("textos: lista (parcelas e fixos, so um dos dois, sem vencimento), zeradas somem, nada lancado, fatura unica, singular/plural", () => {
  const cycle = (s: string, e: string) => ({ start: s, end: e });
  const inv = (s: string, e: string, due: string | null, entries: number, count: number, installments: number, fixedTotal: number, names: string[] = []) => ({
    cycle: cycle(s, e),
    dueDate: due,
    entries: { total: entries, count, installments },
    fixed: { total: fixedTotal, names },
    total: entries + fixedTotal,
  });
  const list = [
    inv("2026-11-11", "2026-12-10", "2026-12-17", 940, 4, 4, 200, ["Netflix", "Spotify"]),
    inv("2026-12-11", "2027-01-10", "2027-01-17", 440, 2, 2, 200, ["Netflix", "Spotify"]),
    inv("2027-01-11", "2027-02-10", "2027-02-17", 0, 0, 0, 200, ["Netflix", "Spotify"]),
    inv("2027-02-11", "2027-03-10", "2027-03-17", 0, 0, 0, 0),
  ];
  assert.equal(
    buildCardForecastText("Nubank", list),
    [
      "💳 Próximas faturas do *Nubank* (o que já está comprometido)",
      "📆 Vence 17/12 · ciclo 11/11 a 10/12",
      "💰 R$ 1.140,00 — parcelas R$ 940,00 + fixos previstos R$ 200,00",
      "📆 Vence 17/01 · ciclo 11/12 a 10/01",
      "💰 R$ 640,00 — parcelas R$ 440,00 + fixos previstos R$ 200,00",
      "📆 Vence 17/02 · ciclo 11/01 a 10/02",
      "💰 R$ 200,00 — fixos previstos R$ 200,00",
      "ℹ️ Compras novas ainda vão entrar nessas faturas.",
    ].join("\n")
  );
  assert.match(buildCardForecastText("Roxo", [inv("2026-11-11", "2026-12-10", null, 30, 2, 1, 0)]), /📆 Fecha 10\/12 · ciclo 11\/11 a 10\/12\n💰 R\$ 30,00 — lançamentos R\$ 30,00/);
  assert.equal(buildCardForecastText("Nubank", [list[3]]), "Por enquanto não tenho nada lançado nas próximas faturas do *Nubank*. Novas compras e parcelas aparecem aqui.");

  assert.equal(
    buildSingleForecastText("Nubank", list[0]),
    "💳 Fatura do *Nubank* que vence 17/12\n📅 11/11 a 10/12\n💰 R$ 1.140,00 comprometidos até agora\n• Parcelas: R$ 940,00 (4 lançamentos)\n• Gastos fixos previstos: R$ 200,00 (Netflix, Spotify)\nℹ️ Compras novas ainda vão entrar."
  );
  assert.match(buildSingleForecastText("Nubank", inv("2026-11-11", "2026-12-10", null, 50, 1, 0, 0)), /que fecha 10\/12\n.*\n.*\n• Lançamentos: R\$ 50,00 \(1 lançamento\)\n/);
  assert.equal(buildSingleForecastText("Nubank", list[3]), "A fatura do *Nubank* que vence 17/03 (11/02 a 10/03) está zerada por enquanto. Compras novas ainda vão entrar.");
});

test("bloco por cartao: padrao 3, maximo 6, por mes (vencimento ou fechamento), aberta e ja fechada; todos os cartoes", () => {
  const n = user();
  const nubank = card(n, "Nubank", 10, 17);
  for (const date of ["2026-11-20", "2026-12-20", "2027-01-20", "2027-02-20", "2027-03-20", "2027-04-20", "2027-05-20", "2027-06-20"]) spend(n, nubank.id, 10, date);
  const today = "2026-11-09";
  assert.equal((buildCardForecastBlock(n, nubank, {}, today).match(/📆/g) ?? []).length, 3);
  assert.equal((buildCardForecastBlock(n, nubank, { count: 10 }, today).match(/📆/g) ?? []).length, 6);
  assert.match(buildCardForecastBlock(n, nubank, { month: "2026-12" }, today), /^💳 Fatura do \*Nubank\* que vence 17\/12\n📅 11\/11 a 10\/12/);
  assert.match(buildCardForecastBlock(n, nubank, { month: "2026-11" }, today), /é a que está aberta agora/, "vence 17/11: a fatura aberta");
  assert.match(buildCardForecastBlock(n, nubank, { month: "2026-10" }, today), /já fechou/);
  assert.match(buildCardForecastBlock(n, nubank, { month: "2028-06" }, today), /Só consigo projetar até 12 faturas/);

  const semVenc = card(n, "Sem venc", 25);
  spend(n, semVenc.id, 40, "2026-12-01");
  assert.match(buildCardForecastBlock(n, semVenc, { month: "2026-12" }, today), /^💳 Fatura do \*Sem venc\* que fecha 25\/12\n📅 26\/11 a 25\/12/, "sem vencimento: mes do fechamento");

  const all = buildAllCardsForecastText(n, { count: 10 }, today);
  assert.equal(all.split("\n\n").length, 3);
  assert.ok(all.endsWith(FORECAST_MAX_NOTE));
  assert.match(buildAllCardsForecastText(user(), {}, today), /^Nenhum cartão seu tem dia de fechamento cadastrado/);
});
