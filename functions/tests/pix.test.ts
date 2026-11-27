import { describe, expect, it } from 'vitest';
import { hasError, parsePix } from 'pix-utils';
import { buildTxid, gerarPixCopiaECola, gerarPixQrPngBase64 } from '../src/payments/pix';

const base = {
  chavePix: 'grupo@escoteiros.org.br',
  nomeRecebedor: 'GRUPO ESCOTEIRO YAGUARE',
  cidadeRecebedor: 'SAO JOSE DOS CAMPOS',
};

describe('buildTxid', () => {
  it('gera txid no formato YAGU+AAMM+hash, ≤25 chars, [A-Z0-9]', () => {
    const txid = buildTxid('2026-11', 'resp01_2026-11');
    expect(txid).toMatch(/^YAGU2611[A-Z0-9]{10}$/);
    expect(txid.length).toBeLessThanOrEqual(25);
  });

  it('é determinístico e único por mensalidade', () => {
    expect(buildTxid('2026-11', 'resp01_2026-11')).toBe(buildTxid('2026-11', 'resp01_2026-11'));
    expect(buildTxid('2026-11', 'resp01_2026-11')).not.toBe(buildTxid('2026-11', 'resp02_2026-11'));
  });
});

describe('gerarPixCopiaECola', () => {
  it('gera BR Code válido com chave, valor e txid corretos', () => {
    const txid = buildTxid('2026-11', 'resp01_2026-11');
    const brcode = gerarPixCopiaECola({ ...base, valor: 85, txid, infoAdicional: 'Mensalidade 2026-11' });

    expect(brcode.startsWith('000201')).toBe(true);
    const parsed = parsePix(brcode);
    expect(hasError(parsed)).toBe(false);
    if (!hasError(parsed)) {
      expect(String(parsed.type).toUpperCase()).toBe('STATIC');
      expect(parsed.pixKey).toBe(base.chavePix);
      expect(parsed.transactionAmount).toBe(85);
      expect(parsed.txid).toBe(txid);
      expect(parsed.merchantName).toBe(base.nomeRecebedor);
    }
  });
});

describe('gerarPixQrPngBase64', () => {
  it('retorna PNG em base64 sem prefixo data:', async () => {
    const brcode = gerarPixCopiaECola({ ...base, valor: 30, txid: buildTxid('2026-11', 'x_2026-11') });
    const png = await gerarPixQrPngBase64(brcode);
    expect(png).not.toContain('data:');
    // PNG começa com iVBOR em base64.
    expect(png.startsWith('iVBOR')).toBe(true);
  });
});
