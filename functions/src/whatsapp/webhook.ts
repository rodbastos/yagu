import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { REGION, SECRETS, WEBHOOK_SECRET } from '../config';
import {
  db,
  findInscritoByTelefone,
  findResponsavelByTelefone,
  getConfig,
  Timestamp,
} from '../firestore';
import { isGroupCommand, normalizeWebhookPayload, NormalizedMessage } from './normalize';
import { getBase64FromMediaMessage, sendText } from './evolutionClient';
import { ai, geminiFlash } from '../agent/genkit';
import { whatsappReplyFlow } from '../agent/flow';
import { appendHistory } from '../agent/history';
import { analisarComprovante, darBaixaPorComprovante } from '../payments/receipt';
import { darBaixaConvitePorComprovante } from '../payments/convites';
import { enqueueWhatsapp } from '../tasks/sendWhatsapp';

const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Dedup por key.id: retorna true se a mensagem já foi processada.
 */
async function alreadyProcessed(messageId: string): Promise<boolean> {
  const ref = db.collection('processed_messages').doc(messageId);
  try {
    await ref.create({ expireAt: Timestamp.fromMillis(Date.now() + DEDUP_TTL_MS) });
    return false;
  } catch (err: any) {
    if (err?.code === 6 || err?.code === 'already-exists') return true; // ALREADY_EXISTS
    throw err;
  }
}

/**
 * Mídia da mensagem: prefere a embutida no webhook (webhookBase64=true),
 * com fallback para o endpoint da Evolution (depende da store de mensagens).
 */
async function obterMidia(
  msg: NormalizedMessage,
): Promise<{ base64: string; mimetype?: string } | null> {
  if (msg.mediaBase64) return { base64: msg.mediaBase64, mimetype: msg.mediaMimetype };
  return getBase64FromMediaMessage(msg.key);
}

/**
 * Tenta ler a mídia como comprovante e dar baixa.
 * Retorna uma mensagem de resposta pronta, ou null se não era comprovante.
 */
async function tentarBaixaPorComprovante(
  msg: NormalizedMessage,
): Promise<string | null> {
  const media = await obterMidia(msg);
  if (!media?.base64) return null;

  const mime = media.mimetype ?? (msg.mediaKind === 'document' ? 'application/pdf' : 'image/jpeg');
  const extraido = await analisarComprovante(media.base64, mime);
  if (!extraido.isComprovante) return null;

  const responsavel = await findResponsavelByTelefone(msg.senderTelefone);
  if (!responsavel) {
    return 'Recebi uma imagem que parece um comprovante, mas não encontrei seu cadastro. Vou avisar a chefia.';
  }

  const baixada = await darBaixaPorComprovante(responsavel.id, extraido);
  if (baixada) {
    return (
      `Comprovante identificado! ✅ Baixa feita na mensalidade ${baixada.competencia} ` +
      `(R$ ${baixada.valor.toFixed(2)}). Obrigado!`
    );
  }

  // Sem mensalidade correspondente: tenta a taxa de um convite de evento.
  const convite = await darBaixaConvitePorComprovante(responsavel.id, extraido);
  if (convite) {
    return (
      `Comprovante identificado! ✅ Pagamento de R$ ${(convite.convite.valor ?? 0).toFixed(2)} ` +
      `do evento "${convite.evento?.titulo ?? ''}" confirmado para ${convite.convite.nomeConvidado} — ` +
      `presença garantida! Obrigado!`
    );
  }
  // Parece comprovante, mas não casou com nenhuma mensalidade → alerta a chefia.
  const config = await getConfig();
  if (config.grupoChefiaJid) {
    await enqueueWhatsapp({
      to: config.grupoChefiaJid,
      kind: 'text',
      text:
        `⚠️ Comprovante sem match automático.\n` +
        `De: ${responsavel.nome} (${msg.senderTelefone})\n` +
        `Valor lido: R$ ${extraido.valor?.toFixed(2) ?? '?'} — recebedor: ${extraido.recebedor ?? '?'} — E2E: ${extraido.e2eId ?? '?'}\n` +
        `Conferir baixa manual no painel.`,
    });
  }
  return (
    'Recebi seu comprovante, mas não consegui associar a uma mensalidade em aberto ' +
    'automaticamente. Já avisei a chefia para conferir — obrigado!'
  );
}

/**
 * Transcreve um áudio do WhatsApp (ogg/opus) via Gemini.
 * Retorna '' quando não consegue transcrever — o caller decide a resposta.
 */
async function transcreverAudio(base64: string, mimetype: string): Promise<string> {
  // Evolution pode mandar "audio/ogg; codecs=opus" — o Gemini só quer o tipo.
  const mime = mimetype.split(';')[0].trim() || 'audio/ogg';
  try {
    const resp = await ai.generate({
      model: geminiFlash,
      prompt: [
        {
          text:
            'Transcreva exatamente o que foi dito neste áudio, em português. ' +
            'Responda apenas com a transcrição, sem comentários nem formatação. ' +
            'Se não houver fala inteligível, responda com uma string vazia.',
        },
        { media: { contentType: mime, url: `data:${mime};base64,${base64}` } },
      ],
    });
    const transcricao = resp.text.trim();
    if (!transcricao) logger.warn('Transcrição de áudio retornou vazia', { mime });
    return transcricao;
  } catch (err) {
    logger.warn('Falha ao transcrever áudio', err);
    return '';
  }
}

