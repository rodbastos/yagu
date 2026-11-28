import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { CallableRequest } from 'firebase-functions/v2/https';
import { REGION, SECRETS } from '../config';
import { db, findOrCreateResponsavel, Inscrito, Mensalidade, normalizarTelefone, Responsavel, Timestamp } from '../firestore';
import { getConfig } from '../firestore';
import { gerarOuAtualizarPix, enviarCobrancaPix } from '../payments/cobranca';
import { adicionarChefes, adicionarConvidados, enviarConvitesPendentes } from '../payments/convites';
import { parseDataRegistro } from '../avisos/registro';
import { dataVencimento } from '../avisos/rotinas';

function assertAdmin(req: CallableRequest): void {
  if (!req.auth?.token?.admin) {
    throw new HttpsError('permission-denied', 'Requer usuário com claim admin.');
  }
}

interface ImportLinha {
  nomeInscrito: string;
  ramo: string;
  registroUEB?: string;
  /** Validade do registro UEB — "AAAA-MM-DD" ou "DD/MM/AAAA". */
  validadeRegistro?: string;
  telefoneResponsavel?: string;
  /** Telefone WhatsApp do próprio jovem (persona `jovem` / autopagamento). */
  telefoneInscrito?: string;
  nomeResponsavel?: string;
  valorMensalidade?: number;
}

const RAMOS = ['Lobinho', 'Escoteiro', 'Senior', 'Pioneiro'];

/**
 * Importação em lote (CSV do painel admin).
 * Cria responsável por telefone se não existir. Atualiza inscrito existente com o
 * mesmo registroUEB (identidade estável — nome pode mudar de grafia) ou, na falta
 * dele, com mesmo nome+ramo.
 * Sem telefoneResponsavel o inscrito fica sem responsável — na cobrança ele vira
 * seu próprio pagador via telefoneInscrito (ver cobrancaMensal).
 */
export const importInscritos = onCall(
  { region: REGION },
  async (req) => {
    assertAdmin(req);
    const linhas = req.data?.linhas as ImportLinha[] | undefined;
    if (!Array.isArray(linhas) || !linhas.length || linhas.length > 500) {
      throw new HttpsError('invalid-argument', 'linhas: array de 1 a 500 itens.');
    }

    const respPorTelefone = new Map<string, string>();
    let criados = 0;
    let atualizados = 0;
    const erros: string[] = [];

    for (const [idx, linha] of linhas.entries()) {
      try {
        const telResp = normalizarTelefone(String(linha.telefoneResponsavel ?? ''));
        const telInscrito = normalizarTelefone(String(linha.telefoneInscrito ?? ''));
        const validadeBruta = String(linha.validadeRegistro ?? '').trim();
        const validadeRegistro = validadeBruta ? parseDataRegistro(validadeBruta) : null;
        if (validadeBruta && !validadeRegistro) {
          erros.push(`linha ${idx + 1}: validadeRegistro "${validadeBruta}" ignorada (use AAAA-MM-DD ou DD/MM/AAAA)`);
        }
        if (!linha.nomeInscrito || !RAMOS.includes(linha.ramo) || (!telResp && !telInscrito)) {
          erros.push(`linha ${idx + 1}: nomeInscrito, ramo válido e ao menos um telefone são obrigatórios`);
          continue;
        }
        const registroUEB = String(linha.registroUEB ?? '').trim() || null;
        let responsavelId: string | undefined;
        if (telResp) {
          responsavelId = respPorTelefone.get(telResp);
          if (!responsavelId) {
            responsavelId = await findOrCreateResponsavel(telResp, linha.nomeResponsavel ?? 'Responsável');
            respPorTelefone.set(telResp, responsavelId);
          }
        }

        let existing = registroUEB
          ? await db.collection('inscritos').where('registroUEB', '==', registroUEB).limit(1).get()
          : null;
        if (!existing || existing.empty) {
          existing = await db
            .collection('inscritos')
            .where('nome', '==', linha.nomeInscrito)
            .where('ramo', '==', linha.ramo)
            .limit(1)
            .get();
        }
        if (existing.empty) {
          await db.collection('inscritos').add({
            nome: linha.nomeInscrito,
            ramo: linha.ramo,
            registroUEB,
            validadeRegistro,
            telefone: telInscrito || null,
            ativo: true,
            valorMensalidade: linha.valorMensalidade ?? null,
            responsavelIds: responsavelId ? [responsavelId] : [],
          });
          criados++;
        } else {
          const data = existing.docs[0].data() as Inscrito;
          const ids = new Set(data.responsavelIds ?? []);
          if (responsavelId) ids.add(responsavelId);
          await existing.docs[0].ref.update({
            nome: linha.nomeInscrito,
            ramo: linha.ramo,
            responsavelIds: [...ids],
            ativo: true,
            registroUEB: registroUEB ?? data.registroUEB ?? null,
            validadeRegistro: validadeRegistro ?? data.validadeRegistro ?? null,
            telefone: telInscrito || data.telefone || null,
            valorMensalidade: linha.valorMensalidade ?? data.valorMensalidade ?? null,
          });
          atualizados++;
        }
      } catch (err) {
        erros.push(`linha ${idx + 1}: ${String(err)}`);
      }
    }
    return { criados, atualizados, erros };
  },
);

