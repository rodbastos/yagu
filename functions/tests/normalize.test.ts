import { describe, expect, it } from 'vitest';
import { isGroupCommand, normalizeWebhookPayload } from '../src/whatsapp/normalize';

function payload(overrides: Record<string, any> = {}) {
  return {
    event: 'messages.upsert',
    instance: 'yagu',
    data: {
      key: {
        remoteJid: '5512998887777@s.whatsapp.net',
        fromMe: false,
        id: 'MSG123',
        ...(overrides.key ?? {}),
      },
      pushName: 'Carlos',
      message: overrides.message ?? { conversation: 'oi, qual o valor da mensalidade?' },
      ...overrides.data,
    },
    ...overrides.root,
  };
}

describe('normalizeWebhookPayload', () => {
  it('ignora eventos que não são messages.upsert', () => {
    expect(normalizeWebhookPayload(payload({ root: { event: 'connection.update' } }))).toBeNull();
  });

  it('ignora mensagens enviadas pelo próprio bot (fromMe)', () => {
    expect(normalizeWebhookPayload(payload({ key: { fromMe: true } }))).toBeNull();
  });

  it('ignora mensagens de protocolo/reação', () => {
    expect(normalizeWebhookPayload(payload({ message: { protocolMessage: {} } }))).toBeNull();
    expect(normalizeWebhookPayload(payload({ message: { reactionMessage: {} } }))).toBeNull();
  });

  it('extrai texto e telefone de mensagem privada', () => {
    const m = normalizeWebhookPayload(payload())!;
    expect(m.isGroup).toBe(false);
    expect(m.senderTelefone).toBe('5512998887777');
    expect(m.text).toBe('oi, qual o valor da mensalidade?');
    expect(m.pushName).toBe('Carlos');
  });

  it('lê extendedTextMessage', () => {
    const m = normalizeWebhookPayload(
      payload({ message: { extendedTextMessage: { text: 'quero um pix' } } }),
    )!;
    expect(m.text).toBe('quero um pix');
  });

  it('identifica grupo e participant como remetente', () => {
    const m = normalizeWebhookPayload(
      payload({
        key: {
          remoteJid: '120363000@g.us',
          participant: '5512998887777@s.whatsapp.net',
        },
      }),
    )!;
    expect(m.isGroup).toBe(true);
    expect(m.senderTelefone).toBe('5512998887777');
    expect(isGroupCommand(m)).toBe(false);
  });

  it('detecta comando de grupo com prefixo !', () => {
    const m = normalizeWebhookPayload(
      payload({
        key: { remoteJid: '120363000@g.us', participant: '5512998887777@s.whatsapp.net' },
        message: { conversation: '!novo evento acampamento dia 15' },
      }),
    )!;
    expect(isGroupCommand(m)).toBe(true);
  });

  it('marca imagem como mídia com caption', () => {
    const m = normalizeWebhookPayload(
      payload({ message: { imageMessage: { caption: 'comprovante' } } }),
    )!;
    expect(m.hasMedia).toBe(true);
    expect(m.mediaKind).toBe('image');
    expect(m.text).toBe('comprovante');
  });

  it('aceita áudio sem texto como mediaKind audio (vai para transcrição)', () => {
    const m = normalizeWebhookPayload(
      payload({ message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true } } }),
    )!;
    expect(m.mediaKind).toBe('audio');
    expect(m.hasMedia).toBe(false); // áudio não entra no fluxo de comprovante
    expect(m.text).toBe('');
  });

  it('carrega base64 embutido no webhook (webhookBase64=true)', () => {
    const m = normalizeWebhookPayload(
      payload({
        message: {
          audioMessage: { mimetype: 'audio/ogg; codecs=opus' },
          base64: 'data:audio/ogg;base64,QUJD',
        },
      }),
    )!;
    expect(m.mediaBase64).toBe('QUJD');
    expect(m.mediaMimetype).toBe('audio/ogg');
  });

  it('continua ignorando vídeo e figurinha', () => {
    expect(normalizeWebhookPayload(payload({ message: { videoMessage: {} } }))).toBeNull();
    expect(normalizeWebhookPayload(payload({ message: { stickerMessage: {} } }))).toBeNull();
  });

  it('ignora mensagem vazia sem texto e sem mídia', () => {
    expect(normalizeWebhookPayload(payload({ message: {} }))).toBeNull();
  });
});
