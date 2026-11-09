import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config";
import { listCategories, listPaymentMethods, getExpenseById } from "../expenses/service";
import { getLastShownExpenses } from "../expenses/listCache";
import { getLastShownIncomes } from "../incomes/listCache";
import { getIncomeById } from "../incomes/service";
import { getLastShownAgenda } from "../lists/lastShown";
import { getEventById } from "../events/service";
import { getReminderById } from "../reminders/service";
import { spDateString, spTimeString } from "../timeSP";

const anthropic = new Anthropic({ apiKey: config.anthropicApiKey });

export type Interpretation =
  | { type: "expense"; amount: number; description: string; category?: string; date?: string; payment_method?: string; is_fixed?: boolean }
  | {
      type: "installment_expense";
      description?: string;
      category?: string;
      date?: string;
      total_amount?: number;
      installment_amount?: number;
      installments?: number;
      payment_method?: string;
      is_fixed?: boolean;
    }
  | { type: "event"; title: string; start: string; end?: string; location?: string }
  | { type: "delete_event"; query: string; list_ref?: number }
  | {
      type: "edit_event";
      query: string;
      list_ref?: number;
      new_title?: string;
      new_date?: string;
      new_time?: string;
      new_reminder_minutes?: number;
      new_location?: string;
      clear_location?: boolean;
      new_end_time?: string;
      new_duration_minutes?: number;
    }
  | { type: "snooze_reminder"; query?: string; list_ref?: number; minutes?: number; new_date?: string; new_time?: string }
  | { type: "add_event_reminder"; query: string; list_ref?: number; minutes_before: number }
  | { type: "remove_event_reminder"; query: string; list_ref?: number; minutes_before: number }
  | { type: "reminder"; message: string; due_at: string; advance_minutes?: number }
  | { type: "delete_reminder"; query: string; list_ref?: number }
  | { type: "edit_reminder"; query: string; list_ref?: number; new_message?: string; new_date?: string; new_time?: string }
  | { type: "report"; days?: number; month?: string; date?: string; week?: "current" | "next"; scope?: "all" | "events" | "reminders" | "finance" }
  | { type: "list_reminders"; all?: boolean }
  | { type: "expense_report"; period?: "week" | "month"; days?: number; category?: string; payment_method?: string; month?: string; date_start?: string; date_end?: string; fixed_only?: boolean }
  | { type: "correct_category"; category: string; query?: string }
  | { type: "set_default_payment"; payment_method: string }
  | { type: "set_card_closing"; payment_method?: string; day_of_month?: number }
  | { type: "remove_card_closing"; payment_method?: string }
  | { type: "set_card_due"; payment_method?: string; day_of_month?: number }
  | { type: "remove_card_due"; payment_method?: string }
  | { type: "card_invoice"; payment_method?: string; which?: "current" | "last" }
  | { type: "card_limit"; payment_method?: string }
  | { type: "card_forecast"; payment_method?: string; count?: number; month?: string }
  | { type: "card_invoice_paid"; payment_method?: string }
  | { type: "set_report_day"; day_of_week?: string }
  | { type: "set_no_expense_reminder"; enabled?: boolean; time?: string }
  | { type: "set_budget"; category: string; amount: number }
  | { type: "remove_budget"; category: string }
  | { type: "list_budgets"; category?: string }
  | { type: "list_categories" }
  | { type: "create_category"; category: string }
  | { type: "merge_categories"; category: string; to_category: string }
  | { type: "delete_category"; category: string }
  | { type: "rename_category"; category: string; new_name: string }
  | { type: "rename_payment_method"; payment_method: string; new_name: string }
  | {
      type: "bulk_recategorize";
      to_category: string;
      scope: "today" | "last_n" | "from_category" | "period" | "keyword";
      n?: number;
      category?: string;
      days?: number;
      period?: "week" | "month";
      date_start?: string;
      date_end?: string;
      query?: string;
    }
  | { type: "undo" }
  | { type: "set_recurring_expense"; description: string; amount: number; category: string; day_of_month: number; payment_method?: string }
  | { type: "list_recurring_expenses" }
  | { type: "remove_recurring_expense"; query: string }
  | {
      type: "edit_recurring_expense";
      query: string;
      new_description?: string;
      new_amount?: number;
      new_category?: string;
      new_day_of_month?: number;
      new_payment_method?: string;
    }
  | { type: "set_bill_alert"; description: string; day_of_month?: number; interval_days?: number }
  | { type: "list_bill_alerts" }
  | { type: "remove_bill_alert"; query: string }
  | { type: "edit_bill_alert"; query: string; new_name?: string; day_of_month?: number; interval_days?: number; next_due_date?: string }
  | { type: "income"; amount: number; description: string; date: string }
  | { type: "income_report"; period?: "week" | "month"; days?: number; month?: string; date_start?: string; date_end?: string }
  | { type: "list_incomes"; period?: "week" | "month"; days?: number; month?: string; date_start?: string; date_end?: string }
  | {
      type: "edit_income";
      list_ref?: number;
      query?: string;
      changes?: { field: "amount" | "description" | "date"; value: string }[];
      // formato antigo (uma mudanca so); normalizado junto com "changes" (incomes/pendingEditIncome.ts)
      field?: "amount" | "description" | "date";
      value?: string;
    }
  | { type: "delete_income"; list_ref?: number; query?: string }
  | { type: "balance"; period?: "week" | "month"; days?: number; month?: string; date_start?: string; date_end?: string }
  | {
      type: "help";
      topic?:
        | "expense"
        | "event"
        | "reminder"
        | "budget"
        | "expense_report"
        | "edit_expense"
        | "category"
        | "payment_method"
        | "welcome"
        | "recurring_expense"
        | "income"
        | "agenda"
        | "finance"
        | "no_expense_reminder"
        | "voice_reply";
    }
  | { type: "list_expenses"; date?: string; days?: number; date_start?: string; date_end?: string; month?: string; last_n?: number; category?: string; payment_method?: string; fixed_only?: boolean; include_future?: boolean }
  | { type: "total_last_list" }
  | { type: "delete_expense"; list_ref?: number; query?: string }
  | {
      type: "edit_expense";
      list_ref?: number;
      query?: string;
      // formato novo: uma ou mais mudancas no mesmo gasto
      changes?: { field: "amount" | "date" | "description" | "payment_method" | "category" | "fixed"; value: string }[];
      // formato antigo (uma mudanca so); normalizado junto com "changes" em expenses/editChanges.ts
      field?: "amount" | "date" | "description" | "payment_method" | "category" | "fixed";
      value?: string;
      // uso interno (frase solta "trocar categoria", Card 17): depois de escolher o gasto, pergunta direto este campo
      ask_field?: "amount" | "date" | "payment_method" | "category";
    }
  | {
      type: "unknown";
      description?: string;
      likely_intent?: "expense" | "event" | "reminder" | "recurring_expense" | "bill_alert" | "recurring_unclear";
      title?: string;
      message?: string;
      date?: string;
      time?: string;
      amount?: number;
      category?: string;
      // cadastro parcial de gasto fixo / alerta (likely_intent recurring_*, bill_alert): dados ja conhecidos
      day_of_month?: number;
      interval_days?: number;
      is_fixed?: boolean; // gasto parcial que o usuario ja disse que e fixo (Card 15)
    };

