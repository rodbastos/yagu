import { setGlobalOptions } from 'firebase-functions/v2';
import { REGION } from './config';

setGlobalOptions({ region: REGION, maxInstances: 10 });

// Webhook da Evolution API
export { evolutionWebhook } from './whatsapp/webhook';

// Fila de envio com rate limiting
export { sendWhatsappTask } from './tasks/sendWhatsapp';

// Rotinas agendadas — dispatcher único; rotinas e avisos vivem na coleção `avisos`
export { avisosAgendados } from './cron/avisosAgendados';

// Callables do painel admin
export {
  importInscritos,
  baixarMensalidade,
  criarMensalidade,
  excluirMensalidade,
  reenviarPix,
  convidarInscritosEvento,
  enviarConvitesEvento,
  dashboardStats,
} from './admin/callables';
