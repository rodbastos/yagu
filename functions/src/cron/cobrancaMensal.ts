import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { REGION, SECRETS, TIMEZONE } from '../config';
import {
  competenciaAtual,
  db,
  findOrCreateResponsavel,
  getConfig,
  Inscrito,
  Mensalidade,
  normalizarTelefone,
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
 * Inscrito sem responsável vinculado passa a pagar a própria mensalidade:
 * criamos/reutilizamos um doc em `responsaveis` com o telefone do jovem
 * e gravamos o id em `responsavelIds` — nos meses seguintes ele já entra
 * pelo caminho normal. Sem telefone, o inscrito é ignorado.
 *
 * Responsável marcado como isento (bolsista) nunca é cobrado: usamos o
 * primeiro responsável não-isento da lista, e se todos forem isentos o
 * inscrito não gera mensalidade.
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
    const [inscritosSnap, respsSnap] = await Promise.all([
      db.collection('inscritos').where('ativo', '==', true).get(),
      db.collection('responsaveis').get(),
    ]);
    const isentos = new Set(
      respsSnap.docs.filter((d) => (d.data() as Responsavel).isento).map((d) => d.id),
    );

    // Soma o valor por responsável: cobramos o primeiro não-isento da lista
    // para não duplicar. Inscrito cujos responsáveis são todos isentos (bolsista)
    // não gera mensalidade; sem responsável nenhum, cai no autopagamento.
    const porResponsavel = new Map<string, number>();
    for (const d of inscritosSnap.docs) {
      const i = d.data() as Inscrito;
      const ids = i.responsavelIds ?? [];
      let rid = ids.find((id) => !isentos.has(id));
      if (!rid && ids.length) continue; // todos os responsáveis são isentos
      if (!rid) {
        const tel = i.telefone ? normalizarTelefone(i.telefone) : undefined;
        if (!tel) {
          logger.warn(`cobrancaMensal: inscrito ${d.id} (${i.nome}) sem responsável e sem telefone — ignorado`);
          continue;
        }
        rid = await findOrCreateResponsavel(tel, i.nome);
        if (isentos.has(rid)) continue; // telefone do jovem já está num cadastro isento
        await d.ref.update({ responsavelIds: [rid] });
      }
      const valor = i.valorMensalidade ?? config.valorMensalidadePadrao;
      porResponsavel.set(rid, (porResponsavel.get(rid) ?? 0) + valor);
    }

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
