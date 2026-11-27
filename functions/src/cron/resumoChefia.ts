import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { REGION, SECRETS, TIMEZONE } from '../config';
import { competenciaAtual, ConviteEvento, db, getConfig, Evento, Mensalidade, Timestamp } from '../firestore';
import { enqueueWhatsapp } from '../tasks/sendWhatsapp';

/**
 * Resumo semanal para a chefia — segunda-feira 08:00.
 * Envia próximos eventos + situação das mensalidades do mês corrente.
 */
export const resumoSemanalChefia = onSchedule(
  {
    region: REGION,
    secrets: SECRETS,
    schedule: '0 8 * * 1',
    timeZone: TIMEZONE,
    timeoutSeconds: 300,
  },
  async () => {
    const config = await getConfig();
    if (!config.grupoChefiaJid) {
      logger.warn('resumoSemanalChefia: grupoChefiaJid não configurado');
      return;
    }

    // Eventos dos próximos 14 dias.
    const limite = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    const eventosSnap = await db
      .collection('eventos')
      .where('dataInicio', '>=', Timestamp.now())
      .where('dataInicio', '<=', Timestamp.fromDate(limite))
      .orderBy('dataInicio', 'asc')
      .get();
    const linhasEventos = await Promise.all(
      eventosSnap.docs.map(async (d) => {
        const e = d.data() as Evento;
        const cv = await db.collection('convites_evento').where('eventoId', '==', d.id).get();
        let extra = '';
        if (cv.size) {
          const convites = cv.docs.map((c) => c.data() as ConviteEvento);
          const conf = convites.filter((c) => c.rsvp === 'CONFIRMADO').length;
          const pagos = convites.filter((c) => c.pagamento === 'PAGO').length;
          extra = ` — ${conf}/${cv.size} confirmados${pagos ? `, ${pagos} pagos` : ''}`;
        }
        return `• ${e.dataInicio.toDate().toLocaleDateString('pt-BR')} — ${e.titulo}${extra}`;
      }),
    );

    // Mensalidades da competência atual.
    const competencia = competenciaAtual();
    const mensSnap = await db
      .collection('mensalidades')
      .where('competencia', '==', competencia)
      .get();
    let pagas = 0;
    let pendentes = 0;
    let atrasadas = 0;
    let aberto = 0;
    mensSnap.docs.forEach((d) => {
      const m = d.data() as Mensalidade;
      if (m.status === 'PAGO') pagas++;
      else if (m.status === 'ATRASADO') {
        atrasadas++;
        aberto += m.valor;
      } else {
        pendentes++;
        aberto += m.valor;
      }
    });

    const texto =
      `📊 *Resumo semanal — ${config.nomeGrupo}*\n\n` +
      `*Eventos (14 dias):*\n${linhasEventos.length ? linhasEventos.join('\n') : '• nenhum evento'}\n\n` +
      `*Mensalidades ${competencia}:*\n` +
      `• Pagas: ${pagas}\n• Pendentes: ${pendentes}\n• Atrasadas: ${atrasadas}\n` +
      `• Em aberto: R$ ${aberto.toFixed(2).replace('.', ',')}`;

    await enqueueWhatsapp({ to: config.grupoChefiaJid, kind: 'text', text: texto });
    logger.info('resumoSemanalChefia enviado');
  },
);
