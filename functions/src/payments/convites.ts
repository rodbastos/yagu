import {
  AppConfig,
  ConviteEvento,
  db,
  Evento,
  findOrCreateResponsavel,
  Inscrito,
  normalizarTelefone,
  nomeMatch,
  Responsavel,
  Timestamp,
} from '../firestore';
import { buildTxidEvento, gerarPixCopiaECola, gerarPixQrPngBase64 } from './pix';
import { ComprovanteExtraido } from './receipt';
import { enqueueWhatsapp } from '../tasks/sendWhatsapp';

// ---------------------------------------------------------------------------
// Lógica pura
// ---------------------------------------------------------------------------

/**
 * Decide quem confirma/paga o convite. Prefere responsável não-isento; se todos
 * forem isentos, convida o primeiro mesmo assim — a chefia pode dispensar a taxa
 * caso a caso (pagamento → ISENTO). Sem responsável, cai no autopagamento.
 */
export type PagadorConvite =
  | { tipo: 'responsavel'; responsavelId: string }
  | { tipo: 'autopagamento'; telefone: string }
  | { tipo: 'sem-pagador' };

export function escolherPagador(
  inscrito: Pick<Inscrito, 'responsavelIds' | 'telefone'>,
  isentos: ReadonlySet<string>,
): PagadorConvite {
  const ids = inscrito.responsavelIds ?? [];
  const rid = ids.find((id) => !isentos.has(id)) ?? ids[0];
  if (rid) return { tipo: 'responsavel', responsavelId: rid };
  const tel = inscrito.telefone ? normalizarTelefone(inscrito.telefone) : '';
  return tel ? { tipo: 'autopagamento', telefone: tel } : { tipo: 'sem-pagador' };
}

/**
 * Decide se o comprovante extraído dá baixa em algum convite com pagamento
 * pendente. Prioriza valor igual; em empate, o convite mais antigo.
 */
export function matchConviteComprovante(
  extraido: ComprovanteExtraido,
  pendentes: (ConviteEvento & { id: string })[],
): (ConviteEvento & { id: string }) | null {
  if (!extraido.isComprovante || extraido.valor == null || extraido.valor <= 0) {
    return null;
  }
  const candidatos = pendentes
    .filter((c) => c.pagamento === 'PENDENTE' && Math.abs((c.valor ?? 0) - extraido.valor!) < 0.01)
    .sort((a, b) => (a.criadoEm?.toMillis() ?? 0) - (b.criadoEm?.toMillis() ?? 0));
  return candidatos[0] ?? null;
}

// ---------------------------------------------------------------------------
// Leituras
// ---------------------------------------------------------------------------

export async function convitesDoResponsavel(
  responsavelId: string,
): Promise<(ConviteEvento & { id: string })[]> {
  const snap = await db
    .collection('convites_evento')
    .where('responsavelId', '==', responsavelId)
    .get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as ConviteEvento) }));
}

export async function convitesDoEvento(
  eventoId: string,
): Promise<(ConviteEvento & { id: string })[]> {
  const snap = await db
    .collection('convites_evento')
    .where('eventoId', '==', eventoId)
    .get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as ConviteEvento) }));
}

/** Títulos de eventos por id — para listar convites com contexto. */
export async function titulosEventos(eventoIds: string[]): Promise<Map<string, Evento>> {
  const mapa = new Map<string, Evento>();
  await Promise.all(
    [...new Set(eventoIds)].map(async (id) => {
      const snap = await db.collection('eventos').doc(id).get();
      if (snap.exists) mapa.set(id, snap.data() as Evento);
    }),
  );
  return mapa;
}

/**
 * Resolve um evento pelo nome (parcial) para uso nas tools da chefia.
 * Sem nome, retorna o próximo evento. Com nome, o mais próximo no tempo
 * entre os que casam — em empate o futuro mais próximo.
 */
