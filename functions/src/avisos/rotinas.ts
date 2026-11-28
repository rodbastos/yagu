import { logger } from 'firebase-functions';
import { hojeBrasil } from './agenda';
import { renderTemplate } from './template';
import { Destinatario, resolverDestinatarios } from './destinatarios';
import {
  DIAS_AVISO_REGISTRO,
  diasParaVencer,
  formatarData,
  prazoValidade,
} from './registro';
import {
  AppConfig,
  Aviso,
  competenciaAtual,
  ConviteEvento,
  db,
  Evento,
  findOrCreateResponsavel,
  getConfig,
  Inscrito,
  Mensalidade,
  normalizarTelefone,
  Responsavel,
  Timestamp,
  TipoAviso,
} from '../firestore';
import { enqueueWhatsapp } from '../tasks/sendWhatsapp';
import { gerarOuAtualizarPix, enviarCobrancaPix } from '../payments/cobranca';

const BRL = (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`;

// ---------------------------------------------------------------------------
// Templates padrão — usados quando o doc não traz template próprio. O seed
// grava esses valores no doc para aparecerem editáveis na página de Avisos.
// ---------------------------------------------------------------------------

export const TEMPLATE_LEMBRETE_MENSALIDADE =
  'Olá, {{nome}}! {{intro}} mensalidade {{competencia}} ({{valor}}) {{situacao}}. ' +
  'Pix copia e cola na mensagem abaixo:';

export const TEMPLATE_LEMBRETE_EVENTO =
  '📅 {{marco}}: *{{evento.titulo}}*\nData: {{evento.data}}' +
  '{{#evento.local}}\nLocal: {{evento.local}}{{/evento.local}}' +
  '{{#evento.descricao}}\n{{evento.descricao}}{{/evento.descricao}}';

export const TEMPLATE_VALIDADE =
  'Olá, {{nome}}! {{frase}} {{prazo}} (vencimento {{vencimento}}). ' +
  'Providencie a renovação junto à chefia do {{grupo.nome}}.';

export const TEMPLATE_RESUMO =
  '📊 *Resumo semanal — {{grupo.nome}}*\n\n' +
  '*Eventos ({{diasEventos}} dias):*\n{{linhasEventos}}\n\n' +
  '*Mensalidades {{competencia}}:*\n' +
  '• Pagas: {{pagas}}\n• Pendentes: {{pendentes}}\n• Atrasadas: {{atrasadas}}\n' +
  '• Em aberto: {{aberto}}' +
  '{{#linhasRegistros}}\n\n*Registros UEB a vencer/vencidos:*\n{{linhasRegistros}}{{/linhasRegistros}}';

function diasPara(ts: Timestamp, base: Date): number {
  const diff = ts.toDate().getTime() - base.getTime();
  return Math.round(diff / (24 * 60 * 60 * 1000));
}

export function dataVencimento(competencia: string, dia: number): Timestamp {
  const [ano, mes] = competencia.split('-').map(Number);
  return Timestamp.fromDate(new Date(ano, mes - 1, dia, 12, 0, 0));
}

/** Contexto global disponível em todo template de aviso. */
function ctxGlobal(config: AppConfig): Record<string, unknown> {
  const hoje = hojeBrasil();
  const p = (n: number) => String(n).padStart(2, '0');
  return {
    grupo: { nome: config.nomeGrupo },
    hoje: `${p(hoje.getDate())}/${p(hoje.getMonth() + 1)}/${hoje.getFullYear()}`,
    competencia: competenciaAtual(),
  };
}

/**
 * Resolve o destino broadcast do aviso. Se o doc define `destino`, usa-o
 * (grupo, canal, JID ou segmento de pessoas); se vazio/não resolver, loga e
 * retorna []. Sem `destino` no doc (legado), cai no fallback de JIDs.
 */
async function destinoBroadcast(
  aviso: Aviso,
  config: AppConfig,
  ...fallback: ('grupoPais' | 'grupoChefia')[]
): Promise<Destinatario[]> {
  if (aviso.destino) {
    const lista = await resolverDestinatarios(aviso.destino, config);
    if (!lista.length) {
      logger.warn(`aviso "${aviso.titulo}": destino configurado não resolveu ninguém`);
    }
    return lista;
  }
  for (const f of fallback) {
    const jid = f === 'grupoPais' ? config.grupoPaisJid : config.grupoChefiaJid;
    if (jid) return [{ to: jid, ctx: {} }];
  }
  return [];
}

type Gerador = (aviso: Aviso) => Promise<void>;

/**
 * Aviso customizado: resolve o destino, renderiza o template por
 * destinatário (placeholders {{nome}}, {{grupo.nome}}, {{valorAberto}}...)
 * e enfileira via fila de WhatsApp.
 */
export async function avisoTexto(aviso: Aviso): Promise<void> {
  if (!aviso.template || !aviso.destino) {
    logger.warn(`aviso ${aviso.titulo}: tipo texto sem template/destino — ignorado`);
    return;
  }
  const config = await getConfig();
  const base = ctxGlobal(config);
  const destinatarios = await resolverDestinatarios(aviso.destino, config);
  for (const d of destinatarios) {
    const text = renderTemplate(aviso.template, { ...base, ...d.ctx });
    await enqueueWhatsapp({ to: d.to, kind: 'text', text });
  }
  logger.info(`aviso "${aviso.titulo}" enfileirado para ${destinatarios.length} destino(s)`);
}

/**
 * Cobrança mensal (ex-cron 09:00 diária): no dia configurado
 * (config.diaCobranca), cria a mensalidade do mês para cada responsável
 * com inscritos ativos e enfileira o envio do QR Code Pix.
 * Templates: `aviso.template` = texto, `params.templateCaption` = caption do QR.
 *
 * docId = "{responsavelId}_{competencia}" → idempotente em reexecuções.
 */
export async function rotinaCobrancaMensal(aviso: Aviso): Promise<void> {
  const config = await getConfig();
  if (hojeBrasil().getDate() !== config.diaCobranca) return;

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

  const templates = {
    texto: aviso.template || undefined,
    caption: (aviso.params?.templateCaption as string) || undefined,
  };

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
      templates,
    });
    criadas++;
  }
  logger.info(`cobrancaMensal ${competencia}: ${criadas} cobranças criadas/enviadas`);
}

/**
 * Lembretes de mensalidade: marca ATRASADO as pendentes vencidas e avisa quem
 * está `params.diasAntes` antes do vencimento ou `params.diasDepois` depois
 * (defaults: 3 e 3), sempre com o Pix atualizado. Template: `aviso.template`
 * com ctx {{nome}}, {{competencia}} "MM/AAAA", {{valor}}, {{intro}}, {{situacao}}.
 */
export async function rotinaLembreteMensalidade(aviso: Aviso): Promise<void> {
  const diasAntes = (aviso.params?.diasAntes as number) ?? 3;
  const diasDepois = (aviso.params?.diasDepois as number) ?? 3;
  const template = aviso.template || TEMPLATE_LEMBRETE_MENSALIDADE;
  const config = await getConfig();
  const base = ctxGlobal(config);
  const hoje = hojeBrasil();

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

    const deveLembrar = (dias === diasAntes && m.status === 'PENDENTE') || dias === -diasDepois;
    if (!deveLembrar) continue;

    const resp = (await db.collection('responsaveis').doc(m.responsavelId).get()).data() as
      | Responsavel
      | undefined;
    if (!resp?.telefone) continue;

    const { copiaECola } = await gerarOuAtualizarPix(doc.id, m, config);
    const [ano, mes] = m.competencia.split('-');
    const text = renderTemplate(template, {
      ...base,
      nome: resp.nome,
      intro: dias > 0 ? 'Lembrete: a' : 'A',
      competencia: `${mes}/${ano}`,
      valor: BRL(m.valor),
      situacao: dias > 0 ? `vence em ${dias} dia(s)` : 'está em atraso',
    });
    // descricao é anexada fora do template: docs de aviso antigos podem ter
    // template salvo sem o placeholder e a info não pode se perder.
    await enqueueWhatsapp({
      to: resp.telefone,
      kind: 'text',
      text: m.descricao ? `${text}\n${m.descricao}` : text,
    });
    await enqueueWhatsapp({ to: resp.telefone, kind: 'text', text: copiaECola });
  }
  logger.info('lembreteMensalidade executado');
}

/**
 * Lembretes de eventos: avisa quando faltam N dias para um evento
 * (`params.marcos`, default [7,1]). Destino: `aviso.destino` (default grupo
 * de pais, fallback chefia). Template com {{marco}} e {{evento.*}}.
 */
export async function rotinaLembreteEvento(aviso: Aviso): Promise<void> {
  const marcos = (aviso.params?.marcos as number[]) ?? [7, 1];
  const template = aviso.template || TEMPLATE_LEMBRETE_EVENTO;
  const config = await getConfig();
  const base = ctxGlobal(config);
  const hoje = hojeBrasil();
  const destinatarios = await destinoBroadcast(aviso, config, 'grupoPais', 'grupoChefia');
  if (!destinatarios.length) return;

  const proximos = await db
    .collection('eventos')
    .where('dataInicio', '>=', Timestamp.now())
    .orderBy('dataInicio', 'asc')
    .limit(20)
    .get();

  for (const doc of proximos.docs) {
    const e = doc.data() as Evento;
    const dias = diasPara(e.dataInicio, hoje);
    if (!marcos.includes(dias)) continue;
    const ctxEvento = {
      marco: dias === 1 ? 'É amanhã' : `Faltam ${dias} dias`,
      evento: {
        titulo: e.titulo,
        data: e.dataInicio.toDate().toLocaleDateString('pt-BR'),
        local: e.local,
        descricao: e.descricao,
      },
    };
    for (const d of destinatarios) {
      await enqueueWhatsapp({
        to: d.to,
        kind: 'text',
        text: renderTemplate(template, { ...base, ...ctxEvento, ...d.ctx }),
      });
    }
  }
  logger.info('lembreteEvento executado');
}

/**
 * Validade de registro UEB: avisa responsável/chefe no telefone nos marcos
 * `params.diasAviso` (default [30,7,0,-3] — 0 = vence hoje, negativo =
 * vencido). Sem destino configurável — o consolidado para a chefia sai na
 * seção "Registros UEB" do resumoSemanal.
 * Template: `aviso.template` ({{nome}}, {{frase}}, {{prazo}}, {{vencimento}}).
 */
export async function rotinaValidadeRegistro(aviso: Aviso): Promise<void> {
  const marcos = (aviso.params?.diasAviso as number[]) ?? DIAS_AVISO_REGISTRO;
  const template = aviso.template || TEMPLATE_VALIDADE;
  const config = await getConfig();
  const base = ctxGlobal(config);
  const hoje = hojeBrasil();
  let avisosEnviados = 0;

  const avisar = async (to: string, ctx: Record<string, unknown>) => {
    await enqueueWhatsapp({
      to,
      kind: 'text',
      text: renderTemplate(template, { ...base, ...ctx }),
    });
    avisosEnviados++;
  };

  // --- Responsáveis/chefes: aviso no próprio telefone ---
  const respsSnap = await db.collection('responsaveis').get();
  for (const doc of respsSnap.docs) {
    const r = doc.data() as Responsavel;
    if (!r.validadeRegistro || !r.telefone) continue;
    const dias = diasParaVencer(r.validadeRegistro, hoje);
    if (dias === null || !marcos.includes(dias)) continue;

    await avisar(r.telefone, {
      nome: r.nome,
      frase: 'Seu registro UEB',
      prazo: prazoValidade(dias),
      vencimento: formatarData(r.validadeRegistro),
    });
  }

  // --- Inscritos: aviso aos responsáveis (ou ao próprio jovem, se autopagador) ---
  const inscritosSnap = await db.collection('inscritos').where('ativo', '==', true).get();
  for (const doc of inscritosSnap.docs) {
    const i = doc.data() as Inscrito;
    if (!i.validadeRegistro) continue;
    const dias = diasParaVencer(i.validadeRegistro, hoje);
    if (dias === null || !marcos.includes(dias)) continue;

    const num = i.registroUEB ? ` (nº ${i.registroUEB})` : '';
    const prazo = prazoValidade(dias);
    const vencimento = formatarData(i.validadeRegistro);
    const telefones = new Set<string>();
    for (const rid of i.responsavelIds ?? []) {
      const resp = (await db.collection('responsaveis').doc(rid).get()).data() as
        | Responsavel
        | undefined;
      if (resp?.telefone) {
        telefones.add(resp.telefone);
        await avisar(resp.telefone, {
          nome: resp.nome,
          frase: `O registro UEB de ${i.nome}${num}`,
          prazo,
          vencimento,
        });
      }
    }
    if (!telefones.size && i.telefone) {
      await avisar(i.telefone, {
        nome: i.nome,
        frase: `Seu registro UEB${num}`,
        prazo,
        vencimento,
      });
    }
  }

  logger.info(`validadeRegistro executado: ${avisosEnviados} aviso(s) enviado(s)`);
}

/**
 * Resumo para a chefia: próximos eventos (`params.diasEventos`, default 14)
 * + situação das mensalidades do mês + registros UEB vencidos ou a vencer
 * em `params.diasRegistro` dias (default 30 — seção omitida se vazia).
 * Destino: `aviso.destino` (default chefia). Template com {{linhasEventos}},
 * {{pagas}}, {{aberto}}, {{linhasRegistros}} etc.
 */
export async function rotinaResumoSemanal(aviso: Aviso): Promise<void> {
  const diasEventos = (aviso.params?.diasEventos as number) ?? 14;
  const diasRegistro = (aviso.params?.diasRegistro as number) ?? 30;
  const template = aviso.template || TEMPLATE_RESUMO;
  const config = await getConfig();
  const base = ctxGlobal(config);
  const destinatarios = await destinoBroadcast(aviso, config, 'grupoChefia');
  if (!destinatarios.length) {
    logger.warn('resumoSemanal: nenhum destino resolvido');
    return;
  }

  const limite = new Date(Date.now() + diasEventos * 24 * 60 * 60 * 1000);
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

  // Registros UEB vencidos ou vencendo dentro de `diasRegistro` dias
  const hoje = hojeBrasil();
  const linhasRegistros: { dias: number; linha: string }[] = [];
  const pushRegistro = (nome: string, detalhe: string, validade: string) => {
    const dias = diasParaVencer(validade, hoje);
    if (dias === null || dias > diasRegistro) return;
    linhasRegistros.push({
      dias,
      linha: `• ${nome} (${detalhe}) — ${prazoValidade(dias)} (${formatarData(validade)})`,
    });
  };
  const respsSnap = await db.collection('responsaveis').get();
  for (const doc of respsSnap.docs) {
    const r = doc.data() as Responsavel;
    if (r.validadeRegistro) pushRegistro(r.nome, 'chefia', r.validadeRegistro);
  }
  const inscritosSnap = await db.collection('inscritos').where('ativo', '==', true).get();
  for (const doc of inscritosSnap.docs) {
    const i = doc.data() as Inscrito;
    if (i.validadeRegistro) pushRegistro(i.nome, i.ramo, i.validadeRegistro);
  }
  linhasRegistros.sort((a, b) => a.dias - b.dias);

  const text = renderTemplate(template, {
    ...base,
    diasEventos,
    linhasEventos: linhasEventos.length ? linhasEventos.join('\n') : '• nenhum evento',
    competencia,
    pagas,
    pendentes,
    atrasadas,
    aberto: BRL(aberto),
    linhasRegistros: linhasRegistros.length
      ? linhasRegistros.map((l) => l.linha).join('\n')
      : undefined,
  });
  for (const d of destinatarios) {
    await enqueueWhatsapp({ to: d.to, kind: 'text', text });
  }
  logger.info('resumoSemanal enviado');
}

/** Mapeia o `tipo` do aviso para o gerador que executa o envio. */
export const GERADORES: Record<TipoAviso, Gerador> = {
  texto: avisoTexto,
  cobrancaMensal: rotinaCobrancaMensal,
  lembreteMensalidade: rotinaLembreteMensalidade,
  lembreteEvento: rotinaLembreteEvento,
  validadeRegistro: rotinaValidadeRegistro,
  resumoSemanal: rotinaResumoSemanal,
};
