// Pergunta de categoria com lista numerada (gasto comum, compra parcelada e foto de comprovante): ordem da lista, textos e leitura da
// resposta por NUMERO ou NOME. Tudo puro, sem banco nem IA. O numero vale para a lista que foi MOSTRADA (quem pergunta guarda a lista).
import { normalizeReply } from "../confirmation/normalize";
import { NUMBER_PREFIXES, numberFromToken } from "../confirmation/numbers";

const OTHERS = "outros";

// ordem alfabetica, com "Outros" sempre por ultimo
export function orderCategoryNames(names: string[]): string[] {
  const isOthers = (name: string) => normalizeReply(name) === OTHERS;
  return [...names].sort((a, b) => Number(isOthers(a)) - Number(isOthers(b)) || a.localeCompare(b, "pt-BR", { sensitivity: "base" }));
}

export function formatCategoryList(names: string[]): string {
  return names.map((name, index) => `${index + 1}. ${name}`).join("\n");
}

export const CATEGORY_HOW_TO = 'Responda com o *número* ou o *nome*. Pra criar uma categoria nova, é só escrever o nome dela.\n(Pra desistir, diga "cancelar".)';

// header = a primeira linha (cada fluxo tem a sua)
export function categoryQuestionText(header: string, names: string[]): string {
  return `${header}\n\n${formatCategoryList(names)}\n\n${CATEGORY_HOW_TO}`;
}

function categoryRetryText(lead: string, names: string[]): string {
  return `${lead}\n\n${formatCategoryList(names)}\n\nResponda com um número de 1 a ${names.length} ou com o nome da categoria.`;
}

export const categoryOutOfRangeText = (number: number, names: string[]): string => categoryRetryText(`Não tem a opção ${number} 🤔`, names);

export const categoryNotUnderstoodText = (names: string[]): string => categoryRetryText("Não entendi 🤔", names);

// o audio escreve o numero por extenso; a tabela comum vai ate dez e a lista de categorias pode passar disso
const MORE_NUMBER_WORDS: Record<string, number> = {
  onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20,
};

// "2", "2.", "o 2", "opção 2", "categoria 2", "Dois." -> 2; null quando a mensagem nao e so um numero
export function readCategoryNumber(text: string): number | null {
  const tokens = normalizeReply(text)
    .split(" ")
    .filter((t) => t && !NUMBER_PREFIXES.has(t) && t !== "categoria");
  if (tokens.length !== 1) return null;
  return numberFromToken(tokens[0]) ?? MORE_NUMBER_WORDS[tokens[0]] ?? null;
}

// respostas que nunca sao nome de categoria: repetir a lista em vez de criar uma categoria "ok" ou "nao sei"
const NON_ANSWERS = new Set(["sim", "s", "nao", "n", "ok", "blz", "beleza", "isso", "certo", "nao sei", "sei la", "qualquer uma", "tanto faz"]);

// comeco de pergunta ou de pedido: antes de virar nome de categoria, a mensagem passa pela IA pra ver se e um pedido novo
const REQUEST_START = /^(quanto|quantos|quais|qual|o que|gastei|paguei|comprei|recebi|marca|marcar|agenda|me lembr|lembr|lista|listar|mostra|mostrar|ver|minhas?|meus?|apaga|apagar|exclui|excluir|edita|editar|muda|mudar|cancela|desfaz|desfazer|ajuda|como|saldo|relatorio)\b/;

export type CategoryReply =
  | { kind: "picked"; name: string } // numero da lista ou nome exato de uma categoria mostrada
  | { kind: "out_of_range"; number: number }
  | { kind: "non_answer" } // "ok", "sim", "1 e 2", so pontuacao: repete a lista
  | { kind: "suspect" } // tem cara de pedido novo (digito, pergunta, verbo de pedido ou frase longa)
  | { kind: "text" }; // nome livre: categoria nova ou citada na frase

export function readCategoryReply(text: string, shownNames: string[]): CategoryReply {
  const number = readCategoryNumber(text);
  if (number !== null) {
    const name = shownNames[number - 1];
    return name ? { kind: "picked", name } : { kind: "out_of_range", number };
  }
  const normalized = normalizeReply(text);
  const exact = shownNames.find((name) => normalizeReply(name) === normalized);
  if (exact) return { kind: "picked", name: exact };
  // "1 e 2", "?!": numero nunca vira categoria
  if (!normalized || NON_ANSWERS.has(normalized) || normalized.split(" ").every((t) => t === "e" || numberFromToken(t) !== null)) return { kind: "non_answer" };
  if (/\d/.test(normalized) || REQUEST_START.test(normalized) || normalized.split(" ").length > 3) return { kind: "suspect" };
  return { kind: "text" };
}

// a mensagem e so um numero? (resposta atrasada a uma lista cujo prazo acabou)
export function isBareCategoryNumber(text: string): boolean {
  return readCategoryNumber(text) !== null;
}