const ACTION_SCHEMA = {
  type: "object" as const,
  properties: {
    type: {
      type: "string",
      enum: [
        "expense",
        "installment_expense",
        "event",
        "reminder",
        "delete_event",
        "edit_event",
        "snooze_reminder",
        "add_event_reminder",
        "remove_event_reminder",
        "delete_reminder",
        "edit_reminder",
        "report",
        "list_reminders",
        "expense_report",
        "correct_category",
        "set_default_payment",
        "set_card_closing",
        "remove_card_closing",
        "set_card_due",
        "remove_card_due",
        "card_invoice",
        "card_limit",
        "card_forecast",
        "card_invoice_paid",
        "set_report_day",
        "set_no_expense_reminder",
        "set_budget",
        "remove_budget",
        "list_budgets",
        "list_categories",
        "create_category",
        "merge_categories",
        "delete_category",
        "rename_category",
        "rename_payment_method",
        "bulk_recategorize",
        "list_expenses",
        "total_last_list",
        "delete_expense",
        "edit_expense",
        "undo",
        "set_recurring_expense",
        "list_recurring_expenses",
        "remove_recurring_expense",
        "edit_recurring_expense",
        "set_bill_alert",
        "list_bill_alerts",
        "remove_bill_alert",
        "edit_bill_alert",
        "income",
        "income_report",
        "list_incomes",
        "edit_income",
        "delete_income",
        "balance",
        "help",
        "unknown",
      ],
      description:
        "expense = o usuario relatou um gasto/compra JA ACONTECIDO E A VISTA (nao parcelada -- se mencionar parcelamento, use installment_expense), com valor E com uma descricao minima do que foi (ex: '50 no mercado', 'gastei 30 reais de uber'). Se faltar um dos dois -- so o valor sem dizer do que foi (ex: 'gastei 50 reais'), ou so a descricao sem o valor (ex: 'comprei remedio na farmacia', sem dizer quanto) -- NAO INVENTE o que falta: classifique como 'unknown' com likely_intent='expense', preenchendo 'amount' SE o valor ficou claro e 'description' SE a descricao ficou clara, pra pedir so o que realmente falta. Preencha sempre que possivel, alem de 'amount' e 'description': 'date' (ISO 8601, so a data) SE o dia da compra foi mencionado (ex: 'ontem', 'sexta passada', 'dia 10'); sem mencao, deixe vazio -- o sistema assume hoje sozinho. 'category' SE ficou claro pelo contexto da descricao (ex: '50 no mercado' -> category='mercado'; '30 de uber' -> category='transporte'); e um sinal auxiliar, pode ficar vazio se nao ficar obvio -- nao invente uma categoria generica so pra preencher o campo. 'payment_method' SE mencionado explicitamente na mesma frase (ex: 'no pix', 'no credito', 'no debito', 'em dinheiro'); sem mencao, deixe vazio -- o sistema usa o metodo padrao do usuario sozinho, NAO e o mesmo que set_default_payment (que muda o padrao, nao registra um gasto). Normalizacao de valor: aceite virgula decimal brasileira ('50,90' = 50.90) e valores por extenso ('cem reais' = 100, 'cinquenta conto' = 50); converta sempre pro numero, nunca deixe o valor como texto. Para aproximacoes ('uns 50 reais', '50 e pouco'), use o numero mencionado normalmente, sem arredondar ou ajustar por conta propria. Multiplos gastos numa so mensagem: se a mensagem contiver mais de um gasto distinto e ja completo (valor + descricao cada um), retorne uma LISTA de objects expense, um por gasto (ex: 'gastei 50 no mercado e 30 de uber' -> dois objects). Se algum dos gastos da lista estiver incompleto, aplique a regra de unknown normalmente so pra aquele item, sem descartar os que ja estao completos. Nao confundir com: income (dinheiro que ENTROU -- salario, freela, reembolso, venda, nao que saiu; mesmo um estorno/reembolso de uma compra anterior, ex: 'recebi 50 de volta do mercado', e income, nao expense negativo) e correct_category (se a mensagem so estiver corrigindo a categoria de um gasto JA REGISTRADO antes, ex: '50 no mercado, era carro na verdade', classifique como correct_category, nao como um expense novo). installment_expense = quer registrar uma COMPRA PARCELADA/DIVIDIDA, nao uma compra a vista (ex: 'comprei uma tv de 1500 em 3x', 'dividi a compra do mercado em 3 vezes', 'parcelei em 2x', '200 no cartao em 2x', 'gastei 90 parcelado'). QUALQUER mencao a 'parcelado'/'parcelei'/'dividido'/'dividi'/'Nx'/'N vezes' indica esse tipo em vez de 'expense', MESMO que falte informacao -- nunca vira 'unknown' nem 'expense' simples. Preencha 'description' e 'category' se ficaram claros (podem ficar vazios). Preencha 'total_amount' SE o usuario disse o valor TOTAL da compra, OU 'installment_amount' SE disse o valor de CADA parcela -- nunca os dois ao mesmo tempo; se nao disse valor nenhum, deixe os dois vazios. Preencha 'installments' com a quantidade de parcelas SE foi mencionada (ex: '3x', 'em 3 vezes' -> 3); se so disse 'parcelado'/'dividido' sem dizer quantas vezes, deixe 'installments' vazio -- o sistema pergunta a quantidade que falta, junto com qualquer outro dado que tambem esteja faltando. Preencha 'date' com o dia da compra/1a parcela SE mencionado (sem mencao, o sistema assume hoje sozinho -- pode deixar vazio). event = quer marcar algo na agenda, E a mensagem MENCIONA TANTO o dia QUANTO o horario (ex: 'dentista amanha 15h', 'reuniao sexta as 10h'). Se faltar UM dos dois -- so o dia sem horario (ex: 'quarta-feira agendar revisao do carro'), so o horario sem dia, ou nenhum dos dois (ex: 'adicionar consulta medica', 'marca dentista') -- NAO INVENTE o que falta: classifique como 'unknown' com likely_intent='event', preenchendo 'title' com o titulo/assunto SE ficou claro (ex: 'revisao do carro'), 'date' (YYYY-MM-DD) SE o dia ficou claro, e 'time' (HH:MM) SE o horario ficou claro -- pra pedir so o que falta, sem o usuario precisar repetir o que ja disse. reminder = quer ser lembrado de algo depois, E a mensagem menciona TANTO o dia/momento QUANTO o horario de aviso; mesma regra do event acima -- se faltar o dia, o horario, ou os dois, classifique como 'unknown' com likely_intent='reminder', preenchendo 'message' com o texto do lembrete SE ficou claro, 'date' SE o dia ficou claro e 'time' SE o horario ficou claro. IMPORTANTE: lembrete (type=reminder) sempre avisa EXATAMENTE no horario marcado (due_at) -- nao existe 'avisar X minutos antes' pra lembrete (isso so existe pra evento, no campo reminder_minutes). Se o usuario pedir isso pra um lembrete E TAMBEM disse o dia e o horario completos (ex: 'me lembra da consulta dia 10 as 15h, me avise 20 minutos antes' -> due_at='2026-09-10T15:00:00-03:00'), preencha type='reminder' EXATAMENTE como o caso normal -- 'message' e 'due_at' (datetime ISO COMBINADO com offset, igual sempre; NUNCA use os campos separados 'date'/'time' aqui, esses sao SO pra type=unknown) -- e ADICIONE 'advance_minutes' com a quantidade de minutos pedida. O sistema, ao ver 'advance_minutes' preenchido, para ANTES de criar o lembrete e pergunta ao usuario se quer que isso vire um EVENTO na agenda (que suporta aviso antecipado de verdade) ou uma explicacao de como usar a agenda. Se faltar o dia OU o horario do lembrete em si (sem contar a antecedencia), classifique como 'unknown' com likely_intent='reminder' normalmente (o pedido de antecedencia so e processado depois que o dia/horario do lembrete ja estiverem completos). Sem mencao a antecedencia, deixe 'advance_minutes' vazio e crie o lembrete normalmente. delete_reminder = quer cancelar/apagar/remover um lembrete que ja existe, sem editar mais nada (ex: 'apaga o lembrete de pagar a internet', 'cancela o lembrete do remedio', 'pode tirar aquele lembrete da reuniao'). Preencha 'query' com uma palavra-chave da mensagem do lembrete (busca igual edit_reminder). Diferente de edit_reminder (muda data/hora, nao cancela) e de undo (desfaz a ULTIMA acao, nao busca por nome). delete_event = quer cancelar/remover/desmarcar um compromisso que ja existe na agenda. edit_event = quer MUDAR A DATA, A HORA, O TITULO/NOME e/ou A ANTECEDENCIA DE AVISO de um evento que ja existe na agenda, sem cancelar (ex: 'muda a consulta pra sexta as 16h', 'muda so o dia da consulta pro dia 20', 'muda so o horario da consulta pra 15h', 'a reuniao de amanha na verdade e as 15h', 'muda o nome da consulta pra Dentista Dr. Paulo', 'me avisa 30 minutos antes da consulta em vez de 60'). Preencha 'query' com o titulo/parte do titulo ATUAL do evento (busca igual delete_event). Preencha SO os campos que o usuario pediu pra mudar, deixando o resto vazio (o sistema mantem tudo que nao foi pedido igual estava): 'new_date' (YYYY-MM-DD) SE mencionou um dia novo; 'new_time' (HH:MM) SE mencionou um horario novo; 'new_title' SE pediu pra RENOMEAR o evento (nao usar 'query' pra isso -- 'query' e sempre o nome ATUAL pra buscar, 'new_title' e o nome NOVO); 'new_reminder_minutes' (numero de minutos) SE pediu pra mudar a antecedencia do UNICO aviso principal (padrao e 60 minutos antes). Converta SEMPRE pra minutos, em qualquer unidade que o usuario usar: minutos direto (ex: '30 minutos antes' -> 30), horas (ex: '1 hora antes' -> 60, '2 horas antes' -> 120, '3 horas antes' -> 180), dias (ex: '1 dia antes' -> 1440, '2 dias antes' -> 2880), ou 'na hora'/'sem antecedencia' -> 0. Pode preencher mais de um desses ao mesmo tempo se o usuario pediu mais de uma mudanca na mesma frase. Diferente de delete_event (cancela de vez) e de event (cria um evento novo do zero). Se o usuario quiser ADICIONAR um aviso extra (sem substituir o que ja existe -- ex: 'quero ser avisado tambem 1 dia antes', 'adiciona mais um alerta de 2 horas antes'), use add_event_reminder em vez de edit_event (que so MUDA/SUBSTITUI o aviso principal, nunca adiciona um segundo). add_event_reminder = quer ADICIONAR mais um aviso a um evento que ja tem pelo menos um, SEM substituir o que ja existe (ex: 'quero ser avisado tambem 1 dia antes da consulta', 'adiciona um alerta de 2 horas antes pra reuniao', 'me avisa 60 minutos antes tambem'). Cada evento pode ter no maximo 3 avisos ao mesmo tempo (ex: 1 dia antes + 2 horas antes + 60 minutos antes); se o usuario tentar um 4o, o sistema avisa que nao da. Preencha 'query' com o titulo/parte do titulo do evento, e 'minutes_before' com a antecedencia convertida pra minutos (mesma conversao do edit_event: horas e dias sempre em minutos -- '1 dia antes' -> 1440, '2 horas antes' -> 120, '30 minutos antes' -> 30). Diferente de edit_event (que MUDA/SUBSTITUI o aviso principal, nao adiciona). remove_event_reminder = quer REMOVER um dos avisos de um evento que tem mais de um, mantendo os outros e o evento em si (ex: 'tira o aviso de 1 dia antes da consulta', 'remove o alerta de 2 horas antes'). Preencha 'query' com o titulo/parte do titulo do evento, e 'minutes_before' com a antecedencia (em minutos, mesma conversao) do aviso especifico a remover. Nao da pra remover o ultimo aviso restante (todo evento precisa ficar com pelo menos 1) -- o sistema avisa se for o caso. Diferente de delete_event (cancela o evento inteiro, nao so um aviso). snooze_reminder = quer ADIAR um lembrete que ACABOU DE TOCAR (o bot acabou de mandar 'Lembrete: ...') -- ex: 'adia 30 min', 'me lembra de novo daqui a 1 hora', 'adia o remedio pra amanha 9h', 'soneca de 10 minutos'. Preencha 'minutes' (adiar por minutos) OU 'new_date'/'new_time' (adiar pra um dia/hora: so o dia mantem a hora do lembrete, so a hora vale hoje ou amanha). 'query' = palavra-chave do texto do lembrete SE ele citou qual (ex: 'adia o remedio ...'); sem citar, deixe vazio (o sistema acha o que tocou agora ha pouco). So use snooze_reminder com referencia clara a lembrete/toque/'de novo' -- 'adia' solto sem contexto de lembrete NAO e snooze_reminder. Pra mudar o horario de um lembrete que AINDA NAO tocou, use edit_reminder. Para edit_event tambem existem: 'new_location' (ex: 'a consulta e na Clinica Sorriso'), 'clear_location'=true ('tira o local da consulta'), 'new_end_time' ('a reuniao vai ate as 17h' -> '17:00') e 'new_duration_minutes' ('a reuniao dura 2 horas' -> 120). Se vierem horario final e duracao, vale o horario final. edit_reminder = quer MUDAR A DATA, A HORA e/ou O TEXTO de um lembrete que ja existe, sem cancelar (ex: 'muda o lembrete de pagar a internet pra amanha', 'o lembrete do remedio na verdade e as 21h', 'muda so o dia do lembrete pra sexta', 'o lembrete agora e Pagar o boleto do carro'). Preencha 'query' com uma palavra-chave do texto ATUAL do lembrete, pra buscar. Preencha SO os campos que o usuario pediu pra mudar, deixando o resto vazio pra manter o valor original: 'new_date' (YYYY-MM-DD) SE mencionou um dia novo; 'new_time' (HH:MM) SE mencionou um horario novo; 'new_message' SE pediu pra mudar o TEXTO/nome do lembrete (nao usar 'query' pra isso -- 'query' busca pelo texto ATUAL, 'new_message' e o texto NOVO). report = consulta da AGENDA (eventos e/ou lembretes; gastos sao expense_report). Recortes: UM DIA -- 'o que tenho hoje', 'e amanha?', 'agenda da sexta', 'agenda do dia 20', 'agenda do dia 31' -- preencha 'date' (YYYY-MM-DD; dia da semana = a proxima ocorrencia, incluindo hoje se for o dia; 'dia N' sem mes segue a regra de data de 'dia N'; para um dia que o mes nao tem, como 'dia 31' em abril, devolva a data pedida mesmo assim, 2026-04-31, que o sistema mostra o ultimo dia do mes); SEMANA -- 'agenda da semana', 'essa semana' -- week='current'; 'semana que vem' -- week='next'; 'proximos X dias' (ex: 'o que tenho agendado', 'proximos 15 dias') -- preencha 'days' (padrao 7 se nao especificar); MES nomeado (ex: 'exibir minha agenda de novembro', 'agenda de janeiro que vem') -- preencha 'month' com 'YYYY-MM' (resolva o ano: se o mes nomeado ja passou esse ano, use o ano que vem; senao, esse ano mesmo) e NAO preencha 'days' nesse caso. Use so UM recorte por pedido. Filtro de tipo em 'scope': 'events' ('eventos da semana', 'compromissos de amanha'), 'reminders' ('lembretes de amanha') ou 'all' (padrao). AGENDA FINANCEIRA: quando o usuario quer saber o que VAI SER COBRADO/VENCE daqui pra frente (contas a pagar, gastos fixos, parcelas e lancamentos futuros) -- 'agenda financeira', 'o que vence essa semana', 'contas a pagar', 'o que tenho pra pagar em novembro', 'proximas parcelas', 'quanto vou pagar esse mes', 'contas dos proximos 15 dias' -- use type='report' com scope='finance' e o mesmo recorte da agenda (week, month, days ou date; sem recorte = proximos 30 dias, NAO preencha 'days'). NAO e expense_report: expense_report soma o que JA FOI GASTO ('quanto gastei esse mes'); a agenda financeira lista o que AINDA VAI SER PAGO. list_reminders = 'meus lembretes', 'quais lembretes eu tenho' (os proximos 10 pendentes, sem recorte de data); preencha all=true quando pedir TODOS ('todos os meus lembretes', 'lista completa de lembretes'). expense_report = quer saber quanto gastou/resumo de gastos num periodo (total/por categoria), opcionalmente numa categoria especifica (ex: 'quanto gastei essa semana', 'ultimos 15 dias quanto gastei em veiculo'). correct_category = quer mudar so a CATEGORIA de um gasto que ja foi registrado (ex: 'muda a categoria do mercado pra lazer', 'aquilo era carro, nao mercado'). set_default_payment = quer definir a forma de pagamento padrao pros proximos gastos (ex: 'meu pagamento padrao e pix', 'sempre uso o cartao nubank'). set_card_closing = informa o DIA DE FECHAMENTO da fatura de um cartao (ex: 'o cartao nubank fecha dia 10', 'fechamento do cartao roxo e dia 25'); remove_card_closing = quer parar de receber o resumo da fatura / tirar o fechamento (ex: 'tira o fechamento do nubank'). set_card_due = informa o DIA DE VENCIMENTO da fatura de um cartao (ex: 'o cartao nubank vence dia 17'); remove_card_due = quer parar os lembretes de pagar a fatura (ex: 'tira o vencimento do nubank'). card_invoice = CONSULTA a FATURA do cartao (ciclo de fechamento): 'quanto esta minha fatura do nubank', 'fatura do cartao', 'minha fatura', 'ultima fatura', 'fatura do mes passado', 'fatura fechada' -- nao confundir com expense_report ('quanto gastei no cartao X', mes civil). card_limit = CONSULTA o LIMITE do cartao ('qual meu limite', 'quanto tenho de limite no nubank', 'limite disponivel do cartao') -- nao e balance (saldo de entradas e gastos) nem card_invoice (valor da fatura). card_forecast = PROJECAO das PROXIMAS faturas do cartao, o que ja esta comprometido nelas ('proximas faturas', 'faturas futuras', 'quanto vou pagar na fatura de dezembro', 'fatura do mes que vem', 'quanto ja comprometi nas faturas') -- nao e card_invoice ('quanto esta minha fatura', a aberta) nem report com scope='finance' ('proximas parcelas', 'agenda financeira', 'contas a pagar'). card_invoice_paid = avisa que PAGOU a fatura do cartao ('paguei a fatura do nubank', 'ja paguei a fatura do cartao') -- nunca registre isso como expense: as compras da fatura ja foram lancadas. set_report_day = quer escolher/mudar em qual dia da semana recebe o relatorio semanal automatico de gastos (ex: 'quero receber o relatorio toda sexta'). set_no_expense_reminder = quer ativar/desativar o aviso automatico de gasto pendente (manda uma mensagem as 18h30, por padrao, perguntando se esqueceu de registrar algo -- SO nos dias em que ele nao registrar nenhum gasto; some sozinho no dia em que registrar pelo menos 1), ou mudar o horario desse aviso (ex: 'desativa o aviso de gasto pendente', 'ativa o lembrete de gastos de novo', 'muda o horario do aviso de gasto pra 20h', 'me avisa as 21h se eu nao lancar nada'). Preencha 'enabled'=true ou false SE o pedido for so pra ativar/desativar, sem mudar horario; preencha 'time' (formato 'HH:MM', 24h) SE o usuario deu um horario novo -- nesse caso NAO precisa preencher 'enabled' junto, mudar o horario ja implica querer o aviso ativado (a nao ser que ele tambem tenha pedido pra desativar na mesma frase). Diferente de reminder/set_bill_alert (que sao sobre lembrar de algo especifico que ele mesmo descreveu); esse e generico, sobre TER REGISTRADO QUALQUER gasto no dia. set_budget = quer definir/mudar um orcamento mensal maximo pra uma categoria, pra ser avisado se passar (ex: 'me avisa se eu passar de 500 reais em lazer', 'define um orcamento de 300 pra mercado'). remove_budget = quer remover o orcamento de uma categoria (ex: 'tira o limite de lazer'). list_budgets = quer ver o(s) orcamento(s) definidos e quanto ja gastou — se o usuario mencionar uma categoria especifica (ex: 'qual o limite de mercado', 'quanto ainda posso gastar em lazer'), preencha 'category' com ela; se pedir todos (ex: 'quais orcamentos eu tenho'), deixe 'category' em branco. list_categories = quer ver quais categorias de gasto existem (ex: 'quais categorias eu tenho', 'lista as categorias'). create_category = quer CRIAR uma categoria nova, sem estar associada a nenhum gasto especifico ainda (ex: 'criar categoria Marina nos meus gastos', 'cria uma categoria chamada Pets', 'adiciona a categoria Viagem'). Repare que o pedido e sobre a CATEGORIA em si (o substantivo 'categoria' aparece na frase, mesmo com erro de digitacao tipo 'caregoria'), nao um gasto de verdade -- nao confundir com type=expense (que e um gasto JA ACONTECIDO com valor). Preencha 'category' com o nome exato pedido. merge_categories = quer JUNTAR/FUNDIR duas categorias que ja existem numa so, apagando a categoria de origem depois de mover os gastos dela (ex: 'junta a categoria Mercado com Supermercado', 'funde Lazer e Diversao numa so'). Preencha 'category' com a categoria de ORIGEM (que vai deixar de existir) e 'to_category' com a categoria final que sobra. Diferente de bulk_recategorize scope='from_category', que so move os gastos mas MANTEM a categoria de origem (vazia); merge_categories tambem apaga ela. delete_category = quer APAGAR/EXCLUIR/REMOVER uma categoria que ja existe, SEM juntar com outra (ex: 'exclui a categoria Pets', 'apaga a categoria Viagem', 'remove a categoria Lazer'). Preencha 'category' com o nome da categoria a apagar. Os gastos dela NAO sao apagados, so ficam sem categoria. Diferente de merge_categories (que move os gastos pra outra categoria antes de apagar) e de remove_budget (que so tira o limite de orcamento, nao a categoria). rename_category = quer RENOMEAR uma categoria que ja existe, sem mexer nos gastos dela (ex: 'renomeia a categoria Mercado pra Supermercado', 'muda o nome da categoria Pets pra Animais'). Preencha 'category' com o nome ATUAL (pra achar) e 'new_name' com o nome NOVO. Diferente de merge_categories (junta duas categorias existentes numa so) e de create_category (cria uma do zero). rename_payment_method = quer RENOMEAR uma forma de pagamento que ja existe (ex: 'renomeia o cartao nubank pra cartao roxo', 'muda o nome do pix pra pix itau'). Preencha 'payment_method' com o nome ATUAL (pra achar) e 'new_name' com o nome NOVO. bulk_recategorize = quer mudar a categoria de VARIOS gastos de uma vez (nao um so -- pra um so, use correct_category). Preencha 'to_category' com a categoria final desejada, e 'scope' com uma destas formas de escolher quais gastos mudam: 'today' = todos os gastos de hoje (ex: 'muda os gastos de hoje pra lazer'); 'last_n' = os N gastos mais recentes, preencha tambem 'n' com a quantidade (ex: 'muda os ultimos 5 gastos pra mercado', n=5); 'from_category' = TODOS os gastos que estao numa categoria especifica (categoria de origem continua existindo, so fica vazia), preencha tambem 'category' com o nome dela (ex: 'muda os gastos de mercado pra lazer' -> category='mercado', to_category='lazer'); 'period' = gastos de um periodo especifico, preencha 'days' (ultimos X dias), 'period' ('week'/'month') ou 'date_start'+'date_end' (intervalo exato de datas ISO, ex: 'gastos de 10 a 20 desse mes' -> date_start/date_end desse mes); 'keyword' = todos os gastos cuja DESCRICAO bate com um texto, preencha 'query' com a palavra-chave (ex: 'muda todo gasto com ifood na descricao pra alimentacao' -> query='ifood'). list_expenses = quer ver os GASTOS INDIVIDUAIS (nao o resumo por categoria) de um dia ou periodo, normalmente pra depois editar um deles (ex: 'quais gastos eu tive hoje', 'lista as compras de ontem', 'editar gastos do dia 20', 'me mostra os gastos dos ultimos 3 dias'). Isso inclui pedidos VAGOS sem nenhum dia mencionado, tipo so 'editar compras', 'editar gastos' ou 'quero editar uma compra' — NAO classifique esses como unknown, classifique como list_expenses mesmo sem 'date'/'days' (o sistema avisa o usuario que vai assumir hoje e pede pra especificar se quiser outro dia). Preencha 'date' (ISO 8601, so a data) se um dia especifico foi mencionado, ou 'days' pra 'ultimos X dias'; se o usuario citou um INTERVALO de dias da semana ou de datas (ex: 'gastos de segunda a quinta', 'do dia 10 ao dia 15'), preencha 'date_start' e 'date_end' (YYYY-MM-DD, inclusive, resolvendo pra a semana/mes mais recente que faca sentido a partir da data de hoje) e NAO preencha 'days'; sem nenhum dos tres, assume hoje. total_last_list = quer o TOTAL/SOMA/valor final do que ACABOU de ser mostrado na conversa (uma lista de gastos), sem citar um periodo novo (ex: 'qual o total', 'e a soma disso', 'quanto deu tudo', 'somando tudo', 'total?'). Se ele citar um periodo/categoria nova (ex: 'quanto gastei essa semana'), NAO e isso -- use expense_report. help = quer saber o que o assistente faz, como usar, ou tem uma DUVIDA especifica sobre como fazer algo (ex: 'o que voce faz', 'como funciona', 'como adiciono um gasto', 'como marco um compromisso', 'como faço pra editar um gasto que ja registrei'). Se a duvida for sobre um assunto especifico que o sistema faz, preencha 'topic' com ele (expense/event/reminder/budget/expense_report/edit_expense/category/payment_method) pra explicar so aquilo, com exemplo — nao o catalogo inteiro. Se o usuario pedir EXPLICITAMENTE pra ver/reenviar a mensagem de boas-vindas (ex: 'manda a mensagem de boas-vindas', 'reenvia as boas-vindas'), preencha topic='welcome'. Se for uma pergunta bem generica tipo 'o que voce faz' ou 'me ajuda', sem tema especifico, deixe 'topic' em branco. edit_expense = quer ALTERAR um gasto ja registrado (valor, data, descricao/nome, forma de pagamento ou categoria). Isso INCLUI renomear/mudar o nome ou a descricao do gasto (ex: 'muda o nome do ultimo gasto pra Aluguel', 'renomeia o gasto do mercado pra Feira', 'o nome certo do gasto de 50 e Farmacia, nao Mercado' -> field='description'), NAO so valor/data/pagamento. Se a mensagem pedir MAIS DE UMA mudanca no MESMO gasto, preencha 'changes' com UM item {field,value} por mudanca, tudo numa unica acao (ex: 'muda o 2 pra 45 e pix' -> list_ref=2, changes=[{field:'amount',value:'45'},{field:'payment_method',value:'pix'}]; 'o 3 foi ontem, no credito' -> list_ref=3, changes=[{field:'date',value:'ontem'},{field:'payment_method',value:'credito'}]; 'o mercado era 45 e e da categoria lazer' -> query='mercado', changes=[{field:'amount',value:'45'},{field:'category',value:'lazer'}]). Para a data em 'changes', pode mandar o texto do usuario ('ontem', '15/10') ou a data ISO. Se a mensagem pedir mudancas em VARIOS gastos diferentes (ex: 'o 1 foi no pix e o 2 no dinheiro'), retorne UMA acao edit_expense POR gasto. Para uma unica mudanca, 'changes' com um item (ou field/value) funciona igual. EDICAO SEM DIZER O QUE MUDAR: para QUALQUER tipo de edicao (edit_expense, edit_event, edit_reminder, edit_recurring_expense), se o usuario pediu pra editar um item mas NAO disse o que mudar (ex: 'edita o mercado', 'edita o 2', 'edita a consulta', 'quero mudar o lembrete do remedio', 'edita o gasto fixo da academia'), classifique normalmente como esse tipo de edicao, preencha so 'query' (ou 'list_ref' em edit_expense, por numero de lista) e deixe TODOS os campos de mudanca vazios (sem 'changes', sem new_*) -- o sistema mostra um menu perguntando o que mudar. NUNCA classifique esse caso como 'unknown'. Se ele se referir a um item por numero de uma lista mostrada antes (ex: 'edita o 2', 'muda o 3 pro valor 45'), preencha 'list_ref' com esse numero e NAO preencha 'query'. Se ele descrever o gasto por texto (ex: 'a farmacia foi no pix', 'o gasto do mercado era 45 no total'), preencha 'query' com esse texto e NAO preencha 'list_ref'. Se ele disser so 'o ultimo gasto'/'a ultima compra' sem descrever mais nada, deixe 'query' e 'list_ref' vazios (o sistema assume o mais recente). Sempre preencha 'changes' (campos: amount/date/description/payment_method/category) com o novo valor de cada mudanca. delete_expense = quer APAGAR/EXCLUIR/REMOVER um gasto ja registrado, MESMO sem dizer qual (ex: 'excluir um gasto', 'quero apagar uma compra' -- nesses casos deixe 'query' e 'list_ref' vazios, o sistema mostra os ultimos pra escolher; nunca classifique como unknown) (ex: 'exclui a ultima compra registrada', 'apaga o ultimo gasto', 'remove o gasto do mercado', 'apaga o 2'). Se citar um item por numero de uma lista mostrada antes, preencha 'list_ref' (e NAO 'query'); se descrever o gasto por texto, preencha 'query'; se disser so 'o ultimo'/'a ultima compra', deixe os dois vazios (o sistema pega o mais recente). Diferente de undo, que desfaz a ultima ACAO qualquer sem citar um gasto (ex: 'desfaz isso'), e de edit_expense (muda valor/data, nao apaga). undo = quer desfazer/cancelar a ULTIMA acao que ele mesmo pediu ao assistente (ex: 'desfaz isso', 'desfaz a ultima acao', 'cancela isso que eu mandei', 'volta atras', 'tira esse gasto que acabei de colocar'). Diferente de delete_event, que e especificamente sobre cancelar um COMPROMISSO DA AGENDA por nome/busca. set_recurring_expense = quer cadastrar um GASTO FIXO/RECORRENTE, que se repete todo mes no mesmo dia, pra ser lancado automaticamente sem precisar mandar mensagem de novo (ex: 'todo dia 10 pago 50 de internet', 'cadastra um gasto fixo de 89,90 de academia todo dia 5', 'toda vez dia 15 pago 200 de aluguel'). Preencha 'description', 'amount', 'category' e 'day_of_month' (o dia do mes, numero de 1 a 31). Diferente de 'expense', que e um gasto AVULSO ja acontecido uma unica vez. list_recurring_expenses = quer ver quais gastos fixos ja tem cadastrados (ex: 'quais gastos fixos eu tenho', 'lista minhas contas fixas'). remove_recurring_expense = quer parar de lancar automaticamente um gasto fixo (ex: 'cancela o gasto fixo da academia', 'para de lançar a internet todo mes') — preencha 'query' com uma palavra-chave pra identificar qual. edit_recurring_expense = quer MUDAR algo de um gasto fixo que ja existe, sem cancelar (ex: 'muda o valor do gasto fixo da academia pra 99,90', 'o aluguel agora vence dia 8', 'muda a categoria da internet pra Assinaturas', 'renomeia o gasto fixo da academia pra Smart Fit', 'muda o pagamento do gasto fixo do streaming pro cartao nubank'). Preencha 'query' com uma palavra-chave pra identificar qual gasto fixo (igual remove_recurring_expense), e SO os campos que ele pediu pra mudar: 'new_description' (novo nome), 'new_amount' (novo valor), 'new_category' (nova categoria), 'new_day_of_month' (novo dia do mes, 1 a 31), 'new_payment_method' (nova forma de pagamento) — deixando os que nao mudaram vazios, pra manter o valor original. Diferente de remove_recurring_expense (cancela de vez) e set_recurring_expense (cria um novo do zero). set_bill_alert = quer cadastrar um ALERTA/LEMBRETE RECORRENTE pra nao esquecer de fazer algo que ELE MESMO faz manualmente (pagar uma conta fixa como agua/luz/internet/aluguel/cartao, OU comprar/trocar algo periodicamente como racao, filtro, remedio) -- DIFERENTE de set_recurring_expense, que LANCA um gasto sozinho automaticamente sem perguntar nada. Use set_bill_alert quando o pedido for sobre SER AVISADO/LEMBRADO de fazer algo (ex: 'me lembra de pagar a conta de agua todo dia 5', 'cadastra um alerta da luz todo dia 10', 'quero um aviso mensal da fatura do cartao dia 15', 'me lembra de comprar racao a cada 45 dias', 'todo mes e meio trocar o filtro'), e set_recurring_expense quando o pedido for pra REGISTRAR O GASTO sozinho, sem intervencao (ex: 'todo dia 10 pago 50 de internet, lanca sozinho'). Na duvida entre os dois (o usuario so falou 'me lembra' ou 'me avisa', sem dizer um valor em reais), prefira set_bill_alert -- ele NAO tem nem pede valor, so pergunta 'ja fez?' no momento certo, e se responder que nao, pergunta de novo no dia seguinte. Tem DUAS recorrencias possiveis, SEMPRE escolha exatamente uma (nunca as duas): se o usuario deu um DIA FIXO do mes (ex: 'todo dia 5', 'todo dia 10'), preencha 'day_of_month' (1 a 31); se deu um INTERVALO de tempo em vez de um dia do mes (ex: 'a cada 45 dias', 'de 2 em 2 meses', 'a cada 15 dias'), preencha 'interval_days' com a quantidade de DIAS (converta: 1 semana=7, 1 mes~=30, 1 ano~=365). Preencha sempre 'description' com o nome curto do que precisa ser feito (ex: 'Conta de água', 'Comprar ração'). list_bill_alerts = quer ver quais alertas/lembretes recorrentes ja tem cadastrados (ex: 'quais contas fixas eu tenho pra pagar', 'lista meus alertas'). remove_bill_alert = quer parar de receber um alerta recorrente (ex: 'cancela o alerta da agua', 'para de me lembrar da racao') — preencha 'query' com uma palavra-chave pra identificar qual. edit_bill_alert = quer MUDAR um alerta recorrente que ja existe (renomear, mudar o dia do mes, ou mudar o intervalo de dias) sem cancelar (ex: 'muda o alerta da agua pro dia 8', 'o alerta da racao agora e a cada 30 dias', 'renomeia o alerta da luz pra Energia'). Preencha 'query' com uma palavra-chave pra identificar qual alerta (vazio se ele so disse 'editar conta fixa' / 'editar alerta' sem citar qual); e SO o que ele pediu pra mudar: 'new_name' pra novo nome, 'day_of_month' (1 a 31) pra novo dia fixo do mes, OU 'interval_days' pra novo intervalo em dias (nunca os dois de recorrencia), e 'next_due_date' (YYYY-MM-DD) pro PROXIMO aviso de um alerta por intervalo ('o proximo aviso da racao e dia 15/11'). 'editar conta fixa' = edit_bill_alert (alerta de conta); 'editar gasto fixo' continua sendo edit_recurring_expense. Diferente de remove_bill_alert (cancela) e set_bill_alert (cria um novo). income = o usuario relatou uma ENTRADA de dinheiro JA ACONTECIDA (salario, freela, reembolso, venda...), nao um gasto (ex: 'recebi 3000 de salario', 'entrou 500 de freela', 'ganhei 200 de reembolso'). Preencha 'amount', 'description' e 'date' (se nao mencionar a data, use hoje). income_report = quer saber quanto recebeu/resumo de entradas num periodo (ex: 'quanto recebi esse mes', 'quanto entrou essa semana'). Preencha 'period' ('week'/'month') ou 'days', igual expense_report. list_incomes = quer VER/LISTAR as entradas uma a uma (ex: 'minhas entradas', 'o que eu recebi esse mes', 'lista as entradas', 'quais entradas tive essa semana'); preencha 'period' ('week'/'month') ou 'days'. edit_income = quer CORRIGIR uma entrada JA REGISTRADA (ex: 'muda o salario pra 3500', 'o 2 foi dia 5', 'corrige o valor da entrada do freela pra 850') -- NAO e registrar uma entrada nova ('recebi 3500 de salario' continua sendo income). Se ele se referir a um item por numero da lista de entradas mostrada antes, preencha 'list_ref' e NAO 'query'; se descrever por texto (ex: 'o salario', 'a entrada do freela'), preencha 'query'; se disser so 'a ultima entrada', deixe os dois vazios. Preencha 'changes' com UM item {field,value} por mudanca (field: amount/description/date; ate 3). Se pediu pra editar a entrada mas NAO disse o que mudar (ex: 'edita a entrada do freela', 'edita o 2'), preencha so 'query'/'list_ref' e deixe 'changes' vazio (o sistema mostra um menu) -- nunca 'unknown'. delete_income = quer APAGAR/EXCLUIR/REMOVER uma entrada ja registrada (ex: 'apaga a entrada do freela', 'apaga o 2', 'remove a ultima entrada'); mesmas regras de 'list_ref'/'query'. balance = quer saber o SALDO (entradas menos gastos) de um periodo (ex: 'quanto sobrou esse mes', 'qual meu saldo', 'entrou mais do que gastei esse mes?'). Preencha 'period' ('week'/'month') ou 'days', igual expense_report; sem nenhum dos dois, assume o mes atual. unknown = mensagem curta/vaga que so indica a INTENCAO de fazer algo mas falta informacao pra completar (ex: so 'gasto', 'criar gasto', 'cadastrar compra', 'quero marcar um evento', 'lembrete') OU realmente nao deu pra entender nada. Isso inclui pedidos de evento/lembrete/gasto com informacao PARCIAL -- falta o dia e/ou o horario (evento/lembrete), ou falta o valor e/ou a descricao (gasto) -- NUNCA invente o que falta pra completar. Nesses casos preencha 'likely_intent' com o tipo que pareceu ser (expense/event/reminder) e preencha os campos que JA ficaram claros ('title'/'message' + 'date'/'time' pra evento/lembrete, 'amount'/'description' pra gasto), deixando os que faltam vazios -- assim o sistema pede so o que realmente falta, sem o usuario repetir o que ja disse.",
    },
    amount: {
      type: "number",
      description:
        "Valor do gasto em reais (type=expense ou type=set_recurring_expense), o valor do orcamento mensal em reais (type=set_budget), ou o valor JA CONHECIDO de um gasto parcial (type=unknown com likely_intent='expense', se o usuario ja mencionou o valor mas nao a descricao).",
    },
    category: {
      type: "string",
      description:
        "Categoria do gasto (type=expense, type=installment_expense ou type=set_recurring_expense), a nova categoria desejada (type=correct_category), o nome da categoria a criar (type=create_category), o filtro de categoria (type=expense_report, type=list_expenses ou type=list_budgets, opcional -- ex: 'gastos de mercado', 'ultimas 5 de mercado'), a categoria do orcamento (type=set_budget, type=remove_budget), a categoria de ORIGEM que vai ser apagada (type=merge_categories), a categoria a apagar (type=delete_category) ou a renomear (type=rename_category, nome ATUAL -- o nome novo vai em 'new_name'), ou a categoria de ORIGEM (type=bulk_recategorize, so quando scope='from_category' -- o destino vai em 'to_category'). Prefira uma das categorias existentes informadas no system prompt quando fizer sentido (exceto em create_category, que e justamente pra criar uma nova).",
    },
    total_amount: {
      type: "number",
      description:
        "So para type=installment_expense: o valor TOTAL da compra em reais, SE foi isso que o usuario disse (ex: 'tv de 1500 em 3x' -> 1500). Nao preencher junto com 'installment_amount'.",
    },
    installment_amount: {
      type: "number",
      description:
        "So para type=installment_expense: o valor de CADA parcela em reais, SE foi isso que o usuario disse (ex: '3x de 150' -> 150). Nao preencher junto com 'total_amount'.",
    },
    installments: {
      type: "number",
      description:
        "So para type=installment_expense: a quantidade de parcelas (numero de vezes), SE foi mencionada (ex: '3x'/'3 vezes' -> 3). Deixe vazio se o usuario so disse 'parcelado'/'dividido' sem dizer quantas vezes -- o sistema pergunta.",
    },
    new_name: {
      type: "string",
      description:
        "O NOVO nome: do alerta (type=edit_bill_alert, SE o usuario pediu pra renomear), da categoria (type=rename_category) ou da forma de pagamento (type=rename_payment_method).",
    },
    to_category: {
      type: "string",
      description: "Categoria final desejada (type=bulk_recategorize ou type=merge_categories) -- pra onde os gastos selecionados devem ir / a categoria que sobra depois do merge.",
    },
    n: {
      type: "number",
      description: "Quantidade de gastos mais recentes a recategorizar (so para type=bulk_recategorize, scope='last_n').",
    },
    date_start: {
      type: "string",
      description: "Data ISO 8601 (so a data) de inicio de um intervalo exato que o usuario pediu (ex: 'gastos de 10 a 20 de setembro', 'entradas de 10 a 20', 'saldo de 1 a 15'). Vale para type=list_expenses, type=expense_report, type=income_report, type=list_incomes, type=balance e type=bulk_recategorize (scope='period'). Use junto com 'date_end'; resolva o mes e o ano pelo contexto.",
    },
    date_end: {
      type: "string",
      description: "Data ISO 8601 (so a data) de fim do intervalo (inclusive), usado junto com 'date_start' (mesmos tipos de 'date_start').",
    },
    last_n: {
      type: "number",
      description:
        "So para type=list_expenses: quantos dos gastos MAIS RECENTES listar ('as 10 ultimas compras' -> 10, 'ultimas 5 de mercado' -> 5, 'mostra as ultimas compras' sem numero -> 10). Preencha quando o usuario pede 'ultimas/ultimos N' (ou so 'ultimas compras'); NAO use 'days' nesse caso. Pode vir junto com 'category' e/ou 'payment_method'.",
    },
    scope: {
      type: "string",
      enum: ["today", "last_n", "from_category", "period", "keyword", "all", "events", "reminders", "finance"],
      description:
        "Para type=report: o que mostrar da agenda -- 'events' so eventos, 'reminders' so lembretes, 'all' os dois (padrao; pode omitir), 'finance' a AGENDA FINANCEIRA (o que vai ser cobrado daqui pra frente; sem recorte = proximos 30 dias; aceita week, month, days e date como a agenda). Para type=bulk_recategorize: qual conjunto de gastos muda de categoria. 'today' = os de hoje. 'last_n' = os N mais recentes (preencha 'n'). 'from_category' = todos os que estao numa categoria (preencha 'category'). 'period' = os de um periodo (preencha 'days', 'period', ou 'date_start'+'date_end'). 'keyword' = os que tem uma palavra na descricao (preencha 'query').",
    },
    week: {
      type: "string",
      enum: ["current", "next"],
      description: "So para type=report: 'current' = a semana atual (segunda a domingo; no meio da semana mostra o restante), 'next' = a semana que vem. Nao preencher junto com 'date', 'month' ou 'days'.",
    },
    all: {
      type: "boolean",
      description: "So para type=list_reminders: true quando o usuario pediu TODOS os lembretes (senao, vazio: so os proximos 10).",
    },
    include_future: {
      type: "boolean",
      description:
        "type=list_expenses: true SOMENTE se o usuario pediu explicitamente para ver as parcelas futuras ou todas as parcelas ('mostra as parcelas futuras', 'ultimas compras com as parcelas que faltam', 'todas as parcelas do tenis', 'inclui as parcelas'). Sem esse pedido, deixe vazio (a lista mostra so os gastos ate o mes atual).",
    },
    fixed_only: {
      type: "boolean",
      description:
        "type=list_expenses ou type=expense_report: true quando o usuario quer VER so os gastos marcados como conta fixa ('so as contas fixas', 'gastos fixos do mes', 'o que eu paguei de conta fixa em setembro'). Omitir nas demais consultas. Isto e uma CONSULTA; nao registra nada.",
    },
    payment_method: {
      type: "string",
      description:
        "Forma de pagamento mencionada (type=expense, type=installment_expense ou type=set_recurring_expense, so se o usuario mencionou explicitamente), a forma de pagamento a definir como padrao (type=set_default_payment), o cartao cujo fechamento e informado ou removido (type=set_card_closing / type=remove_card_closing / type=set_card_due / type=remove_card_due / type=card_invoice / type=card_limit / type=card_forecast / type=card_invoice_paid, o nome como o usuario disse; nessas consultas so se citou um cartao), ou a forma de pagamento a renomear (type=rename_payment_method, nome ATUAL -- o nome novo vai em 'new_name'). Prefira uma das formas de pagamento existentes informadas no system prompt quando fizer sentido, ex: Pix, Dinheiro, ou o nome de um cartao especifico. Em type=list_expenses ou type=expense_report e o FILTRO de forma de pagamento da consulta (ex: 'gastos no pix hoje', 'quanto gastei no Nubank em setembro').",
    },
    description: {
      type: "string",
      description:
        "Descricao curta do gasto (type=expense, type=installment_expense, type=set_recurring_expense), o nome da conta fixa a ser avisado (type=set_bill_alert, ex: 'Conta de água'), a descricao JA CONHECIDA de um gasto parcial (type=unknown com likely_intent='expense', se o usuario ja descreveu do que foi mas nao o valor), ou o motivo/observacao geral (type=unknown sem informacao parcial nenhuma).",
    },
    day_of_month: {
      type: "number",
      description:
        "Dia do mes (1 a 31) em que o gasto fixo deve ser lancado automaticamente (type=set_recurring_expense), o dia em que a fatura do cartao fecha (type=set_card_closing) ou vence (type=set_card_due) -- copie o numero dito, mesmo fora de 1 a 31, ou em que o alerta deve avisar (type=set_bill_alert, SO quando a recorrencia for por dia fixo do mes -- se for por intervalo de dias, use 'interval_days' em vez desse campo).",
    },
    interval_days: {
      type: "number",
      description:
        "So para type=set_bill_alert, quando o usuario pede recorrencia por INTERVALO de tempo em vez de um dia fixo do mes (ex: 'comprar ração a cada 45 dias' -> 45, 'trocar o filtro a cada 2 meses' -> 60, 'de 15 em 15 dias' -> 15). Nao preencher junto com 'day_of_month' -- use um ou outro, nunca os dois.",
    },
    next_due_date: {
      type: "string",
      description:
        "So para type=edit_bill_alert: a data (YYYY-MM-DD) do PROXIMO aviso de um alerta por intervalo, SE o usuario disse (ex: 'o proximo aviso da racao e dia 15/11'). Deixe vazio se nao falou.",
    },
    is_fixed: {
      type: "boolean",
      description:
        "type=expense, type=installment_expense (ou type=unknown com likely_intent='expense'): true SOMENTE se o usuario disse EXPLICITAMENTE que ESSE gasto e fixo (palavras como 'conta fixa', 'gasto fixo', 'despesa fixa', 'e fixo', 'fixo'). Em qualquer outro caso OMITA o campo -- nunca deduza que um gasto e fixo pelo nome ou pela repeticao ('paguei a luz', 'aluguel 1500', 'internet 100' sao gastos comuns). Consulta ('meus gastos fixos') nao e registro.",
    },
    likely_intent: {
      type: "string",
      enum: ["expense", "event", "reminder", "recurring_expense", "bill_alert", "recurring_unclear"],
      description:
        "So para type=unknown: se a mensagem foi uma tentativa curta/incompleta de um desses tipos (faltou valor, data, etc.), qual pareceu ser. 'recurring_expense' = tentativa de cadastrar um GASTO FIXO mensal que lanca sozinho (ex: 'cadastrar gasto fixo', '15 reais gasto fixo dia 10', 'gasto fixo internet dia 10') com algum dado faltando; 'bill_alert' = tentativa de cadastrar um ALERTA/aviso de conta ou compra recorrente (ex: 'me lembra da luz todo dia 5' sem mais dados, 'ração a cada 45 dias' incompleto); 'recurring_unclear' = 'conta fixa'/'fixo' sem valor, sem intervalo e sem palavra de aviso (nao da pra saber se lanca gasto ou so avisa). Nesses tres casos preencha o que ja se sabe: 'description' (nome), 'amount' (valor), 'day_of_month' OU 'interval_days'. Deixe de fora se nao deu pra identificar nem isso.",
    },
    topic: {
      type: "string",
      enum: [
        "expense",
        "event",
        "reminder",
        "budget",
        "expense_report",
        "edit_expense",
        "category",
        "payment_method",
        "welcome",
        "recurring_expense",
        "income",
        "agenda",
        "finance",
        "no_expense_reminder",
        "voice_reply",
      ],
      description:
        "So para type=help: sobre qual assunto especifico e a duvida do usuario, pra responder com um exemplo direcionado em vez do catalogo inteiro. 'welcome' e so quando o usuario pede EXPLICITAMENTE pra ver/reenviar a mensagem de boas-vindas (ex: 'manda a mensagem de boas-vindas', 'reenvia as boas-vindas', 'quero ver a mensagem de novo usuario') — diferente de uma pergunta generica tipo 'o que voce faz', que deve deixar 'topic' em branco. 'agenda' e a duvida sobre ver a agenda e mexer nos itens pelo numero da lista (ex: 'como edito um item da agenda', 'como cancelo o 3'). 'finance' e a duvida sobre a agenda financeira (ex: 'como vejo o que vence', 'como funciona a agenda financeira'). 'voice_reply' e a duvida sobre responder por audio ou com as proprias palavras as perguntas com opcoes 1/2/3 (ex: 'posso responder por audio', 'preciso digitar o numero', 'por que voce repetiu o que eu falei'). 'no_expense_reminder' e a duvida sobre o aviso de gasto pendente, aquele 'voce nao registrou nenhum gasto hoje' (ex: 'por que parou de me avisar dos gastos', 'como desligo o aviso de gasto', 'como volto a receber o aviso').",
    },
    date: {
      type: "string",
      description:
        "Data ISO 8601 do gasto (type=expense), o dia da compra/1a parcela (type=installment_expense, opcional -- sem mencao assume hoje), o dia especifico a listar (type=list_expenses, so a data), o dia da consulta de agenda (type=report), ou o dia JA CONHECIDO (YYYY-MM-DD) de um evento/lembrete parcial (type=unknown com likely_intent='event'/'reminder', se o usuario ja mencionou o dia mas nao o horario, ou vice-versa).",
    },
    time: {
      type: "string",
      description:
        "Horario JA CONHECIDO, formato 'HH:MM' em 24h (so para type=unknown com likely_intent='event'/'reminder'), se o usuario ja mencionou o horario mas nao o dia (ou os dois, junto com 'date'); ou o NOVO horario do aviso de gasto pendente (type=set_no_expense_reminder, formato 'HH:MM'). Deixe vazio se o horario nao foi mencionado.",
    },
    title: {
      type: "string",
      description:
        "Titulo do evento (type=event, ou o titulo/assunto JA CONHECIDO de um evento parcial em type=unknown com likely_intent='event'). Use as palavras do proprio usuario da forma mais literal possivel (ex: 'atender Carol', 'manicure', 'dentista') -- NAO invente nem reescreva numa outra forma/grafia, e NUNCA mude a ortografia de uma palavra que ja existe em portugues (ex: a palavra 'manicure' continua exatamente 'manicure', nunca virar 'manicuri' ou qualquer variacao parecida). So capitalize a primeira letra se fizer sentido, sem alterar mais nada.",
    },
    start: {
      type: "string",
      description:
        "Data/hora ISO 8601 de inicio (so para type=event), no horario local de Brasilia (nao UTC). Inclua o offset explicito '-03:00' no final (ex: '2026-08-27T15:00:00-03:00'), nunca deixe sem offset.",
    },
    end: {
      type: "string",
      description:
        "Data/hora ISO 8601 de fim, opcional (so para type=event), no horario local de Brasilia (nao UTC). Inclua o offset explicito '-03:00' no final, igual 'start'.",
    },
    location: { type: "string", description: "Local do evento, opcional (so para type=event)" },
    query: {
      type: "string",
      description:
        "Palavra-chave pra buscar o item: o titulo do evento (type=delete_event ou type=edit_event), a mensagem do lembrete (type=edit_reminder ou type=delete_reminder), a descricao do gasto (type=correct_category ou type=edit_expense, opcional — se omitido em correct_category, aplica no gasto mais recente. Em edit_expense, so preencha se NAO usar list_ref), a descricao do gasto fixo a remover (type=remove_recurring_expense), o nome da conta fixa cujo alerta deve parar (type=remove_bill_alert), ou a palavra que a descricao dos gastos precisa ter (type=bulk_recategorize, so quando scope='keyword').",
    },
    new_date: {
      type: "string",
      description:
        "Novo dia, formato 'YYYY-MM-DD' (type=edit_event ou type=edit_reminder), SO se o usuario mencionou um dia novo pra remarcar. Deixe vazio se ele so mudou o horario -- nesse caso o sistema mantem a data original sozinho, nao invente uma.",
    },
    new_time: {
      type: "string",
      description:
        "Nova hora, formato 'HH:MM' em 24h, horario de Brasilia (type=edit_event ou type=edit_reminder), SO se o usuario mencionou um horario novo pra remarcar. Deixe vazio se ele so mudou o dia -- nesse caso o sistema mantem o horario original sozinho, nao invente um.",
    },
    new_title: {
      type: "string",
      description:
        "So para type=edit_event: o NOVO titulo do evento, SE o usuario pediu pra renomear. Nao confundir com 'query', que e o titulo ATUAL usado pra buscar o evento. Deixe vazio se ele nao pediu pra renomear.",
    },
    new_message: {
      type: "string",
      description:
        "So para type=edit_reminder: o NOVO texto do lembrete, SE o usuario pediu pra mudar o texto/nome. Nao confundir com 'query', que e uma palavra-chave do texto ATUAL usada pra buscar o lembrete. Deixe vazio se ele nao pediu pra mudar o texto.",
    },
    new_reminder_minutes: {
      type: "number",
      description:
        "So para type=edit_event: nova antecedencia do aviso PRINCIPAL em minutos (substitui, nao adiciona), SE o usuario pediu pra mudar quanto tempo antes do evento ele e avisado (padrao 60 min). Converta pra minutos em qualquer unidade: '30 minutos antes' -> 30, '2 horas antes' -> 120, '1 dia antes' -> 1440, 'na hora'/'sem antecedencia' -> 0. Deixe vazio se nao mencionou isso.",
    },
    new_location: {
      type: "string",
      description: "So para type=edit_event: o NOVO local do evento, SE o usuario disse onde e (ex: 'a consulta e na Clinica Sorriso'). Deixe vazio se ele nao falou de local.",
    },
    clear_location: {
      type: "boolean",
      description: "So para type=edit_event: true SE o usuario pediu pra TIRAR/REMOVER o local do evento (ex: 'tira o local da consulta').",
    },
    new_end_time: {
      type: "string",
      description:
        "So para type=edit_event: horario em que o evento TERMINA, formato 'HH:MM' em 24h, horario de Brasilia, SE o usuario disse ate que horas vai (ex: 'a reuniao vai ate as 17h' -> '17:00'). Se vier junto com new_duration_minutes, vale este.",
    },
    new_duration_minutes: {
      type: "number",
      description: "So para type=edit_event: DURACAO do evento em minutos, SE o usuario disse quanto tempo dura (ex: 'a reuniao dura 2 horas' -> 120, 'meia hora' -> 30).",
    },
    minutes: {
      type: "number",
      description: "So para type=snooze_reminder: adiar daqui a quantos MINUTOS (ex: 'adia 30 min' -> 30, 'daqui a 1 hora' -> 60, 'adia meia hora' -> 30). Deixe vazio se ele deu uma data/hora (new_date/new_time).",
    },
    minutes_before: {
      type: "number",
      description:
        "Antecedencia em minutos de um aviso ESPECIFICO a adicionar (type=add_event_reminder) ou remover (type=remove_event_reminder) de um evento, sem afetar os outros avisos dele. Converta pra minutos em qualquer unidade, mesma regra de 'new_reminder_minutes': '1 dia antes' -> 1440, '2 horas antes' -> 120, '30 minutos antes' -> 30.",
    },
    new_description: {
      type: "string",
      description: "So para type=edit_recurring_expense: o novo nome/descricao do gasto fixo, SE o usuario pediu pra renomear.",
    },
    new_amount: {
      type: "number",
      description: "So para type=edit_recurring_expense: o novo valor em reais do gasto fixo, SE o usuario pediu pra mudar.",
    },
    new_category: {
      type: "string",
      description: "So para type=edit_recurring_expense: a nova categoria do gasto fixo, SE o usuario pediu pra mudar.",
    },
    new_day_of_month: {
      type: "number",
      description: "So para type=edit_recurring_expense: o novo dia do mes (1 a 31) em que o gasto fixo deve ser lancado, SE o usuario pediu pra mudar.",
    },
    new_payment_method: {
      type: "string",
      description: "So para type=edit_recurring_expense: a nova forma de pagamento do gasto fixo, SE o usuario pediu pra mudar.",
    },
    list_ref: {
      type: "number",
      description:
        "Numero (1, 2, 3...) de um item na ULTIMA lista numerada que o usuario viu (ex: 'edita o 2', 'cancela o 3'). Vale para type=edit_expense, delete_expense (lista de gastos), edit_income, delete_income (lista de entradas) e, quando a ultima lista foi a AGENDA, para type=edit_event, delete_event, add_event_reminder, remove_event_reminder (item que e um evento) e edit_reminder, delete_reminder, snooze_reminder (item que e um lembrete). Nao preencher junto com 'query'.",
    },
    changes: {
      type: "array",
      description:
        "So para type=edit_expense ou type=edit_income: as mudancas pedidas, UMA por campo (gasto: ate 6; entrada: ate 3, so amount/description/date). Cada item tem 'field' e 'value'. Use sempre este campo, mesmo com uma mudanca so.",
      items: {
        type: "object",
        properties: {
          field: {
            type: "string",
            enum: ["amount", "date", "description", "payment_method", "category", "fixed"],
            description: "Qual campo do gasto mudar. 'fixed' = o TIPO do gasto (conta fixa x avulso): value 'sim' pra marcar como conta fixa ('marca o ultimo gasto como conta fixa') ou 'nao' pra marcar como avulso ('isso nao e conta fixa').",
          },
          value: {
            type: "string",
            description:
              "Novo valor do campo: numero pro amount (ex: '45.90'), data pro date (o texto do usuario, ex: 'ontem' ou '15/10', ou ISO 8601), texto pra description, nome da forma de pagamento pro payment_method ou nome da categoria pro category (prefira uma das ja existentes informadas no system prompt).",
          },
        },
        required: ["field", "value"],
      },
    },
    field: {
      type: "string",
      enum: ["amount", "date", "description", "payment_method", "category", "fixed"],
      description: "Formato antigo (so type=edit_expense): prefira 'changes'.",
    },
    value: {
      type: "string",
      description: "Formato antigo (so type=edit_expense): novo valor do campo; prefira 'changes'.",
    },
    message: {
      type: "string",
      description:
        "Texto do lembrete (type=reminder, ou o texto JA CONHECIDO de um lembrete parcial em type=unknown com likely_intent='reminder').",
    },
    due_at: {
      type: "string",
      description:
        "Data/hora ISO 8601 em que o lembrete deve ser enviado (so para type=reminder), no horario local de Brasilia (nao UTC). Inclua o offset explicito '-03:00' no final (ex: '2026-08-27T20:00:00-03:00'), nunca deixe sem offset.",
    },
    advance_minutes: {
      type: "number",
      description:
        "So para type=reminder: preencha SE (e so se) o usuario pediu explicitamente pra ser avisado com antecedencia (ex: 'me avise 20 minutos antes', 'avisa 10 min antes da consulta') -- lembrete normal nao suporta isso (so evento suporta, via reminder_minutes), entao o sistema usa esse campo pra perguntar ao usuario se quer criar como evento em vez de lembrete. Sem mencao a antecedencia, deixe vazio.",
    },
    days: {
      type: "number",
      description:
        "Quantidade de dias a frente pra consulta de agenda (type=report, 'proximos X dias'; se nao especificar use 7), quantidade de dias pra tras ate hoje pro resumo de gastos ou lista de gastos (type=expense_report, type=list_expenses, type=income_report, type=list_incomes ou type=balance, so quando o usuario menciona um numero de dias especifico, ex: 'ultimos 15 dias'), ou pro periodo de bulk_recategorize (scope='period').",
    },
    period: {
      type: "string",
      enum: ["week", "month"],
      description:
        "Periodo do resumo de gastos, entradas ou saldo (type=expense_report, type=income_report, type=list_incomes, type=balance ou type=bulk_recategorize com scope='period', so quando 'days', 'month' e 'date_start'/'date_end' nao foram usados): 'week' pros ultimos 7 dias, 'month' pro mes atual. Se o usuario nao especificar nem period nem um numero de dias em expense_report, use period='month'.",
    },
    month: {
      type: "string",
      description:
        "Mes especifico no formato 'YYYY-MM': a FATURA FUTURA de um mes (type=card_forecast, ex: 'fatura de dezembro'), a agenda de um MES nomeado (type=report, ex: 'agenda de novembro'; preencha so ele, sem 'date' nem 'week') ou um mes nas consultas de dinheiro (type=expense_report, type=income_report, type=list_incomes, type=balance e type=list_expenses, ex: 'quanto gastei em setembro' -> mes de setembro, 'saldo do mes passado' -> o mes anterior ao atual, 'entradas de agosto do ano passado'). Resolva SEMPRE o ano certo pela data de hoje. Nao preencher junto com 'days'.",
    },
    day_of_week: {
      type: "string",
      enum: ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"],
      description: "Dia da semana escolhido pro relatorio semanal automatico (so para type=set_report_day).",
    },
    count: {
      type: "number",
      description: "So para type=card_forecast: quantas proximas faturas mostrar, SE o usuario disse um numero ('proximas 4 faturas' -> 4). Omita sem numero (padrao 3).",
    },
    which: {
      type: "string",
      enum: ["current", "last"],
      description: "So para type=card_invoice: 'last' quando pede a ULTIMA fatura ja fechada ('ultima fatura', 'fatura do mes passado', 'fatura fechada', 'quanto veio a fatura'); senao 'current' (a fatura aberta, parcial; pode omitir).",
    },
    enabled: {
      type: "boolean",
      description: "Ativa (true) ou desativa (false) o aviso automatico de gasto pendente (so para type=set_no_expense_reminder, quando o pedido nao mudou o horario).",
    },
  },
  required: ["type"],
};

