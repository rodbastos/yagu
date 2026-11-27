import { AppConfig, db, Mensalidade } from '../firestore';
import { buildTxid, gerarPixCopiaECola, gerarPixQrPngBase64 } from './pix';
import { enqueueWhatsapp } from '../tasks/sendWhatsapp';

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

/**
 * Enfileira o envio da cobrança (imagem QR + texto copia-e-cola) para um telefone.
 */
export async function enviarCobrancaPix(input: {
  telefone: string;
  nomeResponsavel: string;
  copiaECola: string;
  qrPngBase64: string;
  valor: number;
  competencia: string;
}): Promise<void> {
  const [ano, mes] = input.competencia.split('-');
  const valorFmt = input.valor.toFixed(2).replace('.', ',');
  await enqueueWhatsapp({
    to: input.telefone,
    kind: 'image',
    imageBase64: input.qrPngBase64,
    caption: `Mensalidade ${mes}/${ano} — R$ ${valorFmt}`,
  });
  await enqueueWhatsapp({
    to: input.telefone,
    kind: 'text',
    text:
      `Olá, ${input.nomeResponsavel}! Segue o Pix da mensalidade de ${mes}/${ano} ` +
      `no valor de R$ ${valorFmt}.\n\n` +
      `Após o pagamento, você pode enviar a foto ou PDF do comprovante aqui mesmo ` +
      `que a baixa é feita automaticamente. Obrigado!\n\n` +
      `Pix copia e cola na mensagem abaixo:`,
  });
  await enqueueWhatsapp({ to: input.telefone, kind: 'text', text: input.copiaECola });
}
