import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { DocumentReference } from 'firebase-admin/firestore';
import { REGION, SECRETS, TIMEZONE } from '../config';
import { Aviso, db, Timestamp } from '../firestore';
import { hojeBrasil, proximoEnvio } from '../avisos/agenda';
import { GERADORES } from '../avisos/rotinas';
import { seedAvisosSistema } from '../avisos/seed';

/**
 * Reivindica um aviso vencido: re-lê em transação, confirma que ainda está
 * ativo e devido, e já grava `ultimoEnvioEm` + o próximo `proximoEnvioEm`
 * (ou desativa, se a recorrência não tem próximo). Evita disparo duplo se a
 * function for reexecutada/retentada. Retorna o aviso se o claim foi feito.
 */
async function claimAviso(ref: DocumentReference): Promise<Aviso | null> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const aviso = snap.data() as Aviso;
    if (!aviso.ativo || !aviso.proximoEnvioEm) return null;
    if (aviso.proximoEnvioEm.toMillis() > Date.now()) return null;
    const proxima = proximoEnvio(aviso.recorrencia, hojeBrasil());
    tx.update(ref, {
      ultimoEnvioEm: Timestamp.now(),
      proximoEnvioEm: proxima,
      ...(proxima ? {} : { ativo: false }),
    });
    return aviso;
  });
}

/**
 * Dispatcher de avisos — roda a cada 10 min e dispara os docs de `avisos`
 * vencidos (`ativo && proximoEnvioEm <= agora`). Substitui as crons fixas:
 * cada rotina de sistema e cada aviso customizado é um doc gerenciável na
 * página de Avisos do admin. A granularidade mínima de agendamento é o
 * intervalo deste sweep (10 min).
 */
export const avisosAgendados = onSchedule(
  {
    region: REGION,
    secrets: SECRETS,
    schedule: '*/10 * * * *',
    timeZone: TIMEZONE,
    memory: '512MiB',
    timeoutSeconds: 540,
  },
  async () => {
    await seedAvisosSistema();
    const snap = await db.collection('avisos').where('ativo', '==', true).get();
    const agora = hojeBrasil();
    let disparados = 0;

    for (const doc of snap.docs) {
      const aviso = doc.data() as Aviso;

      // Bootstrap: doc sem proximoEnvioEm (recriado/reagendado no admin) →
      // calcula e grava; se a recorrência não tem próximo, desativa.
      if (!aviso.proximoEnvioEm) {
        const proxima = proximoEnvio(aviso.recorrencia, agora);
        await doc.ref.update({
          proximoEnvioEm: proxima,
          ...(proxima ? {} : { ativo: false }),
        });
        continue;
      }

      if (aviso.proximoEnvioEm.toMillis() > Date.now()) continue;
      const claimed = await claimAviso(doc.ref);
      if (!claimed) continue;

      const gerador = GERADORES[claimed.tipo];
      if (!gerador) {
        logger.warn(`aviso ${doc.id}: tipo desconhecido "${claimed.tipo}"`);
        continue;
      }
      try {
        await gerador(claimed);
        disparados++;
      } catch (err) {
        logger.error(`aviso ${doc.id} (${claimed.titulo}): falha na execução`, err);
      }
    }

    logger.info(`avisosAgendados executado: ${disparados} aviso(s) disparado(s)`);
  },
);
