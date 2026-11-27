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
import { whatsappReplyFlow } from '../agent/flow';
import { analisarComprovante, darBaixaPorComprovante } from '../payments/receipt';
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
 * Tenta ler a mídia como comprovante e dar baixa.
 * Retorna uma mensagem de resposta pronta, ou null se não era comprovante.
 */
async function tentarBaixaPorComprovante(
  msg: NormalizedMessage,
): Promise<string | null> {
  const media = await getBase64FromMediaMessage(msg.key);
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

    try {
      const config = await getConfig();
      const text = msg.isGroup ? msg.text.replace(/^!\s*/, '') : msg.text;

      // Comandos de grupo só da chefia.
      if (msg.isGroup) {
        const resp = await findResponsavelByTelefone(msg.senderTelefone);
        if (!resp?.isChefe) {
          res.status(200).send('ignored-not-chefe');
          return;
        }
      }

      // Jovem com atendimento desligado → resposta fixa, sem IA.
      // Não intercepta quem também é responsável (ex.: jovem autopagante).
      if (!config.atenderJovens) {
        const [inscrito, resp] = await Promise.all([
          findInscritoByTelefone(msg.senderTelefone),
          findResponsavelByTelefone(msg.senderTelefone),
        ]);
        if (inscrito && !resp) {
          await sendText(
            msg.remoteJid,
            `Oi, ${inscrito.nome}! Sou o assistente do grupo. Para informações, ` +
              'peça aos seus responsáveis para falar comigo por aqui. 😊',
          );
          res.status(200).send('jovem-disabled');
          return;
        }
      }

      // Mídia recebida: tenta baixa por comprovante antes de chamar o agente.
      if (msg.hasMedia) {
        const respostaComprovante = await tentarBaixaPorComprovante(msg);
        if (respostaComprovante) {
          await sendText(msg.remoteJid, respostaComprovante);
          res.status(200).send('receipt-processed');
          return;
        }
      }

      const { reply } = await whatsappReplyFlow({
        telefone: msg.senderTelefone,
        replyTo: msg.remoteJid,
        text: text || '(enviou uma mídia sem legenda)',
        pushName: msg.pushName,
        mediaNota: msg.hasMedia
          ? 'remetente enviou uma mídia que não foi identificada como comprovante'
          : undefined,
      });

      await sendText(msg.remoteJid, reply);
      res.status(200).send('ok');
    } catch (err) {
      logger.error('Erro processando webhook', err);
      // 200 para não gerar reentregas em loop da Evolution.
      res.status(200).send('error');
    }
  },
);