export async function resolverEvento(
  nome?: string,
): Promise<(Evento & { id: string }) | null> {
  const snap = await db.collection('eventos').orderBy('dataInicio', 'desc').limit(40).get();
  const lista = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Evento) }));
  const agora = Date.now();
  const alvo = nome
    ? lista.filter((e) => nomeMatch(e.titulo, nome))
    : lista.filter((e) => e.dataInicio.toMillis() >= agora - 12 * 60 * 60 * 1000);
  return (
    alvo.sort(
      (a, b) =>
        Math.abs(a.dataInicio.toMillis() - agora) - Math.abs(b.dataInicio.toMillis() - agora),
    )[0] ?? null
  );
}

// ---------------------------------------------------------------------------
// Criação de convites (idempotente por eventoId_inscritoId|chefeId)
// ---------------------------------------------------------------------------

export interface ResultadoConvidar {
  criados: number;
  existentes: number;
  /** Nomes sem responsável/telefone para contato. */
  semPagador: string[];
}

export async function adicionarConvidados(
  eventoId: string,
  inscritoIds: string[],
): Promise<ResultadoConvidar> {
  const eventoSnap = await db.collection('eventos').doc(eventoId).get();
  if (!eventoSnap.exists) throw new Error('Evento não encontrado.');
  const evento = eventoSnap.data() as Evento;

  const respsSnap = await db.collection('responsaveis').get();
  const respPorId = new Map(respsSnap.docs.map((d) => [d.id, d.data() as Responsavel]));
  const isentos = new Set(respsSnap.docs.filter((d) => (d.data() as Responsavel).isento).map((d) => d.id));

  const resultado: ResultadoConvidar = { criados: 0, existentes: 0, semPagador: [] };

  for (const inscritoId of inscritoIds) {
    const iSnap = await db.collection('inscritos').doc(inscritoId).get();
    if (!iSnap.exists) continue;
    const inscrito = iSnap.data() as Inscrito;

    const pagador = escolherPagador(inscrito, isentos);
    let responsavelId: string;
    let telefone: string;
    if (pagador.tipo === 'responsavel') {
      responsavelId = pagador.responsavelId;
      telefone = respPorId.get(responsavelId)?.telefone ?? '';
    } else if (pagador.tipo === 'autopagamento') {
      responsavelId = await findOrCreateResponsavel(pagador.telefone, inscrito.nome);
      // Vincula no inscrito — como na cobrancaMensal — para os próximos ciclos.
      await iSnap.ref.update({ responsavelIds: [responsavelId] });
      telefone = pagador.telefone;
    } else {
      resultado.semPagador.push(inscrito.nome);
      continue;
    }
    if (!telefone) {
      resultado.semPagador.push(inscrito.nome);
      continue;
    }

    try {
      await db
        .collection('convites_evento')
        .doc(`${eventoId}_${inscritoId}`)
        .create({
          eventoId,
          inscritoId,
          nomeConvidado: inscrito.nome,
          responsavelId,
          telefone,
          rsvp: 'PENDENTE',
          pagamento: evento.valor ? 'PENDENTE' : 'NAO_EXIGIDO',
          valor: evento.valor ?? null,
          criadoEm: Timestamp.now(),
        } satisfies Omit<ConviteEvento, 'valor'> & { valor: number | null });
      resultado.criados++;
    } catch (err: any) {
      if (err?.code === 6 || err?.code === 'already-exists') {
        resultado.existentes++;
        continue;
      }
      throw err;
    }
  }
  return resultado;
}

/**
 * Convida chefes para um evento — cada chefe é seu próprio pagador e paga por
 * padrão (a chefia pode dispensar caso a caso). Sem `chefeIds`, convida todos
 * os responsáveis com `isChefe`.
 */