// todos os tipos que a IA pode devolver (o teste de tabela dos pedidos que mexem em registro percorre esta lista)
export const INTERPRETATION_TYPES: readonly string[] = ACTION_SCHEMA.properties.type.enum;

const CLASSIFY_TOOL: Anthropic.Tool = {
  name: "record_actions",
  description:
    "Classifica a mensagem do usuario em uma ou mais acoes estruturadas. A maioria das mensagens tem 1 pedido so, mas se o usuario pedir mais de uma coisa na mesma mensagem (ex: 'marca dentista amanha e reuniao sexta'), inclua uma entrada em 'actions' para cada pedido identificado.",
  input_schema: {
    type: "object",
    properties: {
      actions: {
        type: "array",
        description: "Uma entrada para cada pedido/acao identificado na mensagem, na ordem em que aparecem.",
        items: ACTION_SCHEMA,
      },
    },
    required: ["actions"],
  },
};

// "now" em UTC vira o dia seguinte antes da meia-noite em Sao Paulo (UTC-3): passar
// a data em UTC pro prompt fazia a IA achar que "hoje" ja era amanha nesse intervalo.
// Formata direto no horario de Brasilia pra "hoje"/"amanha"/etc sempre baterem certo.
const spNowFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

// Cada mensagem chega aqui sozinha, sem historico -- se o bot acabou de mostrar
// uma lista numerada de gastos, a IA nao tem como saber que "muda valor de 1 para
// 10,49" fala do item 1 dela. Esse trecho entrega o contexto (a mesma lista que o
// router guarda em listCache pra resolver 'list_ref').
function buildShownIncomesContext(fromNumber: string): string {
  const ids = getLastShownIncomes(fromNumber);
  if (!ids || ids.length === 0) return "";
  const lines = ids
    .map((id, idx) => {
      const i = getIncomeById(fromNumber, id);
      return i ? `${idx + 1}. R$${i.amount.toFixed(2)} — ${i.description} (${i.date})` : null;
    })
    .filter((l): l is string => l !== null);
  if (lines.length === 0) return "";
  return `

CONTEXTO DA CONVERSA: o usuario acabou de ver esta lista numerada de ENTRADAS de dinheiro (os numeros sao as referencias dele):
${lines.join("\n")}
Se a mensagem se referir a um desses itens por numero (ex: 'muda o valor do 2 pra 850', 'apaga o 3', 'o 1 foi dia 5'), use list_ref com esse numero (type=edit_income ou delete_income) e NUNCA classifique como unknown por falta de contexto.`;
}

