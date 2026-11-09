import { Router } from "express";
import { isCardMethodName, setPaymentMethodLimit } from "../expenses/balance";
import { db } from "../db";
import { getClosingDays, getDueDays, isValidClosingDay, setCardClosingDay, setCardDueDay } from "../expenses/cardInvoice";
import {
  listPaymentMethods,
  getOrCreatePaymentMethod,
  renamePaymentMethod,
  deletePaymentMethod,
  getDefaultPaymentMethod,
  setDefaultPaymentMethod,
} from "../expenses/service";
import { renderPage } from "./layout";
import { normalizeBrazilPhone, escapeHtml, parsePagination, paginate, renderPagination } from "./utils";

export const paymentMethodsRouter = Router();

function getPhone(req: { query: Record<string, unknown> }): string {
  return typeof req.query.phone === "string" ? normalizeBrazilPhone(req.query.phone) : "";
}

paymentMethodsRouter.get("/dashboard/payment-methods", (req, res) => {
  const phone = getPhone(req);

  const methods = listPaymentMethods(phone);
  const defaultMethod = getDefaultPaymentMethod(phone);
  const qs = `phone=${encodeURIComponent(phone)}`;
  const { page, perPage } = parsePagination(req.query);
  const pageItems = paginate(methods, page, perPage);

  const limits = new Map(
    (db.prepare(`SELECT id, credit_limit FROM payment_methods WHERE from_number = ?`).all(phone) as unknown as { id: number; credit_limit: number | null }[]).map(
      (r) => [r.id, r.credit_limit]
    )
  );

  const closingDays = getClosingDays(phone);
  const dueDays = getDueDays(phone);

  const rows = pageItems
    .map(
      (m) => `
      <tr>
        <td class="cell-form" data-label="Nome">
          <form class="inline" method="post" action="/dashboard/payment-methods/${m.id}?${qs}">
            <input type="text" name="name" value="${escapeHtml(m.name)}" style="width:220px">
            <button type="submit" class="btn secondary" style="padding:6px 10px">Salvar</button>
          </form>
        </td>
        <td class="cell-form" data-label="Limite do cartão">${
          isCardMethodName(m.name) || limits.get(m.id) != null
            ? `<form class="inline" method="post" action="/dashboard/payment-methods/${m.id}/limit?${qs}">
                <input type="number" step="0.01" min="0" name="limit" placeholder="Opcional" value="${limits.get(m.id) ?? ""}" style="width:130px">
                <button type="submit" class="btn secondary" style="padding:6px 10px">Salvar</button>
              </form>`
            : "—"
        }</td>
        <td class="cell-form" data-label="Dia de fechamento">
          <form class="inline" method="post" action="/dashboard/payment-methods/${m.id}/closing-day?${qs}">
            <input type="number" step="1" min="1" max="31" name="closing_day" placeholder="Sem fechamento" value="${closingDays.get(m.id) ?? ""}" style="width:130px">
            <button type="submit" class="btn secondary" style="padding:6px 10px">Salvar</button>
          </form>
        </td>
        <td class="cell-form" data-label="Dia de vencimento">
          <form class="inline" method="post" action="/dashboard/payment-methods/${m.id}/due-day?${qs}">
            <input type="number" step="1" min="1" max="31" name="due_day" placeholder="Sem vencimento" value="${dueDays.get(m.id) ?? ""}" style="width:130px">
            <button type="submit" class="btn secondary" style="padding:6px 10px">Salvar</button>
          </form>
        </td>
        <td data-label="Padrão">${
          defaultMethod?.id === m.id
            ? '<span class="tag">Padrão</span>'
            : `<form class="inline" method="post" action="/dashboard/payment-methods/${m.id}/set-default?${qs}">
                <button type="submit" class="link-action" style="background:none;border:none;cursor:pointer;padding:0;font:inherit;color:var(--accent)">Tornar padrão</button>
              </form>`
        }</td>
        <td class="row-actions">
          <form class="inline" method="post" action="/dashboard/payment-methods/${m.id}/delete?${qs}" onsubmit="return confirm('Excluir \\'${escapeHtml(m.name)}\\'? Os gastos com ela ficam sem forma de pagamento.')">
            <button type="submit" class="link-action" style="background:none;border:none;cursor:pointer;padding:0;font:inherit">Excluir</button>
          </form>
        </td>
      </tr>`
    )
    .join("");

  const body = `
  <header><h1>Formas de pagamento</h1></header>

  <div class="table-wrap"><table class="mobile-cards">
    <tr><th>Nome</th><th>Limite do cartão</th><th>Dia de fechamento</th><th>Dia de vencimento</th><th>Padrão</th><th></th></tr>
    ${rows || `<tr><td colspan="6" class="empty">Nenhuma forma de pagamento ainda.</td></tr>`}
  </table></div>
  ${renderPagination({ basePath: "/dashboard/payment-methods", params: { phone }, page, perPage, total: methods.length })}
  <p style="color:var(--muted);font-size:0.82rem;margin-top:8px">A forma padrão é usada automaticamente quando você não especifica no WhatsApp. Pra mudar, clique em "Tornar padrão" na linha desejada, ou mande uma mensagem tipo "meu pagamento padrão é pix".</p>
  <p style="color:var(--muted);font-size:0.82rem;margin-top:4px">Dia de fechamento (1 a 31): no dia em que o cartão fecha, às 21h, você recebe no WhatsApp o resumo da fatura com os gastos do ciclo. Deixe vazio e salve para parar. Nos meses mais curtos vale o último dia do mês.</p>
  <p style="color:var(--muted);font-size:0.82rem;margin-top:4px">Dia de vencimento (1 a 31): te aviso no WhatsApp, às 9h, 2 dias antes, na véspera e no dia do vencimento, até você responder que pagou. Com o fechamento cadastrado, o aviso traz o valor da fatura. Deixe vazio e salve para parar.</p>

  <h2 style="font-size:0.95rem;margin:28px 0 12px">Nova forma de pagamento</h2>
  <form class="card-form" method="post" action="/dashboard/payment-methods/new?${qs}">
    <label>Nome</label>
    <input type="text" name="name" required placeholder="Ex: Cartão Nubank">
    <div class="actions"><button type="submit" class="btn">Adicionar</button></div>
  </form>`;

  res.send(renderPage({ title: "Formas de pagamento", phone, active: "payments", body }));
});