export async function adicionarChefes(
  eventoId: string,
  chefeIds?: string[],
): Promise<ResultadoConvidar> {
  const eventoSnap = await db.collection('eventos').doc(eventoId).get();
  if (!eventoSnap.exists) throw new Error('Evento não encontrado.');
  const evento = eventoSnap.data() as Evento;

  const snap = await db.collection('responsaveis').where('isChefe', '==', true).get();
  let chefes = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Responsavel) }));
  if (chefeIds?.length) chefes = chefes.filter((c) => chefeIds.includes(c.id));

  const resultado: ResultadoConvidar = { criados: 0, existentes: 0, semPagador: [] };
  for (const chefe of chefes) {
    if (!chefe.telefone) {
      resultado.semPagador.push(chefe.nome);
      continue;
    }
    try {
      await db
        .collection('convites_evento')
        .doc(`${eventoId}_${chefe.id}`)
        .create({
          eventoId,
          chefeId: chefe.id,
          nomeConvidado: chefe.nome,
          responsavelId: chefe.id,
          telefone: normalizarTelefone(chefe.telefone),
          rsvp: 'PENDENTE',
          pagamento: evento.valor ? 'PENDENTE' : 'NAO_EXIGIDO',
          valor: evento.valor ?? null,
          criadoEm: Timestamp.now(),
        } satisfies Omit<ConviteEvento, 'valor' | 'inscritoId'> & { valor: number | null });
      resultado.criados++;
    } catch (err: any) {
      if (err?.code === 6 || err?.code === 'already-exists') {
        resultado.existentes++;
        continue;
      }
      throw err;
    }
  }
  return resultado;
}

// ---------------------------------------------------------------------------
// Pix do convite
// ---------------------------------------------------------------------------

/** Garante BR Code + txid no convite. Idempotente — reaproveita o que já está salvo. */
export async function gerarOuAtualizarPixConvite(
  convite: ConviteEvento & { id: string },
  evento: Evento,
  config: AppConfig,
): Promise<{ copiaECola: string; qrPngBase64: string; txid: string }> {
  const txid = convite.pixTxid ?? buildTxidEvento(convite.id);
  const copiaECola =
    convite.pixCopiaECola ??
    gerarPixCopiaECola({
      chavePix: config.chavePix,
      nomeRecebedor: config.nomeRecebedor,
      cidadeRecebedor: config.cidadeRecebedor,
      valor: convite.valor ?? 0,
      txid,
      infoAdicional: `Evento ${evento.titulo}`.slice(0, 40),
    });

  if (!convite.pixTxid || !convite.pixCopiaECola) {
    await db.collection('convites_evento').doc(convite.id).update({
      pixTxid: txid,
      pixCopiaECola: copiaECola,
    });
  }

  const qrPngBase64 = await gerarPixQrPngBase64(copiaECola);
  return { copiaECola, qrPngBase64, txid };
}

/** Enfileira QR + copia-e-cola do Pix da taxa do evento. */
export async function enviarPixConvite(input: {
  telefone: string;
  convite: ConviteEvento;
  evento: Evento;
  copiaECola: string;
  qrPngBase64: string;
}): Promise<void> {
  const valorFmt = (input.convite.valor ?? 0).toFixed(2).replace('.', ',');
  await enqueueWhatsapp({
    to: input.telefone,
    kind: 'image',
    imageBase64: input.qrPngBase64,
    caption: `Pix ${input.evento.titulo} — R$ ${valorFmt}`,
  });
  await enqueueWhatsapp({
    to: input.telefone,
    kind: 'text',
    text:
      `Pix do evento "${input.evento.titulo}" para ${input.convite.nomeConvidado} — ` +
      `R$ ${valorFmt}.\n\n` +
      `Após o pagamento, envie a foto ou PDF do comprovante aqui mesmo que a baixa ` +
      `e a confirmação de presença são feitas automaticamente.\n\n` +
      `Pix copia e cola na mensagem abaixo:`,
  });
  await enqueueWhatsapp({ to: input.telefone, kind: 'text', text: input.copiaECola });
}

// ---------------------------------------------------------------------------
// Envio de convites
// ---------------------------------------------------------------------------