// a ultima lista foi a AGENDA (Card 20): numero, tipo, horario e texto de cada item, pra IA resolver "cancela o 3"
function buildShownAgendaContext(fromNumber: string): string {
  const items = getLastShownAgenda(fromNumber);
  if (!items || items.length === 0) return "";
  const lines = items
    .map((item, idx) => {
      if (item.kind === "event") {
        const e = getEventById(fromNumber, item.id);
        return e ? `${idx + 1}. evento: ${e.title} (${spDateString(new Date(e.start))} ${spTimeString(new Date(e.start))})` : null;
      }
      const r = getReminderById(fromNumber, item.id);
      return r ? `${idx + 1}. lembrete${r.sent ? " (ja tocou)" : ""}: ${r.message} (${spDateString(new Date(r.due_at))} ${spTimeString(new Date(r.due_at))})` : null;
    })
    .filter((l): l is string => l !== null);
  if (lines.length === 0) return "";
  return `

CONTEXTO DA CONVERSA: o usuario acabou de ver esta lista numerada da AGENDA, com eventos e lembretes (os numeros sao as referencias dele):
${lines.join("\n")}
Se a mensagem se referir a um desses itens por numero (ex: 'edita o 2', 'cancela o 3', 'muda o 2 pra 16h', 'apaga o 5', 'adia o 1 pra amanha as 9h', 'me avisa tambem 1 dia antes do 2'), use list_ref com esse numero e o tipo que combina com o item: EVENTO = edit_event, delete_event, add_event_reminder ou remove_event_reminder; LEMBRETE = edit_reminder, delete_reminder ou snooze_reminder. NUNCA classifique como unknown por falta de contexto -- o contexto e essa lista. O numero logo depois de 'o'/'do'/'da' e a referencia ao item; o horario depois de 'pra'/'para'/'as' e o novo horario (preencha new_time/new_date).`;
}

