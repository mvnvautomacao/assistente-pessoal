// Card 26: pergunta "ja pagou a fatura do cartao?" (1 ja paguei / 2 ainda nao), persistida em pending_state: sobrevive a reinicio. Vale 20 h,
// como o "ja pagou?" das contas fixas (o bot que puxou o assunto). Varios cartoes no mesmo dia viram uma fila: o primeiro e o da vez e os outros
// esperam em "queued" (RN09). Uma pergunta nova do MESMO cartao substitui a anterior, onde quer que ela esteja (RN06).
// Cada pergunta tem a SUA validade (askedAt + 20 h): um aviso novo nao renova as antigas da fila -- a que venceu some na leitura.
import { clearPending, getPending, setPending } from "../pending/store";
import type { DueReminderType } from "./cardInvoice";

export const INVOICE_PAID_TTL_MS = 20 * 60 * 60 * 1000;

export interface InvoicePaidItem {
  paymentMethodId: number;
  cardName: string;
  dueDate: string;
  type: DueReminderType;
  askedAt?: number; // epoch ms do aviso; ausente em pergunta gravada antes deste campo (vale a criacao da linha)
}

export interface PendingInvoicePaid {
  head: InvoicePaidItem;
  queued: InvoicePaidItem[];
  createdAt: number;
}

const KIND = "invoice_paid";
const VERSION = 1;

const alive = (item: InvoicePaidItem, fallbackAskedAt: number, now: number) => now - (item.askedAt ?? fallbackAskedAt) < INVOICE_PAID_TTL_MS;

// grava a fila; a linha vive ate a ultima pergunta vencer (a validade de cada uma e conferida na leitura)
function save(fromNumber: string, items: InvoicePaidItem[], now: number) {
  if (items.length === 0) {
    clearPending(fromNumber, KIND);
    return;
  }
  const [head, ...queued] = items;
  const lastAsked = Math.max(...items.map((i) => i.askedAt ?? now));
  const ttlMs = Math.max(1, INVOICE_PAID_TTL_MS - (now - lastAsked));
  setPending(fromNumber, KIND, { payload: { head, queued }, label: `fatura do ${head.cardName}`, ttlMs, version: VERSION, now });
}

export function getPendingInvoicePaid(fromNumber: string): PendingInvoicePaid | null {
  const now = Date.now();
  const stored = getPending<{ head: InvoicePaidItem; queued?: InvoicePaidItem[] }>(fromNumber, KIND, VERSION, now);
  if (!stored) return null;
  const items = [stored.payload.head, ...(stored.payload.queued ?? [])];
  const valid = items.filter((item) => alive(item, stored.createdAt, now));
  if (valid.length !== items.length) save(fromNumber, valid, now); // tira da fila as que venceram
  if (valid.length === 0) return null;
  return { head: valid[0], queued: valid.slice(1), createdAt: stored.createdAt };
}

export function clearPendingInvoicePaid(fromNumber: string) {
  clearPending(fromNumber, KIND);
}

// novo aviso: vira o da vez se nao ha pergunta aberta (ou se a aberta e do mesmo cartao); senao entra na fila, trocando a do mesmo cartao
export function enqueueInvoicePaid(fromNumber: string, item: InvoicePaidItem): "head" | "queued" {
  const now = Date.now();
  const asked = { ...item, askedAt: item.askedAt ?? now };
  const current = getPendingInvoicePaid(fromNumber);
  if (!current || current.head.paymentMethodId === item.paymentMethodId) {
    save(fromNumber, [asked, ...(current?.queued ?? [])], now);
    return "head";
  }
  const queued = current.queued.filter((q) => q.paymentMethodId !== item.paymentMethodId);
  save(fromNumber, [current.head, ...queued, asked], now);
  return "queued";
}

// a pergunta da vez foi resolvida: a proxima da fila (se houver) vira a da vez
export function advanceInvoicePaid(fromNumber: string): InvoicePaidItem | null {
  const current = getPendingInvoicePaid(fromNumber);
  if (!current) return null;
  save(fromNumber, current.queued, Date.now());
  return current.queued[0] ?? null;
}

// o vencimento ou o fechamento do cartao mudou (ou foi removido): a pergunta dele falaria de outra fatura e sai da fila. Se era a da vez, a
// proxima assume sem reenviar nada (como no aviso de conta fixa, Card 21). Devolve true se havia pergunta desse cartao.
export function removeCardFromInvoicePaid(fromNumber: string, paymentMethodId: number): boolean {
  const current = getPendingInvoicePaid(fromNumber);
  if (!current) return false;
  const items = [current.head, ...current.queued];
  const rest = items.filter((i) => i.paymentMethodId !== paymentMethodId);
  if (rest.length === items.length) return false;
  save(fromNumber, rest, Date.now());
  return true;
}
