import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { REGION, SECRETS, TIMEZONE } from '../config';
import { db, getConfig, Evento, Mensalidade, Responsavel, Timestamp } from '../firestore';
import { enqueueWhatsapp } from '../tasks/sendWhatsapp';
import { gerarOuAtualizarPix } from '../payments/cobranca';

function hojeBrasil(): Date {
  return new Date(new Date().toLocaleString('en-US', { timeZone: TIMEZONE }));
}

function diasPara(ts: Timestamp, base: Date): number {
  const diff = ts.toDate().getTime() - base.getTime();
  return Math.round(diff / (24 * 60 * 60 * 1000));
}

/**
 * Rotina diária (09:20):
 * 1. Marca como ATRASADO mensalidades pendentes vencidas.
 * 2. Lembrete de vencimento (3 dias antes) e de atraso (3 dias depois).
 * 3. Lembretes de eventos T-7 e T-1 para o grupo de pais.
 */
export const lembretesDiarios = onSchedule(
  {
    region: REGION,
    secrets: SECRETS,
    schedule: '20 9 * * *',
    timeZone: TIMEZONE,
    timeoutSeconds: 540,
  },
  async () => {
    const config = await getConfig();
    const hoje = hojeBrasil();

    // --- 1 e 2: mensalidades ---
    const abertas = await db
      .collection('mensalidades')
      .where('status', 'in', ['PENDENTE', 'ATRASADO'])
      .get();

    for (const doc of abertas.docs) {
      const m = doc.data() as Mensalidade;
      if (!m.vencimento) continue;
      const dias = diasPara(m.vencimento, hoje);

      if (dias < 0 && m.status === 'PENDENTE') {
        await doc.ref.update({ status: 'ATRASADO' });
      }

      const deveLembrar = (dias === 3 && m.status === 'PENDENTE') || dias === -3;
      if (!deveLembrar) continue;

      const resp = (await db.collection('responsaveis').doc(m.responsavelId).get()).data() as
        | Responsavel
        | undefined;
      if (!resp?.telefone) continue;

      const { copiaECola } = await gerarOuAtualizarPix(doc.id, m, config);
      const [ano, mes] = m.competencia.split('-');
      const texto =
        dias > 0
          ? `Olá, ${resp.nome}! Lembrete: a mensalidade ${mes}/${ano} (R$ ${m.valor
              .toFixed(2)
              .replace('.', ',')}) vence em ${dias} dia(s). Pix copia e cola na mensagem abaixo:`
          : `Olá, ${resp.nome}! A mensalidade ${mes}/${ano} (R$ ${m.valor
              .toFixed(2)
              .replace('.', ',')}) está em atraso. Pix copia e cola na mensagem abaixo:`;
      await enqueueWhatsapp({ to: resp.telefone, kind: 'text', text: texto });
      await enqueueWhatsapp({ to: resp.telefone, kind: 'text', text: copiaECola });
    }

    // --- 3: lembretes de eventos T-7 e T-1 ---
    const proximos = await db
      .collection('eventos')
      .where('dataInicio', '>=', Timestamp.now())
      .orderBy('dataInicio', 'asc')
      .limit(20)
      .get();

    for (const doc of proximos.docs) {
      const e = doc.data() as Evento;
      const dias = diasPara(e.dataInicio, hoje);
      if (dias !== 7 && dias !== 1) continue;
      const destino = config.grupoPaisJid ?? config.grupoChefiaJid;
      if (!destino) continue;
      await enqueueWhatsapp({
        to: destino,
        kind: 'text',
        text:
          `📅 ${dias === 7 ? 'Faltam 7 dias' : 'É amanhã'}: *${e.titulo}*` +
          `\nData: ${e.dataInicio.toDate().toLocaleDateString('pt-BR')}` +
          (e.local ? `\nLocal: ${e.local}` : '') +
          (e.descricao ? `\n${e.descricao}` : ''),
      });
    }

    logger.info('lembretesDiarios executado');
  },
);