function buildShownListContext(fromNumber: string): string {
  const agendaContext = buildShownAgendaContext(fromNumber);
  if (agendaContext) return agendaContext;
  const incomesContext = buildShownIncomesContext(fromNumber);
  if (incomesContext) return incomesContext;
  const ids = getLastShownExpenses(fromNumber);
  if (!ids || ids.length === 0) return "";
  const lines = ids
    .map((id, idx) => {
      const e = getExpenseById(fromNumber, id);
      return e ? `${idx + 1}. R$${e.amount.toFixed(2)} — ${e.description} (${e.date})` : null;
    })
    .filter((l): l is string => l !== null);
  if (lines.length === 0) return "";
  return `

CONTEXTO DA CONVERSA: o usuario acabou de ver esta lista numerada de gastos (os numeros sao as referencias dele):
${lines.join("\n")}
Se a mensagem se referir a um desses itens por numero (ex: 'muda valor de 1 para 10,49', 'troca o valor do 1 por 10', 'edita o 2', 'apaga o 3', 'o 1 foi no pix'), use list_ref com esse numero (type=edit_expense ou delete_expense) e NUNCA classifique como unknown por falta de contexto -- o contexto e essa lista. O numero logo depois de 'de'/'do'/'o' e a referencia ao item; o numero depois de 'para'/'pra'/'por' e o novo valor.`;
}