/**
 * Endpoint que recebe os eventos da Evolution API.
 * Configure na instância: WEBHOOK_GLOBAL_URL = <url>?secret=<WEBHOOK_SECRET>
 * com eventos MESSAGES_UPSERT habilitados.
 */
export const evolutionWebhook = onRequest(
  { region: REGION, secrets: SECRETS, timeoutSeconds: 120, memory: '512MiB' },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).send('method not allowed');
      return;
    }
    const secret = req.query.secret ?? req.get('x-webhook-secret');
    if (secret !== WEBHOOK_SECRET.value().trim()) {
      res.status(401).send('unauthorized');
      return;
    }

    const msg = normalizeWebhookPayload(req.body);
    if (!msg) {
      res.status(200).send('ignored');
      return;
    }
    if (msg.isGroup && !isGroupCommand(msg)) {
      res.status(200).send('ignored-group');
      return;
    }
    if (await alreadyProcessed(msg.messageId)) {
      res.status(200).send('duplicate');
      return;
    }

    // Sessão de chat: em grupo o histórico é do grupo (compartilhado entre os
    // chefes que falam com o bot nele); em DM é o telefone do remetente.
    const sessaoId = msg.isGroup ? msg.remoteJid : msg.senderTelefone;
    let autor: string | undefined;

    try {
      const config = await getConfig();
      let text = msg.isGroup ? msg.text.replace(/^!\s*/, '') : msg.text;

      // Comandos de grupo só da chefia.
      if (msg.isGroup) {
        const resp = await findResponsavelByTelefone(msg.senderTelefone);
        if (!resp?.isChefe) {
          res.status(200).send('ignored-not-chefe');
          return;
        }
        autor = resp.nome;
      }

      // Jovem com atendimento desligado → resposta fixa, sem IA.
      // Não intercepta quem também é responsável (ex.: jovem autopagante).
      if (!config.atenderJovens) {
        const [inscrito, resp] = await Promise.all([
          findInscritoByTelefone(msg.senderTelefone),
          findResponsavelByTelefone(msg.senderTelefone),
        ]);
        if (inscrito && !resp) {
          const resposta =
            `Oi, ${inscrito.nome}! Sou o assistente do grupo. Para informações, ` +
            'peça aos seus responsáveis para falar comigo por aqui. 😊';
          await sendText(msg.remoteJid, resposta);
          await appendHistory(sessaoId, msg.text || '(enviou uma mídia)', resposta, autor)
            .catch((e) => logger.warn('Falha ao registrar resposta a jovem', e));
          res.status(200).send('jovem-disabled');
          return;
        }
      }

      // Mídia recebida: tenta baixa por comprovante antes de chamar o agente.
      if (msg.hasMedia) {
        const respostaComprovante = await tentarBaixaPorComprovante(msg);
        if (respostaComprovante) {
          await sendText(msg.remoteJid, respostaComprovante);
          // Esse caminho não passa pelo whatsappReplyFlow — registra a troca
          // no histórico para o modelo ter contexto nos próximos turnos.
          await appendHistory(
            sessaoId,
            msg.text || '(enviou um comprovante)',
            respostaComprovante,
            autor,
          ).catch((e) => logger.warn('Falha ao registrar resposta do comprovante', e));
          res.status(200).send('receipt-processed');
          return;
        }
      }

      // Áudio: transcreve e usa a transcrição como texto da mensagem.
      let mediaNota: string | undefined;
      if (msg.mediaKind === 'audio') {
        const media = await obterMidia(msg);
        if (!media?.base64) {
          logger.warn('Áudio sem base64 — payload da mensagem:', {
            messageId: msg.messageId,
            payloadKeys: Object.keys(req.body?.data?.message ?? {}),
          });
        }
        const transcricao = media?.base64
          ? await transcreverAudio(media.base64, media.mimetype ?? 'audio/ogg')
          : '';
        if (transcricao) {
          text = transcricao;
          mediaNota = 'mensagem do remetente transcrita de um áudio';
        } else {
          mediaNota = 'remetente enviou um áudio que não foi possível transcrever';
        }
      } else if (msg.hasMedia) {
        mediaNota = 'remetente enviou uma mídia que não foi identificada como comprovante';
      }

      const { reply } = await whatsappReplyFlow({
        telefone: msg.senderTelefone,
        sessaoId,
        autor,
        replyTo: msg.remoteJid,
        text:
          text ||
          (msg.mediaKind === 'audio' ? '(enviou um áudio)' : '(enviou uma mídia sem legenda)'),
        pushName: msg.pushName,
        mediaNota,
      });

      await sendText(msg.remoteJid, reply);
      res.status(200).send('ok');
    } catch (err) {
      logger.error('Erro processando webhook', err);
      // Avisa o remetente — falha no envio não pode derrubar o 200.
      if (!res.headersSent) {
        const respostaErro =
          'Desculpe, tive um problema para processar sua mensagem. ' +
          'Tente novamente em instantes — se persistir, avise a chefia.';
        await sendText(msg.remoteJid, respostaErro)
          .catch((sendErr) => logger.warn('Falha ao enviar mensagem de erro', sendErr));
        await appendHistory(sessaoId, msg.text || '(enviou uma mídia)', respostaErro, autor)
          .catch((e) => logger.warn('Falha ao registrar mensagem de erro', e));
      }
      // 200 para não gerar reentregas em loop da Evolution.
      res.status(200).send('error');
    }
  },
);

