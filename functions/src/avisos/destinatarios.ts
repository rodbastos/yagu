import {
  AppConfig,
  ConviteEvento,
  db,
  DestinoAviso,
  Inscrito,
  Mensalidade,
  Responsavel,
  SegmentoAviso,
} from '../firestore';

/** Um destinatário resolvido: para onde mandar + contexto extra do template. */
export interface Destinatario {
  to: string;
  /** ctx por pessoa (ex.: { nome }) — mesclado sobre o contexto global. */
  ctx: Record<string, unknown>;
}

const BRL = (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`;

/**
 * Resolve o `destino` de um aviso em uma lista de destinatários.
 * Grupos/canais/JID → 1 item; segmentos → 1 item por telefone, deduplicado.
 */
export async function resolverDestinatarios(
  destino: DestinoAviso,
  config: AppConfig,
): Promise<Destinatario[]> {
  switch (destino.tipo) {
    case 'grupoPais':
      return config.grupoPaisJid ? [{ to: config.grupoPaisJid, ctx: {} }] : [];
    case 'grupoChefia':
      return config.grupoChefiaJid ? [{ to: config.grupoChefiaJid, ctx: {} }] : [];
    case 'canal': {
      const canal = (config.canaisBroadcast ?? []).find((c) => c.nome === destino.nome);
      return canal?.jid ? [{ to: canal.jid, ctx: {} }] : [];
    }
    case 'jid':
      return destino.jid ? [{ to: destino.jid, ctx: {} }] : [];
    case 'segmento':
      return resolverSegmento(destino.segmento, destino);
  }
}

async function resolverSegmento(
  segmento: SegmentoAviso,
  destino: Extract<DestinoAviso, { tipo: 'segmento' }>,
): Promise<Destinatario[]> {
  const mapa = new Map<string, Destinatario>();
  const add = (to: string | undefined, ctx: Record<string, unknown>) => {
    if (to && !mapa.has(to)) mapa.set(to, { to, ctx });
  };

  switch (segmento) {
    case 'todosResponsaveis':
    case 'chefes': {
      const snap = await db.collection('responsaveis').get();
      for (const d of snap.docs) {
        const r = d.data() as Responsavel;
        if (segmento === 'chefes' && !r.isChefe) continue;
        add(r.telefone, { nome: r.nome });
      }
      break;
    }
    case 'responsaveisRamo': {
      const inscritos = await db
        .collection('inscritos')
        .where('ativo', '==', true)
        .where('ramo', '==', destino.ramo ?? '')
        .get();
      const respIds = new Set<string>();
      for (const d of inscritos.docs) {
        const i = d.data() as Inscrito;
        if (i.responsavelIds?.length) i.responsavelIds.forEach((id) => respIds.add(id));
        else add(i.telefone, { nome: i.nome }); // jovem autopagador
      }
      for (const rid of respIds) {
        const r = (await db.collection('responsaveis').doc(rid).get()).data() as
          | Responsavel
          | undefined;
        add(r?.telefone, { nome: r?.nome ?? '' });
      }
      break;
    }
    case 'responsaveisEmAtraso': {
      const snap = await db
        .collection('mensalidades')
        .where('status', '==', 'ATRASADO')
        .get();
      const porResp = new Map<string, number>();
      for (const d of snap.docs) {
        const m = d.data() as Mensalidade;
        porResp.set(m.responsavelId, (porResp.get(m.responsavelId) ?? 0) + m.valor);
      }
      for (const [rid, valor] of porResp) {
        const r = (await db.collection('responsaveis').doc(rid).get()).data() as
          | Responsavel
          | undefined;
        add(r?.telefone, { nome: r?.nome ?? '', valorAberto: BRL(valor) });
      }
      break;
    }
    case 'convidadosEvento': {
      const snap = await db
        .collection('convites_evento')
        .where('eventoId', '==', destino.eventoId ?? '')
        .get();
      for (const d of snap.docs) {
        const c = d.data() as ConviteEvento;
        add(c.telefone, { nome: c.nomeConvidado });
      }
      break;
    }
  }
  return [...mapa.values()];
}
