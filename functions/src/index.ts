import { setGlobalOptions } from 'firebase-functions/v2';
import { REGION } from './config';

setGlobalOptions({ region: REGION, maxInstances: 10 });

// Webhook da Evolution API
export { evolutionWebhook } from './whatsapp/webhook';

// Fila de envio com rate limiting
export { sendWhatsappTask } from './tasks/sendWhatsapp';

// Rotinas agendadas
export { cobrancaMensal } from './cron/cobrancaMensal';
export { lembretesDiarios } from './cron/lembretes';
export { avisoValidadeRegistro } from './cron/validadeRegistro';
export { resumoSemanalChefia } from './cron/resumoChefia';

// Callables do painel admin
export {
  importInscritos,
  baixarMensalidade,
  reenviarPix,
  convidarInscritosEvento,
  enviarConvitesEvento,
  dashboardStats,
} from './admin/callables';
