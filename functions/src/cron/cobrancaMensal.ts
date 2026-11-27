import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { REGION, SECRETS, TIMEZONE } from '../config';
import {
  competenciaAtual,
  db,
  getConfig,
  Inscrito,
  Mensalidade,
  Responsavel,
  Timestamp,
} from '../firestore';
import { gerarOuAtualizarPix, enviarCobrancaPix } from '../payments/cobranca';

function dataVencimento(competencia: string, dia: number): Timestamp {
  const [ano, mes] = competencia.split('-').map(Number);
  return Timestamp.fromDate(new Date(ano, mes - 1, dia, 12, 0, 0));
}

/**
 * Cobrança mensal: roda todo dia às 09:00 e, no dia configurado
 * (config.diaCobranca), cria a mensalidade do mês para cada responsável
 * com inscritos ativos e enfileira o envio do QR Code Pix.
 *
 * docId = "{responsavelId}_{competencia}" → idempotente em reexecuções.
 */
export const cobrancaMensal = onSchedule(
  {
    region: REGION,
    secrets: SECRETS,
    schedule: '0 9 * * *',
    timeZone: TIMEZONE,
    memory: '512MiB',
    timeoutSeconds: 540,
  },
  async () => {
    const config = await getConfig();
    const hoje = new Date(
      new Date().toLocaleString('en-US', { timeZone: TIMEZONE }),
    ).getDate();
    if (hoje !== config.diaCobranca) return;

    const competencia = competenciaAtual();
    const inscritosSnap = await db.collection('inscritos').where('ativo', '==', true).get();

    // Soma o valor por responsável (um inscrito pode ter mais de um responsável;
    // cobramos apenas o primeiro da lista para não duplicar).
    const porResponsavel = new Map<string, number>();
    inscritosSnap.docs.forEach((d) => {
      const i = d.data() as Inscrito;
      const rid = i.responsavelIds?.[0];
      if (!rid) return;
      const valor = i.valorMensalidade ?? config.valorMensalidadePadrao;
      porResponsavel.set(rid, (porResponsavel.get(rid) ?? 0) + valor);
    });

    let criadas = 0;
    for (const [responsavelId, valor] of porResponsavel) {
      const docId = `${responsavelId}_${competencia}`;
      const ref = db.collection('mensalidades').doc(docId);
      try {
        await ref.create({
          responsavelId,
          competencia,
          valor,
          status: 'PENDENTE',
          vencimento: dataVencimento(competencia, config.diaVencimento),
          criadoEm: Timestamp.now(),
        } satisfies Omit<Mensalidade, 'pixTxid' | 'pixCopiaECola'>);
      } catch (err: any) {
        if (err?.code === 6 || err?.code === 'already-exists') continue; // já existe
        throw err;
      }

      const respSnap = await db.collection('responsaveis').doc(responsavelId).get();
      const resp = respSnap.data() as Responsavel | undefined;
      if (!resp?.telefone) continue;

      const mensalidade = (await ref.get()).data() as Mensalidade;
      const { copiaECola, qrPngBase64 } = await gerarOuAtualizarPix(docId, mensalidade, config);
      await enviarCobrancaPix({
        telefone: resp.telefone,
        nomeResponsavel: resp.nome,
        copiaECola,
        qrPngBase64,
        valor,
        competencia,
      });
      criadas++;
    }
    logger.info(`cobrancaMensal ${competencia}: ${criadas} cobranças criadas/enviadas`);
  },
);
