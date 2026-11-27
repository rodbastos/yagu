import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { REGION, SECRETS, TIMEZONE } from '../config';
import { db, getConfig, Inscrito, Responsavel } from '../firestore';
import { enqueueWhatsapp } from '../tasks/sendWhatsapp';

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

function hojeBrasil(): Date {
  return new Date(new Date().toLocaleString('en-US', { timeZone: TIMEZONE }));
}

/**
 * Rotina diária (09:40): avisa responsável/chefe quando o registro UEB
 * está perto de vencer (30 e 7 dias), vence hoje ou venceu há 3 dias.
 * Também manda um resumo consolidado para o grupo da chefia.
 * O aviso dispara por igualdade de dias — cada marco envia uma única vez
 * para cada data de validade cadastrada.
 */
export const avisoValidadeRegistro = onSchedule(
  {
    region: REGION,
    secrets: SECRETS,
    schedule: '40 9 * * *',
    timeZone: TIMEZONE,
    timeoutSeconds: 300,
  },
  async () => {
    const config = await getConfig();
    const hoje = hojeBrasil();
    const resumo: string[] = [];

    // --- Responsáveis/chefes: aviso no próprio telefone ---
    const respsSnap = await db.collection('responsaveis').get();
    for (const doc of respsSnap.docs) {
      const r = doc.data() as Responsavel;
      if (!r.validadeRegistro) continue;
      const dias = diasParaVencer(r.validadeRegistro, hoje);
      if (dias === null || !deveAvisar(dias)) continue;

      if (r.telefone) {
        await enqueueWhatsapp({
          to: r.telefone,
          kind: 'text',
          text:
            `Olá, ${r.nome}! Seu registro UEB ${prazoValidade(dias)} ` +
            `(vencimento ${formatarData(r.validadeRegistro)}). ` +
            `Providencie a renovação junto à chefia do ${config.nomeGrupo}.`,
        });
      }
      resumo.push(`• ${r.nome} (chefia) — ${prazoValidade(dias)} (${formatarData(r.validadeRegistro)})`);
    }

    // --- Inscritos: aviso aos responsáveis (ou ao próprio jovem, se autopagador) ---
    const inscritosSnap = await db.collection('inscritos').where('ativo', '==', true).get();
    for (const doc of inscritosSnap.docs) {
      const i = doc.data() as Inscrito;
      if (!i.validadeRegistro) continue;
      const dias = diasParaVencer(i.validadeRegistro, hoje);
      if (dias === null || !deveAvisar(dias)) continue;

      const num = i.registroUEB ? ` (nº ${i.registroUEB})` : '';
      const telefones = new Set<string>();
      for (const rid of i.responsavelIds ?? []) {
        const resp = (await db.collection('responsaveis').doc(rid).get()).data() as
          | Responsavel
          | undefined;
        if (resp?.telefone) {
          telefones.add(resp.telefone);
          await enqueueWhatsapp({
            to: resp.telefone,
            kind: 'text',
            text:
              `Olá, ${resp.nome}! O registro UEB de ${i.nome}${num} ${prazoValidade(dias)} ` +
              `(vencimento ${formatarData(i.validadeRegistro)}). ` +
              `Providencie a renovação junto à chefia do ${config.nomeGrupo}.`,
          });
        }
      }
      if (!telefones.size && i.telefone) {
        await enqueueWhatsapp({
          to: i.telefone,
          kind: 'text',
          text:
            `Olá, ${i.nome}! Seu registro UEB${num} ${prazoValidade(dias)} ` +
            `(vencimento ${formatarData(i.validadeRegistro)}). ` +
            `Providencie a renovação junto à chefia do ${config.nomeGrupo}.`,
        });
        telefones.add(i.telefone);
      }
      resumo.push(
        `• ${i.nome} (${i.ramo}) — ${prazoValidade(dias)} (${formatarData(i.validadeRegistro)})` +
          (telefones.size ? '' : ' ⚠️ sem contato'),
      );
    }

    // --- Resumo consolidado para a chefia ---
    if (resumo.length && config.grupoChefiaJid) {
      await enqueueWhatsapp({
        to: config.grupoChefiaJid,
        kind: 'text',
        text: `📋 *Validade de registro UEB — ${config.nomeGrupo}*\n\n${resumo.join('\n')}`,
      });
    }

    logger.info(`avisoValidadeRegistro executado: ${resumo.length} registro(s) nos marcos de aviso`);
  },
);