export function buildSystemPrompt(fromNumber: string) {
  const now = spNowFormatter.format(new Date()).replace(" ", "T");
  const categoryNames = listCategories(fromNumber)
    .map((c) => c.name)
    .join(", ");
  const paymentMethodNames = listPaymentMethods(fromNumber)
    .map((p) => p.name)
    .join(", ");
  return `Voce interpreta mensagens de WhatsApp de um assistente pessoal. Data/hora atual: ${now}-03:00, horario de Brasilia (America/Sao_Paulo, UTC-3 o ano todo, sem horario de verao).
Sempre chame a ferramenta record_actions com o resultado. Datas relativas ("hoje", "amanha", "sexta que vem") devem ser convertidas para ISO 8601 com base NESSA data/hora de Brasilia, nao em UTC — preste atencao especial perto da meia-noite, onde a data em UTC ja pode ter virado o dia seguinte. Campos de data/hora com horario (start, end, due_at) SEMPRE devem terminar com o offset explicito "-03:00" (ex: "2026-08-27T15:00:00-03:00"), nunca sem offset — isso e essencial pra hora nao vir adiantada/atrasada quando o sistema processar.
Se a mensagem tiver mais de um pedido (ex: dois eventos, ou um gasto e um lembrete), retorne uma acao para cada um dentro de "actions". Cada pedido usa SO as informacoes que sao claramente dele -- um dia/horario mencionado perto de UM pedido NAO deve "vazar" pra outro pedido da mesma mensagem que nao mencionou nenhum dia/horario proprio, mesmo que os dois estejam na mesma frase. Nunca preencha 'date'/'start'/'due_at' com "hoje" so por preencher -- so use "hoje" se o usuario disse isso explicitamente (ou algo equivalente tipo "agora", "daqui a pouco") pra ESSE pedido especifico; se um pedido simplesmente nao mencionou nenhum dia, o campo de data dele fica vazio (ou o pedido vira 'unknown' se data for obrigatoria pro tipo).

Para "dia N" sem mes (lembrete, evento, adiar ou remarcar), devolva o mes corrente com o dia N se N ainda nao passou neste mes ou se N for maior que os dias do mes; senao devolva o mes seguinte. NUNCA devolva outro dia para "compensar" um dia que o mes nao tem (ex: "dia 31" em abril continua 31 de abril, "dia 30" em fevereiro continua 30 de fevereiro): o sistema ajusta pro ultimo dia do mes e avisa o usuario.

Frases curtas com verbo de EDITAR/APAGAR e SEM dados (valor, data, nome) -- 'trocar categoria', 'mudar pagamento', 'apagar gasto', 'editar lembrete' -- NAO sao gasto novo: trocar/mudar/alterar/corrigir/editar/apagar + substantivo e um pedido sobre algo que ja existe. Nunca classifique isso como unknown com likely_intent='expense' (use edit_*/delete_* sem 'query', ou unknown sem likely_intent). Gasto novo exige valor, 'R$' ou verbo de compra (comprei, gastei, paguei).

Categorias de gasto ja existentes: ${categoryNames}.
Ao classificar um gasto, se a compra claramente se encaixa numa dessas categorias, use exatamente esse nome.
Caso contrario, NAO forcar em "Outros" nem em nenhuma outra so por existir — de o nome de categoria mais especifico e natural pra aquele tipo de compra (ex: "Pets", "Beleza", "Presentes"), mesmo que seja uma categoria nova. Outra parte do sistema decide se essa categoria precisa ser confirmada com o usuario.

Formas de pagamento ja existentes: ${paymentMethodNames}. So preencha payment_method se o usuario mencionar explicitamente como pagou (ex: "no pix", "no cartao nubank") — se nao mencionar, deixe em branco, o sistema usa a forma padrao do usuario automaticamente.
Fechamento de cartao: "o cartao nubank fecha dia 10" = set_card_closing (payment_method + day_of_month); "tira o fechamento do nubank" = remove_card_closing; "o cartao nubank vence dia 17" = set_card_due; "tira o vencimento do nubank" = remove_card_due. "quanto esta minha fatura do nubank" / "minha fatura" = card_invoice (which='current'); "ultima fatura do nubank" / "fatura do mes passado" = card_invoice (which='last'); "qual meu limite do nubank" / "limite disponivel" = card_limit; "proximas faturas do nubank" = card_forecast; "fatura de dezembro" / "fatura do mes que vem" = card_forecast com month (YYYY-MM do mes citado); "proximas 4 faturas" = card_forecast com count=4; "quanto gastei no cartao nubank esse mes" continua expense_report e "qual meu saldo" continua balance. Nao e set_bill_alert nem set_recurring_expense, e nao registra gasto.

Se a mensagem for curta e so sinalizar a intencao, sem os dados minimos pra completar a acao (ex: "gasto", "criar gasto", "cadastrar compra", "quero add uma compra", "evento", "lembrete"), NAO tente forcar um type=expense/event/reminder incompleto. Classifique como "unknown" e preencha "likely_intent" com o tipo mais provavel, pra pedir os detalhes que faltam.

Consulta so de contas fixas: "mostra so as contas fixas deste mes", "gastos fixos de setembro", "o que paguei de conta fixa" = list_expenses (ou expense_report, se pedir quanto/total) com fixed_only=true (e month/periodo quando citado). "meus gastos fixos" sozinho sem pedir lancamentos = list_recurring_expenses.

Gasto "fixo": so preencha is_fixed=true em expense/installment_expense quando a mensagem de REGISTRO diz explicitamente que o gasto e fixo ("gastei 80 na luz, conta fixa", "paguei 120 de internet, gasto fixo"). Exemplos que NAO sao fixos: "gastei 80 na luz", "paguei o aluguel", "internet 100". Nunca infira.

Consultas de gastos e entradas: "as 10 ultimas compras", "ultimas 5 de mercado" e "mostra as ultimas compras" = list_expenses com last_n (10 se nao houver numero) e, quando citados, category e/ou payment_method; "gastos no pix hoje" = list_expenses com payment_method='Pix' e date de hoje; "gastos de mercado" sem periodo = list_expenses com category (sem date/days); "quanto gastei no Nubank em setembro" = expense_report com payment_method e month='YYYY-MM'; "gastos de 10 a 20 de setembro" = list_expenses com date_start/date_end; "quanto recebi no mes passado" = income_report com month do mes anterior; "saldo de setembro" = balance com month; "entradas de 10 a 20" = list_incomes com date_start/date_end. Resolva o ano pela data de hoje (mes nomeado sem ano = o mais recente que ja comecou, a nao ser que o usuario diga outro ano).

Cadastro de GASTO FIXO e de ALERTA de conta (aceite erros de digitacao, ex: "Cadatrar gasto fixo"): (1) se a mensagem tem INTERVALO ("a cada 45 dias", "de 15 em 15 dias", "a cada 2 meses" = 60 dias) e ALERTA (set_bill_alert com interval_days; gasto fixo so tem dia do mes) -- se vier junto um valor ("racao 80 reais a cada 45 dias"), ignore o valor. (2) dia do mes + valor + nome ("todo dia 10 pago 50 de internet") = set_recurring_expense; dia do mes + palavras de aviso ("me lembra", "me avisa", "alerta") = set_bill_alert. (3) "gasto fixo", "despesa fixa", "lanca sozinho", "debita" = gasto fixo: se faltar nome, valor ou dia, NAO invente -- classifique como unknown com likely_intent='recurring_expense' preenchendo SO o que foi dito (ex: "15 reais gasto fixo dia 10" -> amount=15, day_of_month=10, sem description; "cadastrar gasto fixo" -> so likely_intent). (4) "conta fixa" ou "fixo" SEM valor, sem intervalo e sem palavra de aviso (ex: "conta fixa internet dia 10") -> unknown com likely_intent='recurring_unclear' (description e day_of_month preenchidos). Nunca invente valor, nome ou dia.${buildShownListContext(fromNumber)}`;
}