export function textoConvite(evento: Evento, convite: ConviteEvento): string {
  const linhas = [
    `🎟️ *Convite — ${evento.titulo}*`,
    `📅 ${evento.dataInicio.toDate().toLocaleDateString('pt-BR')}` +
      (evento.dataFim ? ` a ${evento.dataFim.toDate().toLocaleDateString('pt-BR')}` : ''),
    evento.local ? `📍 ${evento.local}` : null,
    evento.descricao ? `📝 ${evento.descricao}` : null,
    '',
    `Convidado(a): *${convite.nomeConvidado}*`,
  ].filter((l): l is string => l !== null);

  if (convite.pagamento === 'PENDENTE' && convite.valor) {
    linhas.push(
      `Valor por participante: R$ ${convite.valor.toFixed(2).replace('.', ',')} — segue o Pix abaixo. ` +
        `O pagamento já confirma a presença. Se preferir, responda aqui "confirmo" ou "não vamos".`,
    );
  } else {
    linhas.push('Responda aqui mesmo para *confirmar* ou *recusar* a presença.');
  }
  return linhas.join('\n');
}

/**
 * Envia convites por WhatsApp (texto + Pix quando o evento tem valor).
 * Com `conviteId`, reenvia um convite específico; sem ele, envia todos os
 * pendentes que ainda não foram enviados (`enviadoEm` vazio).
 */
export async function enviarConvitesPendentes(
  eventoId: string,
  config: AppConfig,
  conviteId?: string,
): Promise<{ enviados: number }> {
  const eventoSnap = await db.collection('eventos').doc(eventoId).get();
  if (!eventoSnap.exists) throw new Error('Evento não encontrado.');
  const evento = eventoSnap.data() as Evento;

  let convites = await convitesDoEvento(eventoId);
  if (conviteId) {
    convites = convites.filter(
      (c) =>
        c.id === conviteId &&
        (c.rsvp === 'PENDENTE' || (c.rsvp === 'CONFIRMADO' && c.pagamento === 'PENDENTE')),
    );
  } else {
    convites = convites.filter((c) => c.rsvp === 'PENDENTE' && !c.enviadoEm);
  }

  let enviados = 0;
  for (const c of convites) {
    await enqueueWhatsapp({ to: c.telefone, kind: 'text', text: textoConvite(evento, c) });
    if (c.pagamento === 'PENDENTE' && c.valor) {
      const { copiaECola, qrPngBase64 } = await gerarOuAtualizarPixConvite(c, evento, config);
      await enviarPixConvite({ telefone: c.telefone, convite: c, evento, copiaECola, qrPngBase64 });
    }
    await db.collection('convites_evento').doc(c.id).update({ enviadoEm: Timestamp.now() });
    enviados++;
  }
  return { enviados };
}

// ---------------------------------------------------------------------------
// Baixa por comprovante
// ---------------------------------------------------------------------------

/**
 * Baixa o pagamento do convite que casa com o comprovante.
 * O pagamento confirma a presença (rsvp → CONFIRMADO).
 */
export async function darBaixaConvitePorComprovante(
  responsavelId: string,
  extraido: ComprovanteExtraido,
): Promise<{ convite: ConviteEvento & { id: string }; evento: Evento | null } | null> {
  const convites = (await convitesDoResponsavel(responsavelId)).filter(
    (c) => c.pagamento === 'PENDENTE',
  );
  const match = matchConviteComprovante(extraido, convites);
  if (!match) return null;

  await db.collection('convites_evento').doc(match.id).update({
    pagamento: 'PAGO',
    pagoEm: Timestamp.now(),
    comprovanteE2E: extraido.e2eId ?? null,
    rsvp: 'CONFIRMADO',
    respondidoEm: Timestamp.now(),
  });
  const eventoSnap = await db.collection('eventos').doc(match.eventoId).get();
  return {
    convite: { ...match, pagamento: 'PAGO', rsvp: 'CONFIRMADO' },
    evento: eventoSnap.exists ? (eventoSnap.data() as Evento) : null,
  };
}
