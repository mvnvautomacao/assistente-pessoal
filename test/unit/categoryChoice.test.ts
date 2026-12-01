// Pergunta de categoria com lista numerada: ordem, textos e leitura da resposta por numero ou nome (tudo puro).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  categoryNotUnderstoodText,
  categoryOutOfRangeText,
  categoryQuestionText,
  isBareCategoryNumber,
  orderCategoryNames,
  readCategoryNumber,
  readCategoryReply,
} from "../../src/expenses/categoryChoice";

const SHOWN = ["Assinaturas", "Compras", "Educação", "Lazer", "Mercado", "Moradia", "Saúde", "Transporte", "Veículo", "Outros"];

test("ordem alfabetica (sem depender de acento ou caixa) com 'Outros' sempre por ultimo", () => {
  assert.deepEqual(orderCategoryNames(["Veículo", "outros", "Saúde", "assinaturas", "Pets", "Educação", "Zoo"]), ["assinaturas", "Educação", "Pets", "Saúde", "Veículo", "Zoo", "outros"]);
  assert.deepEqual(orderCategoryNames(["Outros", "Zebra"]), ["Zebra", "Outros"]);
  const original = ["b", "a"];
  orderCategoryNames(original);
  assert.deepEqual(original, ["b", "a"], "nao mexe na lista recebida");
});

test("texto da pergunta: cabecalho, lista numerada e como responder", () => {
  assert.equal(
    categoryQuestionText("🏷️ Qual é a categoria?", ["Lazer", "Outros"]),
    '🏷️ Qual é a categoria?\n\n1. Lazer\n2. Outros\n\nResponda com o *número* ou o *nome*. Pra criar uma categoria nova, é só escrever o nome dela.\n(Pra desistir, diga "cancelar".)'
  );
  assert.equal(categoryOutOfRangeText(15, ["Lazer", "Outros"]), "Não tem a opção 15 🤔\n\n1. Lazer\n2. Outros\n\nResponda com um número de 1 a 2 ou com o nome da categoria.");
  assert.equal(categoryNotUnderstoodText(["Lazer"]), "Não entendi 🤔\n\n1. Lazer\n\nResponda com um número de 1 a 1 ou com o nome da categoria.");
});

test("numero em digito, por extenso (audio) e com palavras antes; frase com mais coisa nao e numero", () => {
  for (const [text, number] of [["2", 2], ["2.", 2], ["o 2", 2], ["opção 2", 2], ["categoria 2", 2], ["Dois.", 2], ["dez", 10], ["onze", 11], ["quinze", 15], ["vinte", 20], ["02", 2]] as const) {
    assert.equal(readCategoryNumber(text), number, text);
    assert.equal(isBareCategoryNumber(text), true, text);
  }
  for (const text of ["uber 30", "1 e 2", "dois cachorros", "Lazer", "", "gastei 30"]) assert.equal(readCategoryNumber(text), null, text);
});

test("resposta: numero e nome exato escolhem da lista MOSTRADA; numero fora da lista nunca vira categoria", () => {
  assert.deepEqual(readCategoryReply("2", SHOWN), { kind: "picked", name: "Compras" });
  assert.deepEqual(readCategoryReply("dois", SHOWN), { kind: "picked", name: "Compras" });
  assert.deepEqual(readCategoryReply("10", SHOWN), { kind: "picked", name: "Outros" });
  assert.deepEqual(readCategoryReply("saude", SHOWN), { kind: "picked", name: "Saúde" });
  assert.deepEqual(readCategoryReply("COMPRAS", SHOWN), { kind: "picked", name: "Compras" });
  assert.deepEqual(readCategoryReply("15", SHOWN), { kind: "out_of_range", number: 15 });
  assert.deepEqual(readCategoryReply("0", SHOWN), { kind: "out_of_range", number: 0 });
});

test("resposta: nao-respostas repetem a lista; pedido novo e suspeito; nome curto novo e texto livre", () => {
  for (const text of ["ok", "sim", "não sei", "1 e 2", "um e dois", "???", "tanto faz"]) assert.equal(readCategoryReply(text, SHOWN).kind, "non_answer", text);
  for (const text of ["gastei 30 no uber", "uber 30", "o que tenho hoje", "quanto gastei esse mês", "desfaz isso", "apaga o último gasto", "acho que isso foi lazer mesmo"]) {
    assert.equal(readCategoryReply(text, SHOWN).kind, "suspect", text);
  }
  for (const text of ["Presentes", "Pet shop", "Presentes de natal", "Viagem"]) assert.equal(readCategoryReply(text, SHOWN).kind, "text", text);
});
