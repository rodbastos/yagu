/** Dias relativos ao vencimento em que o aviso é disparado (0 = no dia; negativo = já vencido). */
export const DIAS_AVISO_REGISTRO = [30, 7, 0, -3];

const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * Dias até o vencimento do registro ("AAAA-MM-DD") a partir de `base`.
 * Negativo = já vencido. Retorna null se a data for inválida.
 */
export function diasParaVencer(validade: string, base: Date): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(validade.trim());
  if (!m) return null;
  const alvo = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const hoje = Date.UTC(base.getFullYear(), base.getMonth(), base.getDate());
  return Math.round((alvo - hoje) / DIA_MS);
}

export function deveAvisar(dias: number): boolean {
  return DIAS_AVISO_REGISTRO.includes(dias);
}

/** "vence em 30 dias" | "vence hoje" | "venceu há 3 dias" */
export function prazoValidade(dias: number): string {
  if (dias > 0) return `vence em ${dias} dia${dias === 1 ? '' : 's'}`;
  if (dias === 0) return 'vence hoje';
  const n = -dias;
  return `venceu há ${n} dia${n === 1 ? '' : 's'}`;
}

/** "2027-03-31" → "31/03/2027". */
export function formatarData(iso: string): string {
  const [ano, mes, dia] = iso.split('-');
  return `${dia}/${mes}/${ano}`;
}

/**
 * Normaliza uma data de registro para ISO "AAAA-MM-DD".
 * Aceita "AAAA-MM-DD" e "DD/MM/AAAA" (ou "DD-MM-AAAA"). Retorna null se inválida.
 */
export function parseDataRegistro(valor: string): string | null {
  const s = valor.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const br = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(s);
  const [ano, mes, dia] = iso
    ? [+iso[1], +iso[2], +iso[3]]
    : br
      ? [+br[3], +br[2], +br[1]]
      : [0, 0, 0];
  if (!ano) return null;
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) {
    return null;
  }
  const p = (n: number) => String(n).padStart(2, '0');
  return `${ano}-${p(mes)}-${p(dia)}`;
}