paymentMethodsRouter.post("/dashboard/payment-methods/new", (req, res) => {
  const phone = getPhone(req);
  const name = String(req.body.name || "").trim();
  if (name) getOrCreatePaymentMethod(phone, name);
  res.redirect(`/dashboard/payment-methods?phone=${encodeURIComponent(phone)}`);
});

paymentMethodsRouter.post("/dashboard/payment-methods/:id", (req, res) => {
  const phone = getPhone(req);
  const name = String(req.body.name || "").trim();
  if (name) renamePaymentMethod(phone, Number(req.params.id), name);
  res.redirect(`/dashboard/payment-methods?phone=${encodeURIComponent(phone)}`);
});

// limite do cartao: opcional -- campo vazio (ou 0/invalido) remove o limite, e
// sem limite nada e exibido no painel inicial
paymentMethodsRouter.post("/dashboard/payment-methods/:id/limit", (req, res) => {
  const phone = getPhone(req);
  const raw = String(req.body.limit ?? "").trim().replace(",", ".");
  const value = raw === "" ? null : Number(raw);
  const limit = value !== null && Number.isFinite(value) && value > 0 && value <= 100_000_000 ? value : null;
  setPaymentMethodLimit(phone, Number(req.params.id), limit);
  res.redirect(`/dashboard/payment-methods?phone=${encodeURIComponent(phone)}`);
});

// dia do mes do formulario: "" = limpar (null), 1 a 31 = o dia, qualquer outra coisa = invalido (undefined, nao muda nada)
function parseDayField(value: unknown): number | null | undefined {
  const raw = String(value ?? "").trim();
  if (raw === "") return null;
  return /^\d{1,2}$/.test(raw) && isValidClosingDay(Number(raw)) ? Number(raw) : undefined;
}

// dia de fechamento (Card 25): vazio limpa; fora de 1 a 31 (ou nao inteiro) nao muda nada
paymentMethodsRouter.post("/dashboard/payment-methods/:id/closing-day", (req, res) => {
  const phone = getPhone(req);
  const day = parseDayField(req.body.closing_day);
  if (day !== undefined) setCardClosingDay(phone, Number(req.params.id), day);
  res.redirect(`/dashboard/payment-methods?phone=${encodeURIComponent(phone)}`);
});

// dia de vencimento (Card 26): mesmas regras do fechamento
paymentMethodsRouter.post("/dashboard/payment-methods/:id/due-day", (req, res) => {
  const phone = getPhone(req);
  const day = parseDayField(req.body.due_day);
  if (day !== undefined) setCardDueDay(phone, Number(req.params.id), day);
  res.redirect(`/dashboard/payment-methods?phone=${encodeURIComponent(phone)}`);
});

paymentMethodsRouter.post("/dashboard/payment-methods/:id/set-default", (req, res) => {
  const phone = getPhone(req);
  setDefaultPaymentMethod(phone, Number(req.params.id));
  res.redirect(`/dashboard/payment-methods?phone=${encodeURIComponent(phone)}`);
});

paymentMethodsRouter.post("/dashboard/payment-methods/:id/delete", (req, res) => {
  const phone = getPhone(req);
  deletePaymentMethod(phone, Number(req.params.id));
  res.redirect(`/dashboard/payment-methods?phone=${encodeURIComponent(phone)}`);
});
