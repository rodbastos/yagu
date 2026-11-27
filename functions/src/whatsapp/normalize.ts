/**
 * Normalização pura do payload MESSAGES_UPSERT da Evolution API v2.
 * Separada do webhook para ser testável sem Firestore/Functions.
 */

export interface NormalizedMessage {
  /** "5512..." (privado) ou "1203...@g.us" (grupo). */
  remoteJid: string;
  /** JID de quem enviou (em grupos, é o participant). */
  senderJid: string;
  /** Apenas dígitos — chave de busca das personas. */
  senderTelefone: string;
  isGroup: boolean;
  messageId: string;
  pushName?: string;
  text: string;
  hasMedia: boolean;
  /** 'audio' é transcrito no webhook; 'other' (vídeo/figurinha) é ignorado. */
  mediaKind?: 'image' | 'document' | 'audio' | 'other';
  /** key completo para baixar mídia depois. */
  key: { id: string; remoteJid: string; fromMe: boolean; participant?: string };
}

/** Prefixo que dispara comandos do bot dentro de grupos (ex.: "!evento ..."). */
export const GROUP_COMMAND_PREFIX = '!';

type RawMessage = Record<string, any>;

function extractText(message: RawMessage): string {
  return (
    message?.conversation ??
    message?.extendedTextMessage?.text ??
    message?.imageMessage?.caption ??
    message?.documentMessage?.caption ??
    ''
  ).trim();
}

function mediaKind(message: RawMessage): 'image' | 'document' | 'audio' | 'other' | undefined {
  if (message?.imageMessage) return 'image';
  if (message?.documentMessage) return 'document';
  if (message?.audioMessage) return 'audio';
  if (message?.videoMessage || message?.stickerMessage) return 'other';
  return undefined;
}

/**
 * Converte o payload bruto em NormalizedMessage, ou retorna null quando a
 * mensagem deve ser ignorada (evento errado, fromMe, protocolo, vazia).
 */
export function normalizeWebhookPayload(payload: RawMessage): NormalizedMessage | null {
  if (payload?.event !== 'messages.upsert') return null;
  const data = payload.data;
  const key = data?.key;
  const message = data?.message;
  if (!key?.remoteJid || !key?.id || !message) return null;
  if (key.fromMe) return null;
  // Mensagens de protocolo/sistema não têm conteúdo útil.
  if (message.protocolMessage || message.reactionMessage) return null;

  const remoteJid: string = key.remoteJid;
  const isGroup = remoteJid.endsWith('@g.us');
  const senderJid: string = isGroup ? (key.participant ?? remoteJid) : remoteJid;
  const senderTelefone = senderJid.replace(/@.*$/, '').replace(/\D/g, '');

  const text = extractText(message);
  const kind = mediaKind(message);
  // hasMedia só cobre imagem/documento: são os únicos que entram no fluxo
  // de comprovante. Áudio segue para transcrição; 'other' é descartado.
  const hasMedia = kind === 'image' || kind === 'document';

  if (!text && !hasMedia && kind !== 'audio') return null;
  if (!senderTelefone && !isGroup) return null;

  return {
    remoteJid,
    senderJid,
    senderTelefone,
    isGroup,
    messageId: key.id,
    pushName: data.pushName,
    text,
    hasMedia,
    mediaKind: kind,
    key: {
      id: key.id,
      remoteJid,
      fromMe: Boolean(key.fromMe),
      participant: key.participant,
    },
  };
}

/**
 * Regra de resposta em grupos: só processa mensagens com prefixo "!" —
 * o restante é conversa normal e deve ser ignorado.
 */
export function isGroupCommand(msg: NormalizedMessage): boolean {
  return msg.isGroup && msg.text.startsWith(GROUP_COMMAND_PREFIX);
}
