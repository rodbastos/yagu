import { createHash } from 'node:crypto';
import QRCode from 'qrcode';
import { createStaticPix, hasError } from 'pix-utils';

/**
 * Gera o txid da cobrança: "YAGU" + AAMM da competência + 10 chars de hash.
 * Total: 18 caracteres, somente [A-Z0-9] — dentro do limite de 25 do Pix.
 */
export function buildTxid(competencia: string, mensalidadeId: string): string {
  const aamm = competencia.replace(/-/g, '').slice(2); // "2026-11" -> "2611"
  const hash = createHash('sha1')
    .update(mensalidadeId)
    .digest('hex')
    .slice(0, 10)
    .toUpperCase();
  return `YAGU${aamm}${hash}`;
}

/**
 * Txid da cobrança de evento: "YAGUEVT" + 10 chars de hash do convite.
 * Total: 17 caracteres — dentro do limite de 25 do Pix.
 */
export function buildTxidEvento(conviteId: string): string {
  const hash = createHash('sha1')
    .update(conviteId)
    .digest('hex')
    .slice(0, 10)
    .toUpperCase();
  return `YAGUEVT${hash}`;
}

export interface PixChargeInput {
  chavePix: string;
  nomeRecebedor: string;
  cidadeRecebedor: string;
  valor: number;
  txid: string;
  /** Texto curto exibido no app do pagador, ex.: "Mensalidade 2026-11". */
  infoAdicional?: string;
}

/**
 * Monta o BR Code (Pix copia e cola) estático com valor e txid.
 * Funciona com qualquer chave Pix — inclusive a da Caixa, sem API bancária.
 */
export function gerarPixCopiaECola(input: PixChargeInput): string {
  const pix = createStaticPix({
    pixKey: input.chavePix,
    merchantName: input.nomeRecebedor.slice(0, 25),
    merchantCity: input.cidadeRecebedor.slice(0, 15),
    transactionAmount: input.valor,
    txid: input.txid,
    infoAdicional: input.infoAdicional,
  });
  if (hasError(pix)) {
    throw new Error('Falha ao gerar BR Code Pix: parâmetros inválidos');
  }
  return pix.toBRCode();
}

/** Renderiza o BR Code como PNG base64 (sem prefixo data:). */
export async function gerarPixQrPngBase64(brCode: string): Promise<string> {
  const dataUrl = await QRCode.toDataURL(brCode, {
    width: 512,
    margin: 2,
    errorCorrectionLevel: 'M',
  });
  return dataUrl.replace(/^data:image\/png;base64,/, '');
}
