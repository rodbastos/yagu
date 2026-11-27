import { getFunctions } from 'firebase-admin/functions';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { REGION, SECRETS } from '../config';
import { sendImage, sendText } from '../whatsapp/evolutionClient';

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
      return;
    }
    if (!text) throw new Error('payload text sem text');
    await sendText(to, text);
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