/** Baixa manual de mensalidade pelo painel. */
export const baixarMensalidade = onCall(
  { region: REGION },
  async (req) => {
    assertAdmin(req);
    const { mensalidadeId } = req.data ?? {};
    if (!mensalidadeId) throw new HttpsError('invalid-argument', 'mensalidadeId obrigatório.');
    const ref = db.collection('mensalidades').doc(mensalidadeId);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError('not-found', 'Mensalidade não encontrada.');
    await ref.update({ status: 'PAGO', pagoEm: Timestamp.now() });
    return { ok: true };
  },
);

/** Reenvia o QR Code Pix de uma mensalidade em aberto para o responsável. */
export const reenviarPix = onCall(
  { region: REGION, secrets: SECRETS },
  async (req) => {
    assertAdmin(req);
    const { mensalidadeId } = req.data ?? {};
    if (!mensalidadeId) throw new HttpsError('invalid-argument', 'mensalidadeId obrigatório.');
    const snap = await db.collection('mensalidades').doc(mensalidadeId).get();
    if (!snap.exists) throw new HttpsError('not-found', 'Mensalidade não encontrada.');
    const m = snap.data() as Mensalidade;
    if (m.status === 'PAGO') throw new HttpsError('failed-precondition', 'Mensalidade já paga.');

    const resp = (await db.collection('responsaveis').doc(m.responsavelId).get()).data() as
      | Responsavel
      | undefined;
    if (!resp?.telefone) throw new HttpsError('not-found', 'Responsável sem telefone.');

    const config = await getConfig();
    const { copiaECola, qrPngBase64 } = await gerarOuAtualizarPix(snap.id, m, config);
    await enviarCobrancaPix({
      telefone: resp.telefone,
      nomeResponsavel: resp.nome,
      copiaECola,
      qrPngBase64,
      valor: m.valor,
      competencia: m.competencia,
      descricao: m.descricao,
    });
    return { ok: true };
  },
);

/**
 * Cobrança manual de mensalidade: competência, valor, vencimento e descrição
 * livres — permite consolidar meses/inscritos numa cobrança única
 * (ex. "Mar, Abr e Mai — João e Maria"). docId `{responsavelId}_{competencia}`
 * com `.create()`: falha se já existir (excluir antes pelo painel).
 * `enviarAgora` dispara o Pix na hora; sem ele, o lembrete agendado envia.
 */
export const criarMensalidade = onCall(
  { region: REGION, secrets: SECRETS },
  async (req) => {
    assertAdmin(req);
    const { responsavelId, competencia, valor, vencimento, descricao, enviarAgora } =
      req.data ?? {};
    const comp = String(competencia ?? '');
    if (!responsavelId || !/^\d{4}-\d{2}$/.test(comp)) {
      throw new HttpsError('invalid-argument', 'responsavelId e competencia "AAAA-MM" são obrigatórios.');
    }
    const v = Number(valor);
    if (!Number.isFinite(v) || v <= 0) {
      throw new HttpsError('invalid-argument', 'valor deve ser maior que zero.');
    }
    let venc: Timestamp | null = null;
    if (vencimento) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(vencimento));
      if (!m) throw new HttpsError('invalid-argument', 'vencimento deve ser "AAAA-MM-DD".');
      venc = Timestamp.fromDate(new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0));
    }

    const respSnap = await db.collection('responsaveis').doc(String(responsavelId)).get();
    if (!respSnap.exists) throw new HttpsError('not-found', 'Responsável não encontrado.');

    const config = await getConfig();
    const ref = db.collection('mensalidades').doc(`${responsavelId}_${comp}`);
    const desc = String(descricao ?? '').trim();
    try {
      await ref.create({
        responsavelId,
        competencia: comp,
        valor: v,
        status: 'PENDENTE',
        vencimento: venc ?? dataVencimento(comp, config.diaVencimento),
        ...(desc ? { descricao: desc } : {}),
        criadoEm: Timestamp.now(),
      } satisfies Omit<Mensalidade, 'pixTxid' | 'pixCopiaECola'>);
    } catch (err: any) {
      if (err?.code === 6 || err?.code === 'already-exists') {
        throw new HttpsError(
          'already-exists',
          `Já existe mensalidade de ${comp} para este responsável — exclua-a antes de recriar.`,
        );
      }
      throw err;
    }

    let pixEnviado = false;
    if (enviarAgora) {
      const resp = respSnap.data() as Responsavel;
      if (resp.telefone) {
        const m = (await ref.get()).data() as Mensalidade;
        const { copiaECola, qrPngBase64 } = await gerarOuAtualizarPix(ref.id, m, config);
        await enviarCobrancaPix({
          telefone: resp.telefone,
          nomeResponsavel: resp.nome,
          copiaECola,
          qrPngBase64,
          valor: v,
          competencia: comp,
          descricao: m.descricao,
        });
        pixEnviado = true;
      }
    }
    return { ok: true, id: ref.id, pixEnviado };
  },
);

