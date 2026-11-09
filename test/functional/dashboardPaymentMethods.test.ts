import { test } from "node:test";
import assert from "node:assert/strict";
import { startDashboardTestServer } from "../helpers/app";
import {
  ensureUserSeeded,
  getOrCreatePaymentMethod,
  findPaymentMethodByName,
  setDefaultPaymentMethod,
  getDefaultPaymentMethod,
} from "../../src/expenses/service";
import { getCardClosingDay, getCardDueDay } from "../../src/expenses/cardInvoice";

const A = "551100070001";
const B = "551100070002";

async function withServer(
  fn: (baseUrl: string, authHeaders: (phone: string) => Record<string, string>) => Promise<void>
) {
  const server = await startDashboardTestServer();
  try {
    await fn(server.baseUrl, server.authHeaders);
  } finally {
    await server.close();
  }
}

test("criar, renomear e excluir forma de pagamento pelo dashboard", async () => {
  await withServer(async (baseUrl, authHeaders) => {
    ensureUserSeeded(A);
    await fetch(`${baseUrl}/dashboard/payment-methods/new`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...authHeaders(A) },
      body: new URLSearchParams({ name: "Cartao Teste" }),
    });
    const created = findPaymentMethodByName(A, "Cartao Teste")!;
    assert.ok(created);

    await fetch(`${baseUrl}/dashboard/payment-methods/${created.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...authHeaders(A) },
      body: new URLSearchParams({ name: "Cartao Renomeado" }),
    });
    assert.ok(findPaymentMethodByName(A, "Cartao Renomeado"));

    await fetch(`${baseUrl}/dashboard/payment-methods/${created.id}/delete`, { method: "POST", headers: authHeaders(A) });
    assert.equal(findPaymentMethodByName(A, "Cartao Renomeado"), null);
  });
});

test("a pagina marca visualmente qual e a forma de pagamento padrao", async () => {
  await withServer(async (baseUrl, authHeaders) => {
    ensureUserSeeded(A);
    const method = getOrCreatePaymentMethod(A, "Padrao Visivel");
    setDefaultPaymentMethod(A, method.id);

    const res = await fetch(`${baseUrl}/dashboard/payment-methods`, { headers: authHeaders(A) });
    const html = await res.text();
    const idx = html.indexOf("Padrao Visivel");
    const snippet = html.slice(idx, idx + 1400);
    assert.ok(snippet.includes("Padrão"));
  });
});

// Pedido explicito do usuario: o dashboard tambem precisa de um jeito de
// escolher/trocar a forma de pagamento padrao (nao so por mensagem no
// WhatsApp, ver "Tornar padrão" em src/dashboard/paymentMethods.ts).
test("botao 'Tornar padrão' troca a forma de pagamento padrao pelo dashboard", async () => {
  await withServer(async (baseUrl, authHeaders) => {
    ensureUserSeeded(A);
    const antiga = getOrCreatePaymentMethod(A, "Antiga Padrao");
    const nova = getOrCreatePaymentMethod(A, "Nova Padrao");
    setDefaultPaymentMethod(A, antiga.id);
    assert.equal(getDefaultPaymentMethod(A)?.id, antiga.id);

    await fetch(`${baseUrl}/dashboard/payment-methods/${nova.id}/set-default`, { method: "POST", headers: authHeaders(A) });
    assert.equal(getDefaultPaymentMethod(A)?.id, nova.id);

    const html = await (await fetch(`${baseUrl}/dashboard/payment-methods`, { headers: authHeaders(A) })).text();
    const idxNova = html.indexOf("Nova Padrao");
    assert.ok(html.slice(idxNova, idxNova + 1400).includes("Padrão")); // a nova aparece marcada
    const idxAntiga = html.indexOf("Antiga Padrao");
    assert.ok(html.slice(idxAntiga, idxAntiga + 1500).includes("Tornar padrão")); // a antiga volta a mostrar o botao
  });
});

test("SEGURANCA: numero B nao consegue marcar como padrao uma forma de pagamento de A", async () => {
  await withServer(async (baseUrl, authHeaders) => {
    ensureUserSeeded(A);
    ensureUserSeeded(B);
    const method = getOrCreatePaymentMethod(A, "Protegida de A pra padrao");

    await fetch(`${baseUrl}/dashboard/payment-methods/${method.id}/set-default`, { method: "POST", headers: authHeaders(B) });
    assert.equal(getDefaultPaymentMethod(B), null); // nao adotou uma forma que nao e dela
    assert.notEqual(getDefaultPaymentMethod(A)?.id, method.id); // e nao mudou nada em A tambem
  });
});

test("SEGURANCA: numero B nao consegue renomear nem excluir forma de pagamento de A", async () => {
  await withServer(async (baseUrl, authHeaders) => {
    ensureUserSeeded(A);
    ensureUserSeeded(B);
    const method = getOrCreatePaymentMethod(A, "Protegida de A");

    await fetch(`${baseUrl}/dashboard/payment-methods/${method.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...authHeaders(B) },
      body: new URLSearchParams({ name: "Hackeada" }),
    });
    assert.ok(findPaymentMethodByName(A, "Protegida de A"));

    await fetch(`${baseUrl}/dashboard/payment-methods/${method.id}/delete`, { method: "POST", headers: authHeaders(B) });
    assert.ok(findPaymentMethodByName(A, "Protegida de A"));
  });
});

