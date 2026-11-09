// Card 26: lembretes de pagar a fatura do cartao -- 2 dias antes, na vespera e no dia do vencimento (as 09:00), cada um com "ja pagou?"
// (1 ja paguei / 2 ainda nao), mais um unico aviso de atraso ate 3 dias depois. Para quando o cliente responde que pagou.
import { sendText } from "../whatsapp/client";
import { logActivity } from "../activity/service";
import { DailyJob, registerDailyJob } from "../scheduler/dailyJobs";
import { buildInvoiceReminderText, dueReminderType, getOpenInvoices, listNumbersWithDueDay, markDueReminderSent, wasDueReminderSent } from "./cardInvoice";
import { enqueueInvoicePaid } from "./pendingInvoicePaid";

export const CARD_INVOICE_DUE_JOB_NAME = "fatura_vencimento";
export const CARD_INVOICE_DUE_TIME = "09:00";

// Uma execucao por dia (a partir das 9h); perdeu a hora, recupera no MESMO dia (RN04). No dia seguinte o aviso que cabe e o do dia seguinte
// (o de "2 dias antes" ou "vespera" que ficou pra tras nao sai mais); vencida e em aberto, um unico aviso de atraso. A trava de cada aviso e
// (cliente, cartao, vencimento, tipo) em app_meta (RN05), entao reexecucao ou nova tentativa nao repete. Falha de envio tenta de novo (atMostOnce false).
export const cardInvoiceDueJob: DailyJob = {
  name: CARD_INVOICE_DUE_JOB_NAME,
  time: CARD_INVOICE_DUE_TIME,
  lookbackDays: 0,
  atMostOnce: false,
  async run({ today, now }) {
    let items = 0;
    let failures = 0;
    for (const fromNumber of listNumbersWithDueDay()) {
      let invoices;
      try {
        invoices = getOpenInvoices(fromNumber, today);
      } catch (err) {
        console.error(`Erro ao calcular as faturas em aberto de ${fromNumber}:`, err);
        failures++;
        continue;
      }
      for (const invoice of invoices) {
        const type = dueReminderType(invoice.dueDate, today);
        if (!type || wasDueReminderSent(fromNumber, invoice.paymentMethodId, invoice.dueDate, type)) continue;
        try {
          // manda ANTES de registrar e abrir a pergunta: se o envio falhar, nada fica como "perguntado"
          await sendText(fromNumber, buildInvoiceReminderText({ cardName: invoice.cardName, dueDate: invoice.dueDate, closingDate: invoice.closingDate, total: invoice.total, type }));
          markDueReminderSent(fromNumber, invoice.paymentMethodId, invoice.dueDate, type, now);
          enqueueInvoicePaid(fromNumber, { paymentMethodId: invoice.paymentMethodId, cardName: invoice.cardName, dueDate: invoice.dueDate, type });
          logActivity(fromNumber, "card_invoice_due", `aviso ${type} enviado: ${invoice.cardName} (vence ${invoice.dueDate})`);
          items++;
        } catch (err) {
          console.error(`Erro ao avisar o vencimento da fatura do cartao ${invoice.paymentMethodId} pra ${fromNumber}:`, err);
          failures++;
        }
      }
    }
    return { items, failures };
  },
};

export function startCardInvoiceDueScheduler() {
  registerDailyJob(cardInvoiceDueJob);
}