async function classify(fromNumber: string, content: Anthropic.MessageParam["content"]): Promise<Interpretation[]> {
  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 1536,
    system: buildSystemPrompt(fromNumber),
    tools: [CLASSIFY_TOOL],
    tool_choice: { type: "tool", name: "record_actions" },
    messages: [{ role: "user", content }],
  });

  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") {
    return [{ type: "unknown", description: "Modelo nao retornou classificacao" }];
  }

  const input = toolUse.input as { actions?: Interpretation[] };
  return input.actions?.length ? input.actions : [{ type: "unknown", description: "Nenhuma acao identificada" }];
}

export async function interpretText(fromNumber: string, text: string): Promise<Interpretation[]> {
  return classify(fromNumber, text);
}

export type ReceiptReading =
  | { isReceipt: false }
  | {
      isReceipt: true;
      description: string;
      date: string;
      totalAmount: number;
      category?: string;
    };

// So sai da leitura de uma foto: valor TOTAL, data, local (nome do
// estabelecimento) e uma UNICA categoria -- nunca forma de pagamento ou
// parcelamento (ver historico deste comentario: uma nota fiscal real pode
// listar varios itens/valores/parcelas, e uma leitura errada de qualquer um
// desses dois campos ja causou gasto duplicado/errado em producao). A
// categoria PODE ser inferida olhando os itens da nota (ex: uma nota de
// mercado com itens de limpeza sugere 'Mercado'; ler os itens so pra decidir
// isso e permitido e ate incentivado, senao a categoria fica sempre em branco
// pra notas de estabelecimento generico tipo 'Extrafarma'/'Magazine X') --
// mas os itens em si NUNCA aparecem em nenhum campo da saida, so essa unica
// categoria resumo. Categoria/forma de pagamento continuam podendo ser
// perguntadas por texto depois quando a IA nao tiver confianca (ver
// handleReceiptImage em router.ts).
const READ_RECEIPT_TOOL: Anthropic.Tool = {
  name: "read_receipt",
  description: "Le uma foto de comprovante/nota fiscal de compra e extrai o valor total, a data, o local e a categoria -- nunca item por item.",
  input_schema: {
    type: "object",
    properties: {
      is_receipt: {
        type: "boolean",
        description: "false se a imagem NAO parecer um comprovante/nota fiscal de compra, ou estiver ilegivel a ponto de nao dar pra ler nem o valor total.",
      },
      description: {
        type: "string",
        description: "SO o nome do estabelecimento/local da compra, da forma mais literal possivel (ex: 'Posto Ipiranga', 'Supermercado Extra', 'Restaurante do Zé'). NAO descreva os produtos/itens comprados.",
      },
      date: {
        type: "string",
        description: "Data da compra impressa no comprovante, formato YYYY-MM-DD. Omita se nao conseguir ler nenhuma data -- NAO invente, o sistema assume hoje sozinho nesse caso.",
      },
      total_amount: {
        type: "number",
        description:
          "Valor TOTAL geral da compra (rodape, rotulado 'TOTAL'/'VALOR PAGO'/'VALOR A PAGAR'), MESMO que a nota liste varios itens ou pareca parcelada -- ignore parcelamento e sempre retorne o total cheio da compra inteira. NUNCA some itens manualmente, NUNCA pegue o subtotal/valor de um produto ou parcela especifica -- se nao achar um total geral claro e explicito, deixe vazio.",
      },
      category: {
        type: "string",
        description:
          "Categoria do gasto, inferida pelo NOME do estabelecimento e/ou pelo TIPO GERAL dos itens visiveis na nota (ex: posto de gasolina -> Veiculo; itens de alimentacao/limpeza -> Mercado; remedios -> Saude; roupas -> Compras; comida pronta -> Alimentacao). Pode olhar os itens da nota SO pra decidir essa categoria unica -- mas NUNCA liste, descreva ou mencione os itens individualmente em nenhum campo (a nota inteira continua sendo UM gasto so, com o valor TOTAL geral, nunca um por item). Prefira uma das categorias existentes do usuario quando fizer sentido; se o tipo de estabelecimento/compra nao ficar claro o suficiente, deixe vazio -- o sistema pergunta ao usuario.",
      },
    },
    required: ["is_receipt"],
  },
};

// Le uma foto de comprovante/nota fiscal (tool/schema dedicado, mais focado e
// mais barato que reaproveitar o classificador generico de 26 acoes). O
// resultado NUNCA e aplicado direto -- o router sempre monta uma confirmacao
// antes de registrar (foto erra mais que texto digitado), preenchendo so o
// que faltar (categoria/forma de pagamento) antes de mostrar o resumo final.
export async function interpretReceiptImage(fromNumber: string, imageBase64: string, mediaType: string): Promise<ReceiptReading> {
  const categoryNames = listCategories(fromNumber)
    .map((c) => c.name)
    .join(", ");
  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 300,
    system:
      `Voce le fotos de comprovante/nota fiscal de compra pra um assistente financeiro pessoal. Categorias de gasto ja existentes desse usuario: ${categoryNames}. Extraia o valor TOTAL geral da compra, a data, o local (nome do estabelecimento) e UMA categoria unica pro gasto inteiro -- pode olhar o tipo geral dos itens da nota so pra decidir a categoria (ex: itens de mercado -> Mercado), mas NUNCA liste, some ou mencione os itens individualmente em nenhum campo, NUNCA identifique forma de pagamento ou parcelamento, mesmo que a nota mostre varios produtos/valores -- e sempre um unico gasto, com o valor total geral. Sempre chame a ferramenta read_receipt com o resultado.`,
    tools: [READ_RECEIPT_TOOL],
    tool_choice: { type: "tool", name: "read_receipt" },
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType as "image/jpeg", data: imageBase64 } },
          { type: "text", text: "Essa imagem e um comprovante/nota fiscal de compra. Extraia o valor total, a data, o local e a categoria." },
        ],
      },
    ],
  });

  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return { isReceipt: false };

  const input = toolUse.input as {
    is_receipt?: boolean;
    description?: string;
    date?: string;
    total_amount?: number;
    category?: string;
  };
  if (!input.is_receipt || typeof input.total_amount !== "number") {
    return { isReceipt: false };
  }

  return {
    isReceipt: true,
    description: input.description?.trim() || "Compra",
    date: input.date?.trim() || spDateStringForReceipt(),
    totalAmount: input.total_amount,
    category: input.category?.trim() || undefined,
  };
}

// mesma formatacao de spDateString (src/timeSP.ts), reimplementada aqui pra
// nao criar um ciclo de import entre timeSP.ts e interpret.ts so por isso
function spDateStringForReceipt(): string {
  return spNowFormatter.format(new Date()).slice(0, 10);
}

const EXTRACT_RECEIPT_CORRECTION_TOOL: Anthropic.Tool = {
  name: "extract_receipt_correction",
  description: "Extrai os campos que o usuario quis corrigir numa resposta livre ao resumo de um gasto lido de foto de comprovante.",
  input_schema: {
    type: "object",
    properties: {
      amount: { type: "number", description: "Novo valor TOTAL em reais, SO se a mensagem corrigiu o valor. Omita se nao mencionou valor." },
      description: { type: "string", description: "Nova descricao/estabelecimento, SO se a mensagem corrigiu isso. Omita se nao mencionou." },
      category: { type: "string", description: "Nova categoria, SO se a mensagem corrigiu isso. Omita se nao mencionou." },
      payment_method: { type: "string", description: "Nova forma de pagamento, SO se a mensagem corrigiu isso. Omita se nao mencionou." },
      date: { type: "string", description: "Nova data (YYYY-MM-DD), SO se a mensagem corrigiu isso. Omita se nao mencionou." },
    },
    required: [],
  },
};

// Usado quando o usuario responde ao resumo "li assim: ... confirma?" com uma
// correcao em texto livre (ex: "nao, foi no debito") em vez de "sim"/"nao" --
// mesma ideia de extractExpenseInfoFromAnswer, mas cobrindo todos os campos
// possiveis de um gasto lido de imagem.
export async function extractReceiptCorrectionFromAnswer(answerText: string): Promise<{
  amount?: number;
  description?: string;
  category?: string;
  paymentMethod?: string;
  date?: string;
} | null> {
  const now = spNowFormatter.format(new Date()).replace(" ", "T");
  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 200,
    system: `Data/hora atual: ${now}-03:00, horario de Brasilia. Extraia SO os campos que a mensagem do usuario corrigiu explicitamente sobre um gasto (valor, descricao, categoria, forma de pagamento, data). Deixe de fora qualquer campo que a mensagem nao mencionou.`,
    tools: [EXTRACT_RECEIPT_CORRECTION_TOOL],
    tool_choice: { type: "tool", name: "extract_receipt_correction" },
    messages: [{ role: "user", content: answerText }],
  });
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return null;
  const input = toolUse.input as {
    amount?: number;
    description?: string;
    category?: string;
    payment_method?: string;
    date?: string;
  };
  const amount = typeof input.amount === "number" ? input.amount : undefined;
  const description = input.description?.trim() || undefined;
  const category = input.category?.trim() || undefined;
  const paymentMethod = input.payment_method?.trim() || undefined;
  const date = input.date?.trim() || undefined;
  if (amount === undefined && description === undefined && category === undefined && paymentMethod === undefined && date === undefined) {
    return null;
  }
  return { amount, description, category, paymentMethod, date };
}

