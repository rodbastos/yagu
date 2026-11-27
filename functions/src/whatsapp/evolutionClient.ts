import { logger } from 'firebase-functions';
import { EVOLUTION_API_KEY, EVOLUTION_BASE_URL, EVOLUTION_INSTANCE } from '../config';

interface EvolutionRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
}

async function evolutionRequest<T = any>(path: string, options: EvolutionRequestOptions = {}): Promise<T> {
  const baseUrl = EVOLUTION_BASE_URL.value().trim().replace(/\/$/, '');
  const instance = EVOLUTION_INSTANCE.value();
  const res = await fetch(`${baseUrl}${path.replace('{instance}', instance)}`, {
    method: options.method ?? 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: EVOLUTION_API_KEY.value().trim(),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Evolution API ${res.status} em ${path}: ${text.slice(0, 300)}`);
  }
  return (await res.json().catch(() => ({}))) as T;
}

/** Envia texto para um telefone ("5512...") ou grupo ("...@g.us"). */
export async function sendText(to: string, text: string): Promise<void> {
  await evolutionRequest('/message/sendText/{instance}', {
    body: { number: to, text },
  });
}

/**
 * Envia imagem (base64, com ou sem prefixo data:) para telefone ou grupo.
 */
export async function sendImage(to: string, imageBase64: string, caption?: string): Promise<void> {
  const media = imageBase64.replace(/^data:image\/\w+;base64,/, '');
  await evolutionRequest('/message/sendMedia/{instance}', {
    body: {
      number: to,
      mediatype: 'image',
      mimetype: 'image/png',
      fileName: 'qrcode-pix.png',
      media,
      caption: caption ?? '',
    },
  });
}

export interface MediaMessageKey {
  id: string;
  remoteJid: string;
  fromMe: boolean;
  participant?: string;
}

/**
 * Baixa o conteúdo base64 de uma mensagem de mídia recebida
 * (foto/PDF de comprovante enviado pelo pai, por exemplo).
 */
export async function getBase64FromMediaMessage(
  key: MediaMessageKey,
): Promise<{ base64: string; mimetype?: string } | null> {
  try {
    const res = await evolutionRequest<{ base64?: string; mimetype?: string }>(
      '/chat/getBase64FromMediaMessage/{instance}',
      { body: { message: { key }, convertToMp4: false } },
    );
    if (!res?.base64) {
      logger.warn('getBase64FromMediaMessage: resposta sem base64', {
        messageId: key.id,
        resposta: JSON.stringify(res).slice(0, 500),
      });
      return null;
    }
    const base64 = res.base64.replace(/^data:[^;]+;base64,/, '');
    return { base64, mimetype: res.mimetype };
  } catch (err) {
    logger.warn('getBase64FromMediaMessage falhou', { messageId: key.id, err });
    return null;
  }
}