/** Exclui mensalidade em aberto (PENDENTE/ATRASADO). Pagas são preservadas — use estorno. */
export const excluirMensalidade = onCall(
  { region: REGION },
  async (req) => {
    assertAdmin(req);
    const { mensalidadeId } = req.data ?? {};
    if (!mensalidadeId) throw new HttpsError('invalid-argument', 'mensalidadeId obrigatório.');
    const ref = db.collection('mensalidades').doc(mensalidadeId);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError('not-found', 'Mensalidade não encontrada.');
    if ((snap.data() as Mensalidade).status === 'PAGO') {
      throw new HttpsError('failed-precondition', 'Mensalidade paga não pode ser excluída (use estorno).');
    }
    await ref.delete();
    return { ok: true };
  },
);

/**
 * Adiciona convidados a um evento (RSVP + pagamento): inscritos e/ou chefes.
 * Chefes são seus próprios pagadores e pagam por padrão — a dispensa é caso a
 * caso no painel ou pelo bot. Idempotente: convite já existente é ignorado.
 */
export const convidarInscritosEvento = onCall(
  { region: REGION },
  async (req) => {
    assertAdmin(req);
    const { eventoId, inscritoIds, chefeIds } = req.data ?? {};
    const ins = Array.isArray(inscritoIds) ? inscritoIds.map(String) : [];
    const chefs = Array.isArray(chefeIds) ? chefeIds.map(String) : [];
    if (!eventoId || ins.length + chefs.length === 0 || ins.length > 300 || chefs.length > 100) {
      throw new HttpsError(
        'invalid-argument',
        'eventoId e ao menos um id em inscritoIds (até 300) ou chefeIds (até 100) são obrigatórios.',
      );
    }
    const evSnap = await db.collection('eventos').doc(eventoId).get();
    if (!evSnap.exists) throw new HttpsError('not-found', 'Evento não encontrado.');
    try {
      const rIns = ins.length
        ? await adicionarConvidados(eventoId, ins)
        : { criados: 0, existentes: 0, semPagador: [] };
      const rChef = chefs.length
        ? await adicionarChefes(eventoId, chefs)
        : { criados: 0, existentes: 0, semPagador: [] };
      return {
        criados: rIns.criados + rChef.criados,
        existentes: rIns.existentes + rChef.existentes,
        semPagador: [...rIns.semPagador, ...rChef.semPagador],
        chefesCriados: rChef.criados,
        chefesExistentes: rChef.existentes,
      };
    } catch (err) {
      throw new HttpsError('internal', String(err));
    }
  },
);

/**
 * Envia convites de um evento por WhatsApp (texto + Pix quando há valor).
 * Sem `conviteId`: envia todos os pendentes ainda não enviados.
 * Com `conviteId`: reenvia um convite específico.
 */
export const enviarConvitesEvento = onCall(
  { region: REGION, secrets: SECRETS },
  async (req) => {
    assertAdmin(req);
    const { eventoId, conviteId } = req.data ?? {};
    if (!eventoId) throw new HttpsError('invalid-argument', 'eventoId obrigatório.');
    const evSnap = await db.collection('eventos').doc(eventoId).get();
    if (!evSnap.exists) throw new HttpsError('not-found', 'Evento não encontrado.');
    const config = await getConfig();
    return enviarConvitesPendentes(eventoId, config, conviteId);
  },
);

/** Estatísticas do dashboard. */
export const dashboardStats = onCall(
  { region: REGION },
  async (req) => {
    assertAdmin(req);
    const [inscritos, mensalidades, interessados] = await Promise.all([
      db.collection('inscritos').where('ativo', '==', true).count().get(),
      db.collection('mensalidades').get(),
      db.collection('interessados').where('status', '==', 'NOVO').count().get(),
    ]);
    let pagas = 0;
    let pendentes = 0;
    let atrasadas = 0;
    let aberto = 0;
    mensalidades.docs.forEach((d) => {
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
    return {
      inscritosAtivos: inscritos.data().count,
      interessadosNovos: interessados.data().count,
      mensalidades: { pagas, pendentes, atrasadas, valorEmAberto: aberto },
    };
  },
);