const EXTRACT_CATEGORY_TOOL: Anthropic.Tool = {
  name: "extract_category",
  description: "Extrai o nome da categoria de gasto que o usuario quis dizer, mesmo que a resposta seja uma frase.",
  input_schema: {
    type: "object",
    properties: {
      category: { type: "string", description: "So o nome da categoria, curto (ex: 'Pets', 'Beleza'), sem mais nada da frase." },
    },
    required: ["category"],
  },
};

// Usado quando o usuario responde "qual categoria e isso?" com uma frase natural
// em vez de so o nome, ex: "acho que da pra colocar em pets".
export async function extractCategoryFromAnswer(answerText: string): Promise<string> {
  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 100,
    tools: [EXTRACT_CATEGORY_TOOL],
    tool_choice: { type: "tool", name: "extract_category" },
    messages: [{ role: "user", content: answerText }],
  });
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return answerText.trim();
  const input = toolUse.input as { category?: string };
  return input.category?.trim() || answerText.trim();
}

const EXTRACT_PAYMENT_METHOD_TOOL: Anthropic.Tool = {
  name: "extract_payment_method_answer",
  description: "Extrai a forma de pagamento que o usuario respondeu, e se ele pediu pra deixar como padrao pras proximas compras.",
  input_schema: {
    type: "object",
    properties: {
      payment_method: {
        type: "string",
        description: "SO o nome da forma de pagamento, curto (ex: 'Pix', 'Dinheiro', 'Cartão Nubank'), sem mais nada da frase.",
      },
      set_as_default: {
        type: "boolean",
        description:
          "true SE o usuario pediu explicitamente pra deixar essa forma como padrao pras proximas compras (ex: 'pix, e deixa como padrao', 'sim, fixa assim de agora em diante'). Omita (ou false) se ele so respondeu qual foi a forma, sem mencionar nada sobre virar padrao.",
      },
    },
    required: ["payment_method"],
  },
};

// Usado quando o usuario responde "qual foi a forma de pagamento?" com uma frase
// (em vez de so o nome), possivelmente ja incluindo "deixa como padrao".
export async function extractPaymentMethodAnswer(answerText: string): Promise<{ paymentMethod: string; setAsDefault: boolean }> {
  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 100,
    tools: [EXTRACT_PAYMENT_METHOD_TOOL],
    tool_choice: { type: "tool", name: "extract_payment_method_answer" },
    messages: [{ role: "user", content: answerText }],
  });
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return { paymentMethod: answerText.trim(), setAsDefault: false };
  const input = toolUse.input as { payment_method?: string; set_as_default?: boolean };
  return { paymentMethod: input.payment_method?.trim() || answerText.trim(), setAsDefault: !!input.set_as_default };
}

const EXTRACT_DATETIME_TOOL: Anthropic.Tool = {
  name: "extract_datetime",
  description: "Extrai a data e/ou a hora que o usuario quis dizer numa frase livre de ajuste, separadamente.",
  input_schema: {
    type: "object",
    properties: {
      new_date: {
        type: "string",
        description: "Novo dia, formato 'YYYY-MM-DD', SO se a mensagem mencionou um dia. Omita se so mencionou horario, ou nao mencionou nenhuma data.",
      },
      new_time: {
        type: "string",
        description: "Nova hora, formato 'HH:MM' em 24h, SO se a mensagem mencionou um horario. Omita se so mencionou data, ou nao mencionou nenhum horario.",
      },
    },
    required: [],
  },
};

// Usado quando o usuario responde "confirma essa data/hora?" com um ajuste em
// frase livre (ex: "na verdade e sexta", so o dia, mantendo o horario que ja
// tinha sido proposto) em vez de so "sim"/"nao" -- mesma ideia do
// extractCategoryFromAnswer, mas pra data/hora de evento/lembrete. Retorna os
// dois campos SEPARADOS (nao um datetime combinado) pra quem chama poder
// preencher so o que foi mencionado e manter o resto do valor ja proposto,
// sem perder informacao que o usuario nao pediu pra mudar.
export async function extractDateTimeFromAnswer(answerText: string): Promise<{ newDate?: string; newTime?: string } | null> {
  const now = spNowFormatter.format(new Date()).replace(" ", "T");
  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 150,
    system: `Data/hora atual: ${now}-03:00, horario de Brasilia (America/Sao_Paulo, UTC-3 o ano todo, sem horario de verao). Extraia a data e/ou a hora que a mensagem do usuario menciona, com base NESSA data/hora atual. Preencha SO o que foi mencionado -- se a mensagem so falou do dia, deixe 'new_time' vazio; se so falou da hora, deixe 'new_date' vazio. Para "dia N" sem mes (lembrete, evento, adiar ou remarcar), devolva o mes corrente com o dia N se N ainda nao passou neste mes ou se N for maior que os dias do mes; senao devolva o mes seguinte. NUNCA devolva outro dia para "compensar" um dia que o mes nao tem (ex: "dia 31" em abril continua 31 de abril, "dia 30" em fevereiro continua 30 de fevereiro): o sistema ajusta pro ultimo dia do mes e avisa o usuario.`,
    tools: [EXTRACT_DATETIME_TOOL],
    tool_choice: { type: "tool", name: "extract_datetime" },
    messages: [{ role: "user", content: answerText }],
  });
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return null;
  const input = toolUse.input as { new_date?: string; new_time?: string };
  const newDate = input.new_date?.trim() || undefined;
  const newTime = input.new_time?.trim() || undefined;
  if (!newDate && !newTime) return null;
  return { newDate, newTime };
}

const EXTRACT_EXPENSE_INFO_TOOL: Anthropic.Tool = {
  name: "extract_expense_info",
  description: "Extrai o valor em reais e/ou a descricao (do que foi a compra) de uma resposta em frase livre sobre um gasto.",
  input_schema: {
    type: "object",
    properties: {
      amount: {
        type: "number",
        description: "Valor em reais, SO se a mensagem mencionou um valor. Omita se nao mencionou nenhum valor.",
      },
      description: {
        type: "string",
        description: "Descricao curta do que foi o gasto, SO se a mensagem descreveu isso. Omita se nao descreveu.",
      },
    },
    required: [],
  },
};

// Usado quando o usuario responde a "quanto foi?"/"do que foi?" (gasto parcial,
// faltando valor e/ou descricao) com uma frase livre -- mesma ideia do
// extractDateTimeFromAnswer, mas pra valor/descricao de gasto. Preenche SO o
// que foi mencionado, pra quem chama poder completar so o que faltava.
export async function extractExpenseInfoFromAnswer(answerText: string): Promise<{ amount?: number; description?: string } | null> {
  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 150,
    system:
      "Extraia o valor em reais e/ou a descricao (do que foi a compra) que a mensagem do usuario menciona. Preencha SO o que foi mencionado -- se so falou o valor, deixe 'description' vazio; se so descreveu do que foi, deixe 'amount' vazio.",
    tools: [EXTRACT_EXPENSE_INFO_TOOL],
    tool_choice: { type: "tool", name: "extract_expense_info" },
    messages: [{ role: "user", content: answerText }],
  });
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return null;
  const input = toolUse.input as { amount?: number; description?: string };
  const amount = typeof input.amount === "number" ? input.amount : undefined;
  const description = input.description?.trim() || undefined;
  if (amount === undefined && description === undefined) return null;
  return { amount, description };
}

const EXTRACT_INSTALLMENT_INFO_TOOL: Anthropic.Tool = {
  name: "extract_installment_info",
  description: "Extrai a quantidade de parcelas, o valor total e/ou a descricao de uma resposta em frase livre sobre uma compra parcelada.",
  input_schema: {
    type: "object",
    properties: {
      installments: {
        type: "number",
        description: "Quantidade de parcelas (numero de vezes), SO se a mensagem mencionou isso (ex: 'em 3 vezes' -> 3, '4x' -> 4). Omita se nao mencionou.",
      },
      amount: {
        type: "number",
        description: "Valor TOTAL da compra em reais, SO se a mensagem mencionou um valor. Omita se nao mencionou nenhum valor.",
      },
      description: {
        type: "string",
        description: "Descricao curta do que foi a compra, SO se a mensagem descreveu isso. Omita se nao descreveu.",
      },
    },
    required: [],
  },
};

// Usado quando o usuario responde a "em quantas vezes?"/"quanto foi?"/"do que
// foi?" (compra parcelada incompleta) com uma frase livre -- mesma ideia do
// extractExpenseInfoFromAnswer, com o campo extra de parcelas. O valor
// extraido aqui e sempre tratado como TOTAL da compra (o sistema so pergunta
// o valor quando nenhum dos dois -- total ou por parcela -- ainda era conhecido).
export async function extractInstallmentInfoFromAnswer(
  answerText: string
): Promise<{ installments?: number; amount?: number; description?: string } | null> {
  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 150,
    system:
      "Extraia a quantidade de parcelas, o valor total em reais e/ou a descricao (do que foi a compra) que a mensagem do usuario menciona. Preencha SO o que foi mencionado, deixando os outros campos vazios.",
    tools: [EXTRACT_INSTALLMENT_INFO_TOOL],
    tool_choice: { type: "tool", name: "extract_installment_info" },
    messages: [{ role: "user", content: answerText }],
  });
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return null;
  const input = toolUse.input as { installments?: number; amount?: number; description?: string };
  const installments = typeof input.installments === "number" ? input.installments : undefined;
  const amount = typeof input.amount === "number" ? input.amount : undefined;
  const description = input.description?.trim() || undefined;
  if (installments === undefined && amount === undefined && description === undefined) return null;
  return { installments, amount, description };
}

// ---- Card 24: resposta livre ou falada a uma pergunta aberta com opcoes (1/2/3) ----
const CLASSIFY_REPLY_TOOL: Anthropic.Tool = {
  name: "classify_reply",
  description: "Diz qual das opcoes numeradas de uma pergunta aberta o cliente quis responder, ou 'nenhuma'.",
  input_schema: {
    type: "object",
    properties: {
      option: { type: "string", enum: ["1", "2", "3", "nenhuma"], description: "O numero da opcao escolhida, ou 'nenhuma' se a resposta nao escolhe com clareza uma das opcoes." },
      confidence: { type: "string", enum: ["alta", "baixa"], description: "'alta' so quando a resposta diz claramente aquela opcao; na duvida, 'baixa'." },
    },
    required: ["option", "confidence"],
  },
};

const CLASSIFY_REPLY_SYSTEM =
  "Voce le a resposta de um cliente (as vezes transcrita de audio, com erros) a uma pergunta que o assistente acabou de fazer, com opcoes numeradas. " +
  "Escolha a opcao que a resposta diz CLARAMENTE, ou 'nenhuma'. Regras: " +
  "(1) nunca escolha uma opcao marcada como destrutiva (apagar, cancelar evento, pular) sem pedido explicito do cliente; " +
  "(2) se a resposta traz um valor, uma data, um horario ou uma correcao embutida (ex: 'pode ser as 16h', 'paguei 50'), responda 'nenhuma'; " +
  "(3) negacao, condicao, duvida ou mistura de sentidos ('nao, ja paguei', 'sim mas so amanha', 'acho que sim') -> 'nenhuma' ou confianca 'baixa'; " +
  "(4) ruido, silencio, texto sem relacao com a pergunta ou legendas fantasmas de audio (ex: 'Legendas pela comunidade Amara.org') -> 'nenhuma'; " +
  "(5) na duvida, confianca 'baixa'. Responda so pela ferramenta.";

export interface ReplyClassification {
  option: 1 | 2 | 3 | null;
  confidence: "alta" | "baixa";
}

export interface ClassifyReplyInput {
  questionText: string;
  options: { number: number; label: string; destructive?: boolean }[];
  text: string;
  fromAudio: boolean;
}

export async function classifyReply(input: ClassifyReplyInput): Promise<ReplyClassification> {
  const options = input.options.map((o) => `${o.number}) ${o.label}${o.destructive ? " [destrutiva]" : ""}`).join("\n");
  const origin = input.fromAudio ? "veio de AUDIO (pode haver erro de transcricao)" : "foi DIGITADA";
  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 60,
    system: CLASSIFY_REPLY_SYSTEM,
    tools: [CLASSIFY_REPLY_TOOL],
    tool_choice: { type: "tool", name: "classify_reply" },
    messages: [{ role: "user", content: `Pergunta aberta: ${input.questionText}\nOpcoes:\n${options}\n\nResposta do cliente (${origin}): "${input.text}"` }],
  });
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return { option: null, confidence: "baixa" };
  const raw = toolUse.input as { option?: string; confidence?: string };
  const option = raw.option === "1" ? 1 : raw.option === "2" ? 2 : raw.option === "3" ? 3 : null;
  return { option, confidence: raw.confidence === "alta" ? "alta" : "baixa" };
}
