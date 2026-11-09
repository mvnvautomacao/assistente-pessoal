// Card 25: resumo da fatura no dia do fechamento de cada cartao. Rotina diaria (executor do Card 19), uma mensagem por cartao.
import { sendText } from "../whatsapp/client";
import { addDaysToDateString, spDateString, spTimeString } from "../timeSP";
import { DailyJob, registerDailyJob } from "../scheduler/dailyJobs";
import {
  buildCardInvoiceText,
  getCardInvoiceCycle,
  getCardInvoiceDueDate,
  getCardInvoiceSummary,
  listCardsClosingOn,
  markInvoiceSent,
  previousInvoiceCycle,
  wasInvoiceSent,
} from "./cardInvoice";

export const CARD_INVOICE_JOB_NAME = "fatura_cartao";
// a partir desta hora do dia do fechamento (pra incluir as compras do dia); compra lancada depois fica fora do resumo enviado
export const CARD_INVOICE_TIME = "21:00";
// perdeu a hora (deploy, queda)? a fatura ainda sai ate este numero de dias depois do fechamento (RN05)
export const CARD_INVOICE_RECOVERY_DAYS = 2;

// datas de fechamento que valem agora: as dos ultimos 2 dias (recuperacao) e hoje, depois das 21h. Cada data e uma execucao em job_runs;
// a que ja rodou nao e reivindicada de novo, entao no dia a dia so a de hoje roda de verdade.
export function cardInvoiceRunDates(now: Date): string[] {
  const today = spDateString(now);
  const dates: string[] = [];
  for (let back = CARD_INVOICE_RECOVERY_DAYS; back >= 1; back--) dates.push(addDaysToDateString(today, -back));
  if (spTimeString(now) >= CARD_INVOICE_TIME) dates.push(today);
  return dates;
}

// Falha de envio pra um cliente nao impede os outros e vale nova tentativa (atMostOnce = false): quem ja recebeu nao recebe de novo,
// porque a trava e por (cliente, cartao, data de fechamento) em app_meta (RN06) -- vale tambem pra reexecucao e recuperacao.
export const cardInvoiceJob: DailyJob = {
  name: CARD_INVOICE_JOB_NAME,
  time: CARD_INVOICE_TIME,
  lookbackDays: CARD_INVOICE_RECOVERY_DAYS,
  atMostOnce: false,
  runDates: cardInvoiceRunDates,
  recoverable: (runDate, today) => today <= addDaysToDateString(runDate, CARD_INVOICE_RECOVERY_DAYS),
  async run({ runDate, now }) {
    let items = 0;
    let failures = 0;
    for (const card of listCardsClosingOn(runDate)) {
      if (wasInvoiceSent(card.from_number, card.id, runDate)) continue;
      try {
        const cycle = getCardInvoiceCycle(card.closing_day, runDate);
        const summary = getCardInvoiceSummary(card.from_number, card.id, cycle);
        if (summary.count === 0) continue; // RN07: ciclo sem gasto fica em silencio e nao e falha
        const previous = getCardInvoiceSummary(card.from_number, card.id, previousInvoiceCycle(card.closing_day, cycle));
        // Card 26: com dia de vencimento, o resumo diz quando a fatura vence
        const dueDate = card.due_day !== null ? getCardInvoiceDueDate(card.closing_day, card.due_day, runDate) : null;
        await sendText(card.from_number, buildCardInvoiceText({ cardName: card.name, cycle, summary, previousTotal: previous.total, dueDate }));
        markInvoiceSent(card.from_number, card.id, runDate, now);
        items++;
      } catch (err) {
        console.error(`Erro ao enviar a fatura do cartao ${card.id} pra ${card.from_number}:`, err);
        failures++;
      }
    }
    return { items, failures };
  },
};

export function startCardInvoiceScheduler() {
  registerDailyJob(cardInvoiceJob);
}