// Card 25: dia de fechamento do cartao pelo painel -- salvar, limpar, recusar fora de 1 a 31 e isolamento por numero
test("dia de fechamento: salva, mostra, ignora valor invalido e limpa com o campo vazio", async () => {
  await withServer(async (baseUrl, authHeaders) => {
    ensureUserSeeded(A);
    ensureUserSeeded(B);
    const card = getOrCreatePaymentMethod(A, "Cartao Fechamento");
    const post = (phone: string, value: string) =>
      fetch(`${baseUrl}/dashboard/payment-methods/${card.id}/closing-day`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", ...authHeaders(phone) },
        body: new URLSearchParams({ closing_day: value }),
        redirect: "manual",
      });

    const html = await (await fetch(`${baseUrl}/dashboard/payment-methods`, { headers: authHeaders(A) })).text();
    assert.ok(html.includes("Dia de fechamento"));
    assert.ok(html.includes(`/dashboard/payment-methods/${card.id}/closing-day`));

    assert.equal((await post(A, "10")).status, 302);
    assert.equal(getCardClosingDay(A, card.id), 10);
    const after = await (await fetch(`${baseUrl}/dashboard/payment-methods`, { headers: authHeaders(A) })).text();
    assert.ok(after.includes(`name="closing_day" placeholder="Sem fechamento" value="10"`));

    for (const invalid of ["0", "32", "abc", "10.5", "-3"]) {
      await post(A, invalid);
      assert.equal(getCardClosingDay(A, card.id), 10, `valor invalido ${invalid} nao muda nada`);
    }

    await post(B, "");
    assert.equal(getCardClosingDay(A, card.id), 10, "SEGURANCA: B nao limpa o fechamento do cartao de A");
    await post(B, "5");
    assert.equal(getCardClosingDay(A, card.id), 10, "SEGURANCA: B nao muda o fechamento do cartao de A");

    await post(A, "");
    assert.equal(getCardClosingDay(A, card.id), null);
  });
});

// Card 26: dia de vencimento pelo painel -- mesmas regras do fechamento
test("dia de vencimento: salva, mostra, ignora valor invalido e limpa com o campo vazio", async () => {
  await withServer(async (baseUrl, authHeaders) => {
    ensureUserSeeded(A);
    ensureUserSeeded(B);
    const card = getOrCreatePaymentMethod(A, "Cartao Vencimento");
    const post = (phone: string, value: string) =>
      fetch(`${baseUrl}/dashboard/payment-methods/${card.id}/due-day`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", ...authHeaders(phone) },
        body: new URLSearchParams({ due_day: value }),
        redirect: "manual",
      });
    const html = await (await fetch(`${baseUrl}/dashboard/payment-methods`, { headers: authHeaders(A) })).text();
    assert.ok(html.includes("Dia de vencimento"));
    assert.equal((await post(A, "17")).status, 302);
    assert.equal(getCardDueDay(A, card.id), 17);
    const after = await (await fetch(`${baseUrl}/dashboard/payment-methods`, { headers: authHeaders(A) })).text();
    assert.ok(after.includes(`name="due_day" placeholder="Sem vencimento" value="17"`));
    for (const invalid of ["0", "32", "abc", "1.5"]) {
      await post(A, invalid);
      assert.equal(getCardDueDay(A, card.id), 17, invalid);
    }
    await post(B, "");
    assert.equal(getCardDueDay(A, card.id), 17, "SEGURANCA: B nao mexe no vencimento de A");
    await post(A, "");
    assert.equal(getCardDueDay(A, card.id), null);
    assert.equal(getCardClosingDay(A, card.id), null, "vencimento nao mexe no fechamento");
  });
});
