import { AppConfig, db, Mensalidade } from '../firestore';
import { buildTxid, gerarPixCopiaECola, gerarPixQrPngBase64 } from './pix';
import { enqueueWhatsapp } from '../tasks/sendWhatsapp';
import { renderTemplate } from '../avisos/template';

/**
 * Garante que a mensalidade tem BR Code + txid gerados e persistidos.
 * Idempotente: reaproveita pixCopiaECola já salvo no documento.
 */
export async function gerarOuAtualizarPix(
  mensalidadeId: string,
  mensalidade: Mensalidade,
  config: AppConfig,
): Promise<{ copiaECola: string; qrPngBase64: string; txid: string }> {
  const txid = mensalidade.pixTxid ?? buildTxid(mensalidade.competencia, mensalidadeId);
  const copiaECola =
    mensalidade.pixCopiaECola ??
    gerarPixCopiaECola({
      chavePix: config.chavePix,
      nomeRecebedor: config.nomeRecebedor,
      cidadeRecebedor: config.cidadeRecebedor,
      valor: mensalidade.valor,
      txid,
      infoAdicional: `Mensalidade ${mensalidade.competencia}`,
    });

  if (!mensalidade.pixTxid || !mensalidade.pixCopiaECola) {
    await db.collection('mensalidades').doc(mensalidadeId).update({
      pixTxid: txid,
      pixCopiaECola: copiaECola,
    });
  }

  const qrPngBase64 = await gerarPixQrPngBase64(copiaECola);
  return { copiaECola, qrPngBase64, txid };
}

export const TEMPLATE_COBRANCA =
  `Olá, {{nome}}! Segue o Pix da mensalidade de {{competencia}} ` +
  `no valor de {{valor}}.\n\n` +
  `Após o pagamento, você pode enviar a foto ou PDF do comprovante aqui mesmo ` +
  `que a baixa é feita automaticamente. Obrigado!\n\n` +
  `Pix copia e cola na mensagem abaixo:`;

export const TEMPLATE_COBRANCA_CAPTION = 'Mensalidade {{competencia}} — {{valor}}';

/**
 * Enfileira o envio da cobrança (imagem QR + texto copia-e-cola) para um telefone.
 * `templates` permite customizar caption/texto via placeholders
 * ({{nome}}, {{competencia}} "MM/AAAA", {{valor}} "R$ X,XX") — default acima.
 */
export async function enviarCobrancaPix(input: {
  telefone: string;
  nomeResponsavel: string;
  copiaECola: string;
  qrPngBase64: string;
  valor: number;
  competencia: string;
  /** Texto livre anexado à mensagem (cobrança manual/consolidada). */
  descricao?: string;
  templates?: { texto?: string; caption?: string };
}): Promise<void> {
  const [ano, mes] = input.competencia.split('-');
  const ctx = {
    nome: input.nomeResponsavel,
    competencia: `${mes}/${ano}`,
    valor: `R$ ${input.valor.toFixed(2).replace('.', ',')}`,
  };
  await enqueueWhatsapp({
    to: input.telefone,
    kind: 'image',
    imageBase64: input.qrPngBase64,
    caption: renderTemplate(input.templates?.caption ?? TEMPLATE_COBRANCA_CAPTION, ctx),
  });
  await enqueueWhatsapp({
    to: input.telefone,
    kind: 'text',
    text:
      renderTemplate(input.templates?.texto ?? TEMPLATE_COBRANCA, ctx) +
      (input.descricao ? `\n${input.descricao}` : ''),
  });
  await enqueueWhatsapp({ to: input.telefone, kind: 'text', text: input.copiaECola });
}
