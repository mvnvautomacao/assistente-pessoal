import express from "express";
import path from "path";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { config } from "./config";
import { webhookRouter } from "./whatsapp/webhook";
import { adminRouter } from "./admin";
import { dashboardRouter } from "./dashboard";
import { startReminderScheduler } from "./reminders/scheduler";
import { startExpenseReportScheduler } from "./expenses/reportScheduler";
import { startCardInvoiceScheduler } from "./expenses/cardInvoiceScheduler";
import { startCardInvoiceDueScheduler } from "./expenses/cardInvoiceDueScheduler";
import { startEventReminderScheduler } from "./events/reminderScheduler";
import { startRecurringExpenseScheduler } from "./expenses/recurringScheduler";
import { startBillAlertScheduler } from "./bills/scheduler";
import { startActivityLogCleanup } from "./activity/cleanupJob";
import { checkVolumeAtStartup } from "./storage/volumeAlert";
import { startNoExpenseReminderScheduler } from "./expenses/noExpenseReminderScheduler";
import { startPendingCleanup } from "./pending/cleanup";
import { startDailyJobRunner } from "./scheduler/dailyJobs";
import "./db";

// incidente real: uma rota sem try/catch chamou a Evolution API, ela recusou o
// pedido, e o erro (promise rejeitada sem handler) derrubou o processo INTEIRO
// -- ninguem mais conseguia usar o bot ate o container reiniciar sozinho.
// Isso protege contra qualquer descuido futuro (aqui ou em qualquer rota) que
// esqueça um try/catch: loga o erro em vez de matar o servidor pra todo mundo
// por causa de UMA requisicao. Nao susbtitui tratar o erro direito na rota
// (perde a resposta certa pro usuario daquela requisicao), so evita que vire
// uma queda geral.
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection (processo continua rodando):", reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception (processo continua rodando):", err);
});

const app = express();
// necessario pro Express enxergar corretamente req.secure/x-forwarded-proto
// atras do proxy reverso do Coolify (Traefik) -- sem isso, o cookie de sessao
// com secure:true nunca seria aceito pelo navegador em producao.
app.set("trust proxy", 1);
// achado da auditoria: sem CSP/HSTS/X-Frame-Options/X-Content-Type-Options
// nas respostas, e o header X-Powered-By vazando a stack. CSP fica desligado
// de proposito -- o dashboard usa <style> e atributos onsubmit/onclick
// inline por todo canto, e a politica padrao do helmet bloquearia tudo isso
// (quebraria o site inteiro pra ganhar uma protecao que exigiria reescrever
// o dashboard inteiro pra nonce/hash). As outras protecoes (HSTS, no-sniff,
// no-frame, esconder X-Powered-By) vem de graca, sem risco de quebrar nada.
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cookieParser());
// limite padrao (100kb) serve bem pros formularios do dashboard/admin -- o
// limite maior de 25mb (pra foto/audio em base64 vindo da Evolution API) fica
// SO na rota do webhook (ver whatsapp/webhook.ts), nao mais global. Antes,
// /dashboard/login, /admin/login e toda rota do dashboard tambem aceitavam
// payload de ate 25mb sem motivo, ampliando a superficie de negacao de
// servico por banda/memoria justamente nas rotas de autenticacao.
app.use(express.urlencoded({ extended: true }));
// manifest.json, icones e o service worker do dashboard-como-PWA. process.cwd()
// e a raiz do projeto tanto local (npm run dev) quanto no container (WORKDIR
// /app no Dockerfile) -- a pasta public/ nunca passa pelo build do tsc, so e
// copiada junto no `COPY . .` do Dockerfile.
app.use(express.static(path.join(process.cwd(), "public")));
app.use(webhookRouter);
app.use(adminRouter);
app.use(dashboardRouter);

app.get("/health", (_req, res) => res.send("ok"));

app.listen(config.port, () => {
  console.log(`Servidor rodando na porta ${config.port}`);
  startReminderScheduler();
  startExpenseReportScheduler();
  startCardInvoiceScheduler();
  startCardInvoiceDueScheduler();
  startEventReminderScheduler();
  startRecurringExpenseScheduler();
  startBillAlertScheduler();
  startActivityLogCleanup();
  startNoExpenseReminderScheduler();
  startPendingCleanup();
  // por ultimo: as rotinas diarias acima so se registram; este cron por minuto as executa e recupera o que o servidor perdeu
  startDailyJobRunner();
  // confere se o banco esta em volume persistente (Card 22); so avisa, nunca bloqueia a subida
  void checkVolumeAtStartup();
});
