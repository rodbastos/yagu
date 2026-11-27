import { getFunctions } from 'firebase-admin/functions';
import { logger } from 'firebase-functions';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { REGION, SECRETS } from '../config';
import { sendImage, sendText } from '../whatsapp/evolutionClient';
import { appendSent } from '../agent/history';
import { normalizarTelefone } from '../firestore';

/** Chave da sessão do destinatário: telefone (dígitos com DDI) ou Jid do grupo. */
function sessaoDestinatario(to: string): string | null {
  if (to.endsWith('@g.us')) return to;
  const digits = to.split('@')[0].replace(/\D/g, '');
  return digits ? normalizarTelefone(digits) : null;
}

/**
 * Registra o envio no histórico do destinatário para o modelo saber que a
 * mensagem já foi enviada. Melhor esforço: falha aqui não pode reprocessar a
 * task, senão a mensagem seria enviada de novo no WhatsApp.
 */
async function registrarEnvio(to: string, text: string): Promise<void> {
  const sessaoId = sessaoDestinatario(to);
  if (!sessaoId) return;
  await appendSent(sessaoId, text).catch((e) =>
    logger.warn('Falha ao registrar envio no histórico', { to, e }),
  );
}

export interface WhatsappTaskPayload {
  /** "5512..." para privado ou "...@g.us" para grupo. */
  to: string;
  kind: 'text' | 'image';
  text?: string;
  /** Base64 puro ou dataURL (somente kind === 'image'). */
  imageBase64?: string;
  caption?: string;
}

/**
 * Fila de saída de mensagens WhatsApp.
 * maxDispatchesPerSecond ≈ 0.3 => ~1 mensagem a cada 3,3s, para não
 * estressar o número no envio em massa (cobranças, avisos a ramos).
 */
export const sendWhatsappTask = onTaskDispatched<WhatsappTaskPayload>(
  {
    region: REGION,
    secrets: SECRETS,
    rateLimits: {
      maxDispatchesPerSecond: 0.3,
      maxConcurrentDispatches: 1,
    },
    retryConfig: {
      maxAttempts: 5,
      minBackoffSeconds: 30,
    },
  },
  async (req) => {
    const { to, kind, text, imageBase64, caption } = req.data;
    if (kind === 'image') {
      if (!imageBase64) throw new Error('payload image sem imageBase64');
      await sendImage(to, imageBase64, caption ?? text);
      await registrarEnvio(to, caption ?? text ?? '(enviou uma imagem)');
      return;
    }
    if (!text) throw new Error('payload text sem text');
    await sendText(to, text);
    await registrarEnvio(to, text);
  },
);

/** Enfileira uma mensagem de saída. `delaySeconds` adia a entrega se necessário. */
export async function enqueueWhatsapp(
  payload: WhatsappTaskPayload,
  delaySeconds = 0,
): Promise<void> {
  const queue = getFunctions().taskQueue(
    `locations/${REGION}/functions/sendWhatsappTask`,
  );
  await queue.enqueue(payload, {
    scheduleDelaySeconds: delaySeconds > 0 ? delaySeconds : undefined,
  });
}

