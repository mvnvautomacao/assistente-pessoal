// Card 26: pergunta "ja pagou a fatura do cartao?" (1 ja paguei / 2 ainda nao), persistida em pending_state: sobrevive a reinicio. Vale 20 h,
// como o "ja pagou?" das contas fixas (o bot que puxou o assunto). Varios cartoes no mesmo dia viram uma fila: o primeiro e o da vez e os outros
// esperam em "queued" (RN09). Uma pergunta nova do MESMO cartao substitui a anterior, onde quer que ela esteja (RN06).
import { clearPending, getPending, setPending } from "../pending/store";
import type { DueReminderType } from "./cardInvoice";

export const INVOICE_PAID_TTL_MS = 20 * 60 * 60 * 1000;

export interface InvoicePaidItem {
  paymentMethodId: number;
  cardName: string;
  dueDate: string;
  type: DueReminderType;
}

export interface PendingInvoicePaid {
  head: InvoicePaidItem;
  queued: InvoicePaidItem[];
  createdAt: number;
}

const KIND = "invoice_paid";
const VERSION = 1;

function save(fromNumber: string, head: InvoicePaidItem, queued: InvoicePaidItem[]) {
  setPending(fromNumber, KIND, { payload: { head, queued }, label: `fatura do ${head.cardName}`, ttlMs: INVOICE_PAID_TTL_MS, version: VERSION });
}

export function getPendingInvoicePaid(fromNumber: string): PendingInvoicePaid | null {
  const stored = getPending<{ head: InvoicePaidItem; queued?: InvoicePaidItem[] }>(fromNumber, KIND, VERSION);
  return stored ? { head: stored.payload.head, queued: stored.payload.queued ?? [], createdAt: stored.createdAt } : null;
}

export function clearPendingInvoicePaid(fromNumber: string) {
  clearPending(fromNumber, KIND);
}

// novo aviso: vira o da vez se nao ha pergunta aberta (ou se a aberta e do mesmo cartao); senao entra na fila, trocando a do mesmo cartao
export function enqueueInvoicePaid(fromNumber: string, item: InvoicePaidItem): "head" | "queued" {
  const current = getPendingInvoicePaid(fromNumber);
  if (!current || current.head.paymentMethodId === item.paymentMethodId) {
    save(fromNumber, item, current?.queued ?? []);
    return "head";
  }
  const queued = current.queued.filter((q) => q.paymentMethodId !== item.paymentMethodId);
  save(fromNumber, current.head, [...queued, item]);
  return "queued";
}

// a pergunta da vez foi resolvida: a proxima da fila (se houver) vira a da vez
export function advanceInvoicePaid(fromNumber: string): InvoicePaidItem | null {
  const current = getPendingInvoicePaid(fromNumber);
  if (!current) return null;
  const [next, ...rest] = current.queued;
  if (!next) {
    clearPendingInvoicePaid(fromNumber);
    return null;
  }
  save(fromNumber, next, rest);
  return next;
}
