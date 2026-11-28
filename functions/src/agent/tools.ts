import { z } from 'genkit';
import { Query, DocumentSnapshot } from 'firebase-admin/firestore';
import { ai } from './genkit';
import {
  AppConfig,
  Aviso,
  ConviteEvento,
  db,
  DestinoAviso,
  Evento,
  findInscritoByTelefone,
  findOrCreateResponsavel,
  findResponsavelByTelefone,
  Inscrito,
  Interessado,
  marcarInteressadoConvertido,
  Mensalidade,
  normalizarNome,
  normalizarTelefone,
  nomeMatch,
  Persona,
  RecorrenciaAviso,
  Responsavel,
  Timestamp,
  variantesTelefone,
} from '../firestore';
import { TIMEZONE } from '../config';
import { hojeBrasil, proximoEnvio } from '../avisos/agenda';
import { descricaoDestino, descricaoRecorrencia } from '../avisos/descricao';
import { gerarOuAtualizarPix, enviarCobrancaPix } from '../payments/cobranca';
import {
  adicionarChefes,
  adicionarConvidados,
  convitesDoEvento,
  convitesDoResponsavel,
  enviarConvitesPendentes,
  enviarPixConvite,
  gerarOuAtualizarPixConvite,
  resolverEvento,
  titulosEventos,
} from '../payments/convites';
import { enqueueWhatsapp } from '../tasks/sendWhatsapp';
import { mensalidadesEmAberto } from '../payments/receipt';

export interface ToolContext {
  persona: Persona;
  /** Telefone do remetente (somente dígitos). */
  telefone: string;
  /** JID para onde responder (telefone em privado, JID do grupo em comando de grupo). */
  replyTo: string;
  responsavel?: (Responsavel & { id: string }) | null;
  inscrito?: (Inscrito & { id: string }) | null;
  config: AppConfig;
}

const COMPETENCIA = z
  .string()
  .regex(/^\d{4}-\d{2}$/)
  .optional()
  .describe('Competência "AAAA-MM". Omita para a mais recente em aberto.');

const EVENTO_NOME = z
  .string()
  .optional()
  .describe('Nome (ou parte) do evento. Omita para o próximo evento.');
const NOME_CONVIDADO = z
  .string()
  .optional()
  .describe('Nome ou parte do nome do convidado (inscrito).');

/** Filtra convites por nome do convidado e/ou título do evento (match parcial). */
async function filtrarConvites(
  convites: (ConviteEvento & { id: string })[],
  filtro: { nomeConvidado?: string; evento?: string },
): Promise<(ConviteEvento & { id: string })[]> {
  let lista = convites;
  if (filtro.nomeConvidado) {
    lista = lista.filter((c) => nomeMatch(c.nomeConvidado, filtro.nomeConvidado!));
  }
  if (filtro.evento) {
    const titulos = await titulosEventos(lista.map((c) => c.eventoId));
    lista = lista.filter((c) => nomeMatch(titulos.get(c.eventoId)?.titulo ?? '', filtro.evento!));
  }
  return lista;
}

async function opcoesConvites(convites: (ConviteEvento & { id: string })[]) {
  const titulos = await titulosEventos(convites.map((c) => c.eventoId));
  return convites.map((c) => ({
    convidado: c.nomeConvidado,
    evento: titulos.get(c.eventoId)?.titulo ?? c.eventoId,
    rsvp: c.rsvp,
    pagamento: c.pagamento,
  }));
}

// ---------------------------------------------------------------------------
// Tools de leitura
// ---------------------------------------------------------------------------

function consultarMensalidades(ctx: ToolContext) {
  const isChefia = ctx.persona === 'chefia';
  return ai.defineTool(
    {
      name: 'consultarMensalidades',
      description: isChefia
        ? 'Lista mensalidades (status, valor, competência). Chefia pode consultar qualquer responsável.'
        : 'Consulta o status das suas mensalidades (pendente, paga, atrasada, valor e vencimento).',
      inputSchema: z.object({
        competencia: COMPETENCIA,
        telefoneResponsavel: isChefia
          ? z.string().optional().describe('Telefone do responsável (somente chefia).')
          : z.never().optional(),
      }),
      outputSchema: z.object({
        mensalidades: z.array(
          z.object({
            competencia: z.string(),
            valor: z.number(),
            status: z.string(),
            vencimento: z.string().optional(),
            pagoEm: z.string().optional(),
          }),
        ),
      }),
    },
    async ({ competencia, telefoneResponsavel }) => {
      let responsavelId = ctx.responsavel?.id;
      if (isChefia && telefoneResponsavel) {
        responsavelId = (await findResponsavelByTelefone(telefoneResponsavel))?.id;
        if (!responsavelId) return { mensalidades: [] };
      }
      if (!responsavelId) return { mensalidades: [] };

      let query = db
        .collection('mensalidades')
        .where('responsavelId', '==', responsavelId)
        .orderBy('competencia', 'desc')
        .limit(12) as Query;
      if (competencia) {
        query = query.where('competencia', '==', competencia);
      }
      const snap = await query.get();
      return {
        mensalidades: snap.docs.map((d) => {
          const m = d.data() as Mensalidade;
          return {
            competencia: m.competencia,
            valor: m.valor,
            status: m.status,
            vencimento: m.vencimento?.toDate().toLocaleDateString('pt-BR'),
            pagoEm: m.pagoEm?.toDate().toLocaleDateString('pt-BR'),
          };
        }),
      };
    },
  );
}

function gerarPixMensalidade(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'gerarPixMensalidade',
      description:
        'Gera e envia o QR Code Pix + código copia-e-cola de uma mensalidade em aberto para o solicitante.',
      inputSchema: z.object({ competencia: COMPETENCIA }),
      outputSchema: z.object({
        enviado: z.boolean(),
        competencia: z.string().optional(),
        valor: z.number().optional(),
        motivo: z.string().optional(),
      }),
    },
    async ({ competencia }) => {
      if (!ctx.responsavel) {
        return { enviado: false, motivo: 'Responsável não identificado.' };
      }
      let alvo: (Mensalidade & { id: string }) | undefined;
      const abertas = await mensalidadesEmAberto(ctx.responsavel.id);
      if (competencia) {
        alvo = abertas.find((m) => m.competencia === competencia);
      } else {
        alvo = abertas.sort((a, b) => a.competencia.localeCompare(b.competencia))[0];
      }
      if (!alvo) {
        return { enviado: false, motivo: 'Nenhuma mensalidade em aberto para essa competência.' };
      }
      const { copiaECola, qrPngBase64 } = await gerarOuAtualizarPix(alvo.id, alvo, ctx.config);
      await enviarCobrancaPix({
        telefone: ctx.telefone,
        nomeResponsavel: ctx.responsavel.nome,
        copiaECola,
        qrPngBase64,
        valor: alvo.valor,
        competencia: alvo.competencia,
      });
      return { enviado: true, competencia: alvo.competencia, valor: alvo.valor };
    },
  );
}

function listarEventos(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'listarEventos',
      description: 'Lista os próximos eventos do calendário do grupo (título, data, local, o que levar).',
      inputSchema: z.object({
        quantidade: z.number().int().min(1).max(10).optional().describe('Quantidade máxima (default 5).'),
      }),
      outputSchema: z.object({
        eventos: z.array(
          z.object({
            titulo: z.string(),
            data: z.string(),
            local: z.string().optional(),
            descricao: z.string().optional(),
            valor: z.number().optional().describe('Taxa por participante; ausente = gratuito.'),
          }),
        ),
      }),
    },
    async ({ quantidade }) => {
      const snap = await db
        .collection('eventos')
        .where('dataInicio', '>=', Timestamp.now())
        .orderBy('dataInicio', 'asc')
        .limit(quantidade ?? 5)
        .get();

      // Ramo relevante para filtrar eventos direcionados.
      let ramos: string[] = [];
      if (ctx.inscrito) {
        ramos = [ctx.inscrito.ramo];
      } else if (ctx.responsavel) {
        const filhos = await db
          .collection('inscritos')
          .where('responsavelIds', 'array-contains', ctx.responsavel.id)
          .where('ativo', '==', true)
          .get();
        ramos = filhos.docs.map((d) => (d.data() as Inscrito).ramo);
      }

      const eventos = snap.docs
        .map((d) => d.data() as Evento)
        .filter(
          (e) =>
            ctx.persona === 'chefia' ||
            ctx.persona === 'curioso' ||
            e.ramos.includes('Todos') ||
            e.ramos.some((r) => ramos.includes(r)),
        )
        .map((e) => ({
          titulo: e.titulo,
          data: e.dataInicio.toDate().toLocaleDateString('pt-BR'),
          local: e.local ?? undefined,
          descricao: e.descricao ?? undefined,
          valor: e.valor ?? undefined,
        }));
      return { eventos };
    },
  );
}

function infoGrupo(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'infoGrupo',
      description: 'Retorna informações institucionais do grupo: horários, endereço, como ingressar, ramos.',
      inputSchema: z.object({}),
      outputSchema: z.object({ info: z.string() }),
    },
    async () => ({
      info:
        ctx.config.infoGrupo ??
        `O ${ctx.config.nomeGrupo} é um Grupo Escoteiro. Para mais informações, fale com a chefia.`,
    }),
  );
}

function registrarInteresse(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'registrarInteresse',
      description:
        'Registra uma pessoa interessada em ingressar no grupo para a chefia retornar o contato.',
      inputSchema: z.object({
        nome: z.string().optional().describe('Nome informado pela pessoa.'),
        mensagem: z.string().describe('Resumo do interesse (ex.: "quer inscrever o filho de 9 anos").'),
      }),
      outputSchema: z.object({ registrado: z.boolean() }),
    },
    async ({ nome, mensagem }) => {
      // Dedup por telefone: interessado em aberto é atualizado, não duplicado.
      const snap = await db
        .collection('interessados')
        .where('telefone', '==', ctx.telefone)
        .get();
      const aberto = snap.docs.find((d) =>
        ['NOVO', 'CONTATADO'].includes((d.data() as Interessado).status),
      );
      if (aberto) {
        await aberto.ref.update({ ...(nome ? { nome } : {}), mensagem });
      } else {
        await db.collection('interessados').add({
          nome: nome ?? ctx.telefone,
          telefone: ctx.telefone,
          mensagem,
          criadoEm: Timestamp.now(),
          status: 'NOVO',
        });
      }
      if (ctx.config.grupoChefiaJid) {
        await enqueueWhatsapp({
          to: ctx.config.grupoChefiaJid,
          kind: 'text',
          text: `🆕 Novo interessado: ${nome ?? ctx.telefone} (${ctx.telefone}) — ${mensagem}`,
        });
      }
      return { registrado: true };
    },
  );
}

function escalarParaChefia(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'escalarParaChefia',
      description:
        'Encaminha um assunto para o grupo da chefia quando a dúvida/situação está fora do seu alcance.',
      inputSchema: z.object({
        assunto: z.string(),
        resumo: z.string().describe('Resumo do que a pessoa precisa.'),
      }),
      outputSchema: z.object({ enviado: z.boolean() }),
    },
    async ({ assunto, resumo }) => {
      if (!ctx.config.grupoChefiaJid) return { enviado: false };
      const origem = ctx.responsavel?.nome ?? ctx.inscrito?.nome ?? ctx.telefone;
      await enqueueWhatsapp({
        to: ctx.config.grupoChefiaJid,
        kind: 'text',
        text: `📨 [${assunto}] ${origem} (${ctx.telefone}): ${resumo}`,
      });
      return { enviado: true };
    },
  );
}

// ---------------------------------------------------------------------------
// Somente chefia — leituras com PII e escritas
// ---------------------------------------------------------------------------

function buscarInscritos() {
  return ai.defineTool(
    {
      name: 'buscarInscritos',
      description:
        'Busca jovens inscritos pelo nome (aceita nome parcial). Retorna ramo, situação e responsáveis.',
      inputSchema: z.object({
        nome: z.string().describe('Nome ou parte do nome do jovem.'),
        incluirInativos: z
          .boolean()
          .optional()
          .describe('Incluir inscritos inativos/desligados (default: somente ativos).'),
      }),
      outputSchema: z.object({
        inscritos: z.array(
          z.object({
            nome: z.string(),
            ramo: z.string(),
            ativo: z.boolean(),
            telefone: z.string().optional(),
            registroUEB: z.string().optional(),
            validadeRegistro: z.string().optional(),
            valorMensalidade: z
              .number()
              .optional()
              .describe('Valor específico da mensalidade; ausente = usa o valor padrão do grupo.'),
            responsaveis: z
              .array(
                z.object({
                  nome: z.string(),
                  telefone: z.string(),
                  isChefe: z.boolean(),
                }),
              )
              .optional(),
          }),
        ),
      }),
    },
    async ({ nome, incluirInativos }) => {
      const snap = await db.collection('inscritos').get();
      const matches = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Inscrito) }))
        .filter((i) => (incluirInativos || i.ativo) && nomeMatch(i.nome, nome))
        .slice(0, 10);

      const inscritos = await Promise.all(
        matches.map(async (i) => {
          const respDocs = await Promise.all(
            (i.responsavelIds ?? []).map((rid) => db.collection('responsaveis').doc(rid).get()),
          );
          return {
            nome: i.nome,
            ramo: i.ramo,
            ativo: i.ativo,
            telefone: i.telefone ?? undefined,
            registroUEB: i.registroUEB ?? undefined,
            validadeRegistro: i.validadeRegistro ?? undefined,
            valorMensalidade: i.valorMensalidade ?? undefined,
            responsaveis: respDocs
              .map((d) => d.data() as Responsavel | undefined)
              .filter((r): r is Responsavel => !!r)
              .map((r) => ({ nome: r.nome, telefone: r.telefone, isChefe: r.isChefe })),
          };
        }),
      );
      return { inscritos };
    },
  );
}

function buscarAdultos() {
  return ai.defineTool(
    {
      name: 'buscarAdultos',
      description:
        'Busca chefes e responsáveis pelo nome (aceita nome parcial). Retorna telefone, papel e jovens vinculados.',
      inputSchema: z.object({
        nome: z.string().describe('Nome ou parte do nome.'),
        papel: z
          .enum(['todos', 'chefes', 'responsaveis'])
          .optional()
          .describe('Filtrar por papel (default: todos).'),
      }),
      outputSchema: z.object({
        adultos: z.array(
          z.object({
            nome: z.string(),
            telefone: z.string(),
            isChefe: z.boolean(),
            isento: z.boolean().optional(),
            validadeRegistro: z.string().optional(),
            inscritos: z
              .array(z.object({ nome: z.string(), ramo: z.string() }))
              .optional(),
          }),
        ),
      }),
    },
    async ({ nome, papel }) => {
      const snap = await db.collection('responsaveis').get();
      const matches = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Responsavel) }))
        .filter(
          (r) =>
            nomeMatch(r.nome, nome) &&
            (papel === 'chefes' ? r.isChefe : papel === 'responsaveis' ? !r.isChefe : true),
        )
        .slice(0, 10);

      const adultos = await Promise.all(
        matches.map(async (r) => {
          const filhos = await db
            .collection('inscritos')
            .where('responsavelIds', 'array-contains', r.id)
            .where('ativo', '==', true)
            .get();
          return {
            nome: r.nome,
            telefone: r.telefone,
            isChefe: r.isChefe,
            isento: r.isento ?? undefined,
            validadeRegistro: r.validadeRegistro ?? undefined,
            inscritos: filhos.docs.map((d) => {
              const i = d.data() as Inscrito;
              return { nome: i.nome, ramo: i.ramo };
            }),
          };
        }),
      );
      return { adultos };
    },
  );
}

function cadastrarAdulto() {
  return ai.defineTool(
    {
      name: 'cadastrarAdulto',
      description:
        'Cadastra um adulto: chefe (acesso de chefia) ou responsável/pagador. Se o telefone já estiver cadastrado, retorna o cadastro existente sem alterar.',
      inputSchema: z.object({
        nome: z.string(),
        telefone: z
          .string()
          .describe('Telefone WhatsApp com DDD (pode vir formatado; DDI 55 é assumido quando ausente).'),
        isChefe: z
          .boolean()
          .describe('true = chefe do grupo (passa a falar com o bot como chefia); false = responsável.'),
        validadeRegistro: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe('Validade do registro UEB do chefe ("AAAA-MM-DD").'),
        isento: z.boolean().optional().describe('Isento de mensalidades (bolsista).'),
      }),
      outputSchema: z.object({
        adultoId: z.string(),
        existente: z.boolean().describe('true se o telefone já estava cadastrado.'),
      }),
    },
    async (input) => {
      const tel = normalizarTelefone(input.telefone);
      const existente = await findResponsavelByTelefone(tel);
      if (existente) {
        // Repara cadastros antigos gravados sem o DDI.
        if (existente.telefone !== tel) {
          await db.collection('responsaveis').doc(existente.id).update({ telefone: tel });
        }
        await marcarInteressadoConvertido(tel);
        return { adultoId: existente.id, existente: true };
      }
      const ref = await db.collection('responsaveis').add({
        nome: input.nome,
        telefone: tel,
        isChefe: input.isChefe,
        ...(input.validadeRegistro ? { validadeRegistro: input.validadeRegistro } : {}),
        ...(input.isento ? { isento: true } : {}),
      });
      await marcarInteressadoConvertido(tel);
      return { adultoId: ref.id, existente: false };
    },
  );
}

function cadastrarEvento() {
  return ai.defineTool(
    {
      name: 'cadastrarEvento',
      description: 'Cadastra um evento no calendário do grupo.',
      inputSchema: z.object({
        titulo: z.string(),
        data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Data ISO AAAA-MM-DD.'),
        dataFim: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        ramos: z.array(z.string()).optional().describe('["Todos"] ou lista: Lobinho, Escoteiro, Senior, Pioneiro.'),
        local: z.string().optional(),
        descricao: z.string().optional().describe('O que levar, observações.'),
        valor: z
          .number()
          .optional()
          .describe('Taxa por participante em R$; omita para evento gratuito.'),
      }),
      outputSchema: z.object({ eventoId: z.string() }),
    },
    async (input) => {
      const ref = await db.collection('eventos').add({
        titulo: input.titulo,
        dataInicio: Timestamp.fromDate(new Date(`${input.data}T12:00:00-03:00`)),
        dataFim: input.dataFim ? Timestamp.fromDate(new Date(`${input.dataFim}T12:00:00-03:00`)) : null,
        ramos: input.ramos?.length ? input.ramos : ['Todos'],
        local: input.local ?? null,
        descricao: input.descricao ?? null,
        valor: input.valor ?? null,
      });
      return { eventoId: ref.id };
    },
  );
}

function enviarAviso(ctx: ToolContext) {
  // Canais broadcast configurados no admin — a IA escolhe pelo nome,
  // usando a descrição "uso" de cada um (vai na description da tool).
  const canais = (ctx.config.canaisBroadcast ?? []).filter(
    (c) => c.nome?.trim() && c.jid?.trim(),
  );
  return ai.defineTool(
    {
      name: 'enviarAviso',
      description:
        'Envia um aviso para o grupo de pais, para um canal broadcast configurado, para os responsáveis de um ramo, ou para um telefone específico.' +
        (canais.length
          ? ` Canais disponíveis (destino="canal"): ${canais
              .map((c) => `"${c.nome}"${c.uso ? ` — ${c.uso}` : ''}`)
              .join('; ')}.`
          : ''),
      inputSchema: z.object({
        destino: z.enum(['grupo_pais', 'ramo', 'telefone', 'canal']),
        ramo: z.enum(['Lobinho', 'Escoteiro', 'Senior', 'Pioneiro']).optional(),
        telefone: z.string().optional(),
        canal: canais.length
          ? z
              .enum(canais.map((c) => c.nome.trim()) as [string, ...string[]])
              .optional()
          : z.never().optional(),
        texto: z.string().describe('Texto do aviso.'),
      }),
      outputSchema: z.object({
        destinatarios: z.number(),
        erro: z.string().optional(),
      }),
    },
    async ({ destino, ramo, telefone, canal, texto }) => {
      if (destino === 'canal') {
        const alvo = canais.find((c) => c.nome === canal);
        if (!alvo) {
          return { destinatarios: 0, erro: 'Canal não configurado ou sem JID.' };
        }
        await enqueueWhatsapp({ to: alvo.jid, kind: 'text', text: `📢 ${texto}` });
        return { destinatarios: 1 };
      }
      if (destino === 'grupo_pais') {
        if (!ctx.config.grupoPaisJid) return { destinatarios: 0 };
        await enqueueWhatsapp({ to: ctx.config.grupoPaisJid, kind: 'text', text: `📢 ${texto}` });
        return { destinatarios: 1 };
      }
      if (destino === 'telefone' && telefone) {
        await enqueueWhatsapp({ to: normalizarTelefone(telefone), kind: 'text', text: `📢 ${texto}` });
        return { destinatarios: 1 };
      }
      if (destino === 'ramo' && ramo) {
        const inscritos = await db
          .collection('inscritos')
          .where('ramo', '==', ramo)
          .where('ativo', '==', true)
          .get();
        const responsavelIds = new Set<string>();
        inscritos.docs.forEach((d) =>
          ((d.data() as Inscrito).responsavelIds ?? []).forEach((r) => responsavelIds.add(r)),
        );
        let count = 0;
        for (const rid of responsavelIds) {
          const resp = (await db.collection('responsaveis').doc(rid).get()).data() as
            | Responsavel
            | undefined;
          if (resp?.telefone) {
            await enqueueWhatsapp({ to: resp.telefone, kind: 'text', text: `📢 ${texto}` });
            count++;
          }
        }
        return { destinatarios: count };
      }
      return { destinatarios: 0 };
    },
  );
}

function darBaixaMensalidade() {
  return ai.defineTool(
    {
      name: 'darBaixaMensalidade',
      description: 'Marca uma mensalidade como PAGO (baixa manual pela chefia).',
      inputSchema: z.object({
        telefoneResponsavel: z.string().describe('Telefone do responsável.'),
        competencia: COMPETENCIA,
      }),
      outputSchema: z.object({ baixada: z.boolean(), competencia: z.string().optional() }),
    },
    async ({ telefoneResponsavel, competencia }) => {
      const resp = await findResponsavelByTelefone(telefoneResponsavel);
      if (!resp) return { baixada: false };
      const responsavelId = resp.id;

      let docSnap: DocumentSnapshot | null = null;
      if (competencia) {
        const d = await db.collection('mensalidades').doc(`${responsavelId}_${competencia}`).get();
        docSnap = d.exists ? d : null;
      } else {
        const q = await db
          .collection('mensalidades')
          .where('responsavelId', '==', responsavelId)
          .where('status', 'in', ['PENDENTE', 'ATRASADO'])
          .orderBy('competencia', 'desc')
          .limit(1)
          .get();
        docSnap = q.empty ? null : q.docs[0];
      }
      if (!docSnap) return { baixada: false };
      const data = docSnap.data() as Mensalidade;
      await db
        .collection('mensalidades')
        .doc(docSnap.id)
        .update({ status: 'PAGO', pagoEm: Timestamp.now() });
      return { baixada: true, competencia: data.competencia };
    },
  );
}

function cadastrarInscrito() {
  return ai.defineTool(
    {
      name: 'cadastrarInscrito',
      description:
        'Cadastra um jovem inscrito. Vincula o responsável pelo telefone (criando o cadastro se necessário); sem responsável, o jovem vira autopagador via telefoneInscrito. Se o jovem já estiver cadastrado (mesmo nome+ramo ou mesmo telefone), retorna o existente sem duplicar.',
      inputSchema: z.object({
        nome: z.string(),
        ramo: z.enum(['Lobinho', 'Escoteiro', 'Senior', 'Pioneiro']),
        telefoneResponsavel: z
          .string()
          .optional()
          .describe('Telefone WhatsApp do responsável (obrigatório se telefoneInscrito ausente).'),
        nomeResponsavel: z.string().optional(),
        telefoneInscrito: z
          .string()
          .optional()
          .describe('Telefone WhatsApp do próprio jovem (opcional).'),
        registroUEB: z.string().optional(),
        validadeRegistro: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe('Validade do registro UEB ("AAAA-MM-DD").'),
        valorMensalidade: z.number().optional(),
      }),
      outputSchema: z.object({
        inscritoId: z.string().optional(),
        responsavelId: z.string().optional(),
        existente: z.boolean().optional().describe('true se o jovem já estava cadastrado.'),
        erro: z.string().optional(),
      }),
    },
    async (input) => {
      const telResp = input.telefoneResponsavel
        ? normalizarTelefone(input.telefoneResponsavel)
        : undefined;
      const telInscrito = input.telefoneInscrito
        ? normalizarTelefone(input.telefoneInscrito)
        : undefined;
      if (!telResp && !telInscrito) {
        return { erro: 'Informe telefoneResponsavel ou telefoneInscrito.' };
      }
      const responsavelId = telResp
        ? await findOrCreateResponsavel(telResp, input.nomeResponsavel ?? 'Responsável')
        : undefined;
      if (telInscrito) await marcarInteressadoConvertido(telInscrito);

      // Dedup: jovem ativo com mesmo nome+ramo ou mesmo telefone → reaproveita.
      const ativos = await db.collection('inscritos').where('ativo', '==', true).get();
      const existente = ativos.docs.find((d) => {
        const i = d.data() as Inscrito;
        return (
          (i.ramo === input.ramo && normalizarNome(i.nome) === normalizarNome(input.nome)) ||
          (telInscrito && i.telefone && variantesTelefone(i.telefone).includes(telInscrito))
        );
      });
      if (existente) {
        const data = existente.data() as Inscrito;
        const ids = new Set(data.responsavelIds ?? []);
        if (responsavelId) ids.add(responsavelId);
        if (ids.size > (data.responsavelIds ?? []).length) {
          await existente.ref.update({ responsavelIds: [...ids] });
        }
        return { inscritoId: existente.id, responsavelId, existente: true };
      }

      const ref = await db.collection('inscritos').add({
        nome: input.nome,
        ramo: input.ramo,
        ativo: true,
        telefone: telInscrito || null,
        registroUEB: input.registroUEB ?? null,
        validadeRegistro: input.validadeRegistro ?? null,
        valorMensalidade: input.valorMensalidade ?? null,
        responsavelIds: responsavelId ? [responsavelId] : [],
      });
      return { inscritoId: ref.id, responsavelId };
    },
  );
}

function editarCadastro() {
  return ai.defineTool(
    {
      name: 'editarCadastro',
      description:
        'Edita qualquer campo de um cadastro existente — jovem inscrito (nome, ramo, ativo, registro UEB, validade, valor de mensalidade, telefone, responsáveis vinculados) ou adulto (nome, telefone, isChefe, isento, validade). Localiza pelo nome (match parcial) ou pelo id; só altera os campos informados. Em campos de texto opcionais, "" remove o valor.',
      inputSchema: z.object({
        tipo: z
          .enum(['inscrito', 'adulto'])
          .describe('inscrito = jovem; adulto = responsável ou chefe.'),
        nome: z
          .string()
          .optional()
          .describe('Nome (ou parte) para localizar o cadastro. Omita se informar id.'),
        id: z
          .string()
          .optional()
          .describe('Id do documento — use quando o nome for ambíguo (vem em "candidatos").'),
        incluirInativos: z
          .boolean()
          .optional()
          .describe('Buscar também inscritos desligados (default: somente ativos).'),
        novoNome: z.string().optional(),
        telefone: z
          .string()
          .optional()
          .describe(
            'Telefone WhatsApp com DDD. No inscrito pode ser removido com ""; no adulto é obrigatório.',
          ),
        validadeRegistro: z
          .string()
          .regex(/^(\d{4}-\d{2}-\d{2})?$/)
          .optional()
          .describe('"AAAA-MM-DD"; "" remove.'),
        ramo: z.enum(['Lobinho', 'Escoteiro', 'Senior', 'Pioneiro']).optional(),
        ativo: z.boolean().optional().describe('false desliga o jovem.'),
        registroUEB: z.string().optional().describe('"" remove.'),
        valorMensalidade: z
          .number()
          .optional()
          .describe('Valor específico da mensalidade para este jovem.'),
        voltarValorPadrao: z
          .boolean()
          .optional()
          .describe('true limpa valorMensalidade e volta ao valor padrão do grupo.'),
        adicionarResponsaveis: z
          .array(
            z.object({
              telefone: z.string(),
              nome: z
                .string()
                .optional()
                .describe('Nome — usado se o telefone ainda não for cadastrado.'),
            }),
          )
          .optional()
          .describe('Responsáveis a vincular ao jovem (cria o cadastro se o telefone não existir).'),
        removerResponsaveis: z
          .array(z.string())
          .optional()
          .describe('Telefones de responsáveis a desvincular do jovem.'),
        isChefe: z
          .boolean()
          .optional()
          .describe('true promove a chefe; false rebaixa a responsável.'),
        isento: z.boolean().optional().describe('Isento de mensalidades (bolsista).'),
      }),
      outputSchema: z.object({
        ok: z.boolean().optional(),
        id: z.string().optional(),
        alterados: z.array(z.string()).optional(),
        erro: z.string().optional(),
        candidatos: z
          .array(z.object({ id: z.string(), nome: z.string(), detalhe: z.string() }))
          .optional()
          .describe('Nome ambíguo: repita a chamada com o id do cadastro correto.'),
      }),
    },
    async (input) => {
      const isInscrito = input.tipo === 'inscrito';
      if (isInscrito && (input.isChefe !== undefined || input.isento !== undefined)) {
        return { erro: 'isChefe/isento só valem para adultos — use tipo "adulto".' };
      }
      if (
        !isInscrito &&
        (input.ramo !== undefined ||
          input.ativo !== undefined ||
          input.registroUEB !== undefined ||
          input.valorMensalidade !== undefined ||
          input.voltarValorPadrao ||
          input.adicionarResponsaveis?.length ||
          input.removerResponsaveis?.length ||
          input.incluirInativos)
      ) {
        return {
          erro: 'Campos de jovem (ramo, ativo, registroUEB, mensalidade, responsáveis) só valem para tipo "inscrito".',
        };
      }

      const col = isInscrito ? 'inscritos' : 'responsaveis';
      let alvo: DocumentSnapshot | undefined;
      if (input.id) {
        const d = await db.collection(col).doc(input.id).get();
        if (!d.exists) return { erro: 'Cadastro não encontrado para o id informado.' };
        alvo = d;
      } else {
        if (!input.nome) return { erro: 'Informe nome ou id do cadastro.' };
        const snap = await db.collection(col).get();
        const matches = snap.docs.filter((d) => {
          const data = d.data();
          return (
            nomeMatch(data.nome as string, input.nome!) &&
            (isInscrito ? input.incluirInativos || (data as Inscrito).ativo : true)
          );
        });
        if (!matches.length) {
          return {
            erro: `Nenhum ${isInscrito ? 'jovem ativo' : 'adulto'} encontrado com esse nome${isInscrito ? ' (tente incluirInativos)' : ''}.`,
          };
        }
        if (matches.length > 1) {
          return {
            erro: 'Nome ambíguo — repita a chamada com o id.',
            candidatos: matches.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                nome: data.nome as string,
                detalhe: isInscrito
                  ? `${(data as Inscrito).ramo}${(data as Inscrito).ativo ? '' : ' (inativo)'}`
                  : `${(data as Responsavel).isChefe ? 'chefe' : 'responsável'} · ${(data as Responsavel).telefone}`,
              };
            }),
          };
        }
        alvo = matches[0];
      }

      const updates: Record<string, unknown> = {};
      const alterados: string[] = [];
      const set = (campo: string, valor: unknown) => {
        updates[campo] = valor;
        alterados.push(campo);
      };

      if (input.novoNome) set('nome', input.novoNome.trim());
      if (input.validadeRegistro !== undefined) {
        set('validadeRegistro', input.validadeRegistro || null);
      }

      if (isInscrito) {
        const i = alvo.data() as Inscrito;
        if (input.ramo) set('ramo', input.ramo);
        if (input.ativo !== undefined) set('ativo', input.ativo);
        if (input.registroUEB !== undefined) set('registroUEB', input.registroUEB || null);
        if (input.valorMensalidade !== undefined) {
          set('valorMensalidade', input.valorMensalidade);
        } else if (input.voltarValorPadrao) {
          set('valorMensalidade', null);
        }
        if (input.telefone !== undefined) {
          const tel = input.telefone ? normalizarTelefone(input.telefone) : null;
          if (tel) {
            const outro = await findInscritoByTelefone(tel);
            if (outro && outro.id !== alvo.id) {
              return { erro: `Telefone já está vinculado ao jovem ${outro.nome}.` };
            }
          }
          set('telefone', tel);
        }
        const ids = new Set(i.responsavelIds ?? []);
        for (const r of input.adicionarResponsaveis ?? []) {
          const rid = await findOrCreateResponsavel(r.telefone, r.nome ?? 'Responsável');
          ids.add(rid);
        }
        for (const tel of input.removerResponsaveis ?? []) {
          const resp = await findResponsavelByTelefone(tel);
          if (resp) ids.delete(resp.id);
        }
        const antes = [...(i.responsavelIds ?? [])].sort();
        const depois = [...ids].sort();
        if (JSON.stringify(antes) !== JSON.stringify(depois)) {
          set('responsavelIds', [...ids]);
        }
      } else {
        if (input.isChefe !== undefined) set('isChefe', input.isChefe);
        if (input.isento !== undefined) set('isento', input.isento);
        if (input.telefone !== undefined) {
          if (!input.telefone) {
            return { erro: 'Telefone do adulto é obrigatório — não pode ser removido.' };
          }
          const tel = normalizarTelefone(input.telefone);
          const outro = await findResponsavelByTelefone(tel);
          if (outro && outro.id !== alvo.id) {
            return { erro: `Telefone já pertence a ${outro.nome}.` };
          }
          set('telefone', tel);
        }
      }

      if (!alterados.length) {
        return { erro: 'Nada para alterar — informe ao menos um campo novo.' };
      }
      await alvo.ref.update(updates);
      return { ok: true, id: alvo.id, alterados };
    },
  );
}

function listarInteressados() {
  return ai.defineTool(
    {
      name: 'listarInteressados',
      description: 'Lista os interessados recentes que pediram informações sobre o grupo.',
      inputSchema: z.object({
        quantidade: z.number().int().min(1).max(20).optional(),
      }),
      outputSchema: z.object({
        interessados: z.array(
          z.object({ nome: z.string().optional(), telefone: z.string(), mensagem: z.string().optional(), status: z.string() }),
        ),
      }),
    },
    async ({ quantidade }) => {
      const snap = await db
        .collection('interessados')
        .orderBy('criadoEm', 'desc')
        .limit(quantidade ?? 10)
        .get();
      return {
        interessados: snap.docs.map((d) => {
          const i = d.data();
          return {
            nome: i.nome ?? undefined,
            telefone: i.telefone,
            mensagem: i.mensagem ?? undefined,
            status: i.status,
          };
        }),
      };
    },
  );
}

function removerInteressado() {
  return ai.defineTool(
    {
      name: 'removerInteressado',
      description:
        'Apaga registros de interessado pelo telefone (remove todos os registros desse número, inclusive duplicados) ou pelo nome. Para manter o histórico sem apagar, use listarInteressados e peça para arquivar no painel.',
      inputSchema: z.object({
        telefone: z.string().optional().describe('Telefone do interessado.'),
        nome: z.string().optional().describe('Nome ou parte do nome (se o telefone for omitido).'),
      }),
      outputSchema: z.object({
        removidos: z.number(),
        erro: z.string().optional(),
        opcoes: z.array(z.object({ nome: z.string(), telefone: z.string() })).optional(),
      }),
    },
    async ({ telefone, nome }) => {
      if (!telefone && !nome) {
        return { removidos: 0, erro: 'Informe telefone ou nome.' };
      }
      const snap = await db.collection('interessados').get();
      const alvos = snap.docs.filter((d) => {
        const i = d.data() as Interessado;
        if (telefone) return variantesTelefone(telefone).includes(i.telefone);
        return i.nome ? nomeMatch(i.nome, nome!) : false;
      });
      if (!alvos.length) return { removidos: 0, erro: 'Nenhum interessado encontrado.' };

      // Só por nome e mais de uma pessoa → pede o telefone para especificar.
      const telefones = new Set(alvos.map((d) => (d.data() as Interessado).telefone));
      if (!telefone && telefones.size > 1) {
        return {
          removidos: 0,
          erro: 'Mais de um interessado corresponde — informe o telefone.',
          opcoes: alvos.map((d) => {
            const i = d.data() as Interessado;
            return { nome: i.nome ?? '—', telefone: i.telefone };
          }),
        };
      }

      await Promise.all(alvos.map((d) => d.ref.delete()));
      return { removidos: alvos.length };
    },
  );
}

function resumoInadimplencia() {
  return ai.defineTool(
    {
      name: 'resumoInadimplencia',
      description: 'Resumo financeiro: quantas mensalidades pendentes/atrasadas/pagas e valor total em aberto.',
      inputSchema: z.object({ competencia: COMPETENCIA }),
      outputSchema: z.object({
        pendentes: z.number(),
        atrasadas: z.number(),
        pagas: z.number(),
        valorEmAberto: z.number(),
      }),
    },
    async ({ competencia }) => {
      let query: Query = db.collection('mensalidades');
      if (competencia) query = query.where('competencia', '==', competencia);
      const snap = await query.get();
      let pendentes = 0;
      let atrasadas = 0;
      let pagas = 0;
      let valorEmAberto = 0;
      snap.docs.forEach((d) => {
        const m = d.data() as Mensalidade;
        if (m.status === 'PAGO') pagas++;
        else if (m.status === 'ATRASADO') {
          atrasadas++;
          valorEmAberto += m.valor;
        } else {
          pendentes++;
          valorEmAberto += m.valor;
        }
      });
      return { pendentes, atrasadas, pagas, valorEmAberto };
    },
  );
}

// ---------------------------------------------------------------------------
// Convites de evento (RSVP + pagamento)
// ---------------------------------------------------------------------------

function consultarConvites(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'consultarConvites',
      description:
        'Lista os convites de evento dos seus inscritos: evento, convidado, confirmação (RSVP) e status do pagamento.',
      inputSchema: z.object({}),
      outputSchema: z.object({
        convites: z.array(
          z.object({
            convidado: z.string(),
            evento: z.string(),
            data: z.string(),
            rsvp: z.string(),
            pagamento: z.string(),
            valor: z.number().optional(),
          }),
        ),
      }),
    },
    async () => {
      if (!ctx.responsavel) return { convites: [] };
      const convites = await convitesDoResponsavel(ctx.responsavel.id);
      const titulos = await titulosEventos(convites.map((c) => c.eventoId));
      return {
        convites: convites
          .sort(
            (a, b) =>
              (titulos.get(a.eventoId)?.dataInicio.toMillis() ?? 0) -
              (titulos.get(b.eventoId)?.dataInicio.toMillis() ?? 0),
          )
          .slice(0, 15)
          .map((c) => {
            const ev = titulos.get(c.eventoId);
            return {
              convidado: c.nomeConvidado,
              evento: ev?.titulo ?? c.eventoId,
              data: ev?.dataInicio.toDate().toLocaleDateString('pt-BR') ?? '',
              rsvp: c.rsvp,
              pagamento: c.pagamento,
              valor: c.valor ?? undefined,
            };
          }),
      };
    },
  );
}

function responderConviteEvento(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'responderConviteEvento',
      description:
        'Registra a resposta do responsável a um convite de evento: confirmar ou recusar presença. Ao confirmar evento pago, envia o Pix automaticamente.',
      inputSchema: z.object({
        resposta: z.enum(['confirmar', 'recusar']),
        nomeConvidado: NOME_CONVIDADO,
        evento: EVENTO_NOME,
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        motivo: z.string().optional(),
        opcoes: z.array(z.object({ convidado: z.string(), evento: z.string() })).optional(),
        convidado: z.string().optional(),
        evento: z.string().optional(),
        rsvp: z.string().optional(),
        pixEnviado: z.boolean().optional(),
        valor: z.number().optional(),
      }),
    },
    async ({ resposta, nomeConvidado, evento }) => {
      if (!ctx.responsavel) {
        return { ok: false, motivo: 'Responsável não identificado.' };
      }
      const meus = await convitesDoResponsavel(ctx.responsavel.id);
      const elegiveis = meus.filter((c) =>
        resposta === 'confirmar' ? c.rsvp === 'PENDENTE' : c.rsvp !== 'RECUSADO',
      );
      const filtrados = await filtrarConvites(elegiveis, { nomeConvidado, evento });
      if (!filtrados.length) {
        return { ok: false, motivo: 'Nenhum convite pendente encontrado para essa resposta.' };
      }
      if (filtrados.length > 1) {
        return {
          ok: false,
          motivo: 'Mais de um convite corresponde — especifique o convidado ou o evento.',
          opcoes: (await opcoesConvites(filtrados)).map(({ convidado, evento }) => ({
            convidado,
            evento,
          })),
        };
      }

      const c = filtrados[0];
      const evSnap = await db.collection('eventos').doc(c.eventoId).get();
      const ev = evSnap.exists ? (evSnap.data() as Evento) : undefined;

      if (resposta === 'recusar') {
        await db
          .collection('convites_evento')
          .doc(c.id)
          .update({ rsvp: 'RECUSADO', respondidoEm: Timestamp.now() });
        let motivo: string | undefined;
        if (c.pagamento === 'PAGO') {
          motivo = 'Pagamento já registrado — a chefia foi avisada para verificar o estorno.';
          if (ctx.config.grupoChefiaJid) {
            await enqueueWhatsapp({
              to: ctx.config.grupoChefiaJid,
              kind: 'text',
              text:
                `↩️ ${ctx.responsavel.nome} recusou o convite de ${c.nomeConvidado} para ` +
                `"${ev?.titulo ?? c.eventoId}" com pagamento já registrado ` +
                `(R$ ${(c.valor ?? 0).toFixed(2).replace('.', ',')}). Verificar estorno.`,
            });
          }
        }
        return { ok: true, rsvp: 'RECUSADO', convidado: c.nomeConvidado, evento: ev?.titulo, motivo };
      }

      await db
        .collection('convites_evento')
        .doc(c.id)
        .update({ rsvp: 'CONFIRMADO', respondidoEm: Timestamp.now() });
      let pixEnviado = false;
      if (c.pagamento === 'PENDENTE' && c.valor && ev) {
        const { copiaECola, qrPngBase64 } = await gerarOuAtualizarPixConvite(c, ev, ctx.config);
        await enviarPixConvite({
          telefone: ctx.telefone,
          convite: c,
          evento: ev,
          copiaECola,
          qrPngBase64,
        });
        pixEnviado = true;
      }
      return {
        ok: true,
        rsvp: 'CONFIRMADO',
        convidado: c.nomeConvidado,
        evento: ev?.titulo,
        pixEnviado,
        valor: c.valor ?? undefined,
      };
    },
  );
}

function gerarPixEvento(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'gerarPixEvento',
      description:
        'Envia o QR Code Pix + copia-e-cola da taxa de um evento para o solicitante. Pedir o Pix já confirma a presença.',
      inputSchema: z.object({ nomeConvidado: NOME_CONVIDADO, evento: EVENTO_NOME }),
      outputSchema: z.object({
        enviado: z.boolean(),
        motivo: z.string().optional(),
        opcoes: z.array(z.object({ convidado: z.string(), evento: z.string() })).optional(),
        convidado: z.string().optional(),
        evento: z.string().optional(),
        valor: z.number().optional(),
      }),
    },
    async ({ nomeConvidado, evento }) => {
      if (!ctx.responsavel) {
        return { enviado: false, motivo: 'Responsável não identificado.' };
      }
      const meus = await convitesDoResponsavel(ctx.responsavel.id);
      const filtrados = await filtrarConvites(
        meus.filter((c) => c.pagamento === 'PENDENTE'),
        { nomeConvidado, evento },
      );
      if (!filtrados.length) {
        return { enviado: false, motivo: 'Nenhuma taxa de evento pendente encontrada.' };
      }
      if (filtrados.length > 1) {
        return {
          enviado: false,
          motivo: 'Mais de uma cobrança corresponde — especifique o convidado ou o evento.',
          opcoes: (await opcoesConvites(filtrados)).map(({ convidado, evento }) => ({
            convidado,
            evento,
          })),
        };
      }
      const c = filtrados[0];
      const evSnap = await db.collection('eventos').doc(c.eventoId).get();
      if (!evSnap.exists) return { enviado: false, motivo: 'Evento do convite não encontrado.' };
      const ev = evSnap.data() as Evento;

      const { copiaECola, qrPngBase64 } = await gerarOuAtualizarPixConvite(c, ev, ctx.config);
      await enviarPixConvite({
        telefone: ctx.telefone,
        convite: c,
        evento: ev,
        copiaECola,
        qrPngBase64,
      });
      if (c.rsvp === 'PENDENTE') {
        await db
          .collection('convites_evento')
          .doc(c.id)
          .update({ rsvp: 'CONFIRMADO', respondidoEm: Timestamp.now() });
      }
      return { enviado: true, convidado: c.nomeConvidado, evento: ev.titulo, valor: c.valor ?? undefined };
    },
  );
}

// ---------------------------------------------------------------------------
// Convites de evento — somente chefia
// ---------------------------------------------------------------------------

function consultarConvidadosEvento() {
  return ai.defineTool(
    {
      name: 'consultarConvidadosEvento',
      description:
        'Lista os convidados de um evento com status de confirmação (RSVP) e pagamento, mais o resumo (confirmados, pendentes, recusados, valor recebido/em aberto).',
      inputSchema: z.object({ evento: EVENTO_NOME }),
      outputSchema: z.object({
        erro: z.string().optional(),
        evento: z.string().optional(),
        resumo: z
          .object({
            total: z.number(),
            confirmados: z.number(),
            recusados: z.number(),
            pendentes: z.number(),
            pagos: z.number(),
            dispensados: z.number(),
            valorRecebido: z.number(),
            valorEmAberto: z.number(),
          })
          .optional(),
        convidados: z
          .array(
            z.object({
              convidado: z.string(),
              rsvp: z.string(),
              pagamento: z.string(),
              valor: z.number().optional(),
              enviado: z.boolean(),
            }),
          )
          .optional(),
      }),
    },
    async ({ evento }) => {
      const ev = await resolverEvento(evento);
      if (!ev) return { erro: 'Evento não encontrado.' };
      const convites = (await convitesDoEvento(ev.id)).sort((a, b) =>
        a.nomeConvidado.localeCompare(b.nomeConvidado),
      );
      let pagos = 0;
      let valorRecebido = 0;
      let valorEmAberto = 0;
      for (const c of convites) {
        if (c.pagamento === 'PAGO') {
          pagos++;
          valorRecebido += c.valor ?? 0;
        } else if (c.pagamento === 'PENDENTE') {
          valorEmAberto += c.valor ?? 0;
        }
      }
      return {
        evento: ev.titulo,
        resumo: {
          total: convites.length,
          confirmados: convites.filter((c) => c.rsvp === 'CONFIRMADO').length,
          recusados: convites.filter((c) => c.rsvp === 'RECUSADO').length,
          pendentes: convites.filter((c) => c.rsvp === 'PENDENTE').length,
          pagos,
          dispensados: convites.filter((c) => c.pagamento === 'ISENTO').length,
          valorRecebido,
          valorEmAberto,
        },
        convidados: convites.map((c) => ({
          convidado: c.nomeConvidado,
          rsvp: c.rsvp,
          pagamento: c.pagamento,
          valor: c.valor ?? undefined,
          enviado: !!c.enviadoEm,
        })),
      };
    },
  );
}

function convidarParticipantesEvento() {
  return ai.defineTool(
    {
      name: 'convidarParticipantesEvento',
      description:
        'Adiciona convidados a um evento (RSVP + pagamento via WhatsApp). Por padrão convida todos os inscritos ativos dos ramos do evento mais todos os chefes — cada chefe paga por padrão; use dispensarPagamentoEvento para isentar caso a caso. Pode filtrar inscritos por ramo ou por nomes.',
      inputSchema: z.object({
        evento: EVENTO_NOME,
        ramo: z
          .enum(['Lobinho', 'Escoteiro', 'Senior', 'Pioneiro'])
          .optional()
          .describe('Restringe os convites a um ramo.'),
        nomes: z
          .array(z.string())
          .optional()
          .describe('Nomes específicos de inscritos para convidar (match parcial).'),
        incluirChefes: z
          .boolean()
          .default(true)
          .describe('Inclui todos os chefes como convidados. Passe false para convidar só inscritos.'),
      }),
      outputSchema: z.object({
        erro: z.string().optional(),
        evento: z.string().optional(),
        criados: z.number().optional(),
        existentes: z.number().optional(),
        semPagador: z.array(z.string()).optional(),
        chefesCriados: z.number().optional(),
        chefesExistentes: z.number().optional(),
      }),
    },
    async ({ evento, ramo, nomes, incluirChefes }) => {
      const ev = await resolverEvento(evento);
      if (!ev) return { erro: 'Evento não encontrado.' };

      const snap = await db.collection('inscritos').where('ativo', '==', true).get();
      const todos = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Inscrito) }));
      let alvo: typeof todos;
      if (nomes?.length) {
        alvo = todos.filter((i) => nomes.some((n) => nomeMatch(i.nome, n)));
      } else {
        const ramosAlvo = ramo ? [ramo] : ev.ramos.includes('Todos') ? null : ev.ramos;
        alvo = todos.filter((i) => !ramosAlvo || ramosAlvo.includes(i.ramo));
      }
      if (!alvo.length && !incluirChefes) {
        return { erro: 'Nenhum inscrito ativo encontrado para convidar.' };
      }

      const r = alvo.length
        ? await adicionarConvidados(ev.id, alvo.map((i) => i.id))
        : { criados: 0, existentes: 0, semPagador: [] };
      const chefes = incluirChefes
        ? await adicionarChefes(ev.id)
        : { criados: 0, existentes: 0, semPagador: [] };
      return {
        evento: ev.titulo,
        criados: r.criados,
        existentes: r.existentes,
        semPagador: [...r.semPagador, ...chefes.semPagador],
        chefesCriados: chefes.criados,
        chefesExistentes: chefes.existentes,
      };
    },
  );
}

function enviarConvitesEventoTool(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'enviarConvitesEvento',
      description:
        'Envia por WhatsApp os convites ainda não enviados de um evento (texto + Pix quando o evento tem valor).',
      inputSchema: z.object({ evento: EVENTO_NOME }),
      outputSchema: z.object({
        erro: z.string().optional(),
        evento: z.string().optional(),
        enviados: z.number().optional(),
      }),
    },
    async ({ evento }) => {
      const ev = await resolverEvento(evento);
      if (!ev) return { erro: 'Evento não encontrado.' };
      const { enviados } = await enviarConvitesPendentes(ev.id, ctx.config);
      return { evento: ev.titulo, enviados };
    },
  );
}

function dispensarPagamentoEvento() {
  return ai.defineTool(
    {
      name: 'dispensarPagamentoEvento',
      description:
        'Dispensa a taxa de evento de um convidado (pagamento → ISENTO), caso a caso — ex.: bolsista/isento de mensalidade. O convite e o RSVP seguem normais, sem Pix a pagar.',
      inputSchema: z.object({ nomeConvidado: NOME_CONVIDADO, evento: EVENTO_NOME }),
      outputSchema: z.object({
        ok: z.boolean(),
        motivo: z.string().optional(),
        opcoes: z.array(z.object({ convidado: z.string(), evento: z.string() })).optional(),
        convidado: z.string().optional(),
        evento: z.string().optional(),
        valor: z.number().optional(),
      }),
    },
    async ({ nomeConvidado, evento }) => {
      const ev = await resolverEvento(evento);
      if (!ev) return { ok: false, motivo: 'Evento não encontrado.' };
      const filtrados = await filtrarConvites(
        (await convitesDoEvento(ev.id)).filter((c) => c.pagamento === 'PENDENTE'),
        { nomeConvidado },
      );
      if (!filtrados.length) {
        return { ok: false, motivo: 'Nenhuma taxa pendente encontrada para dispensar.' };
      }
      if (filtrados.length > 1) {
        return {
          ok: false,
          motivo: 'Mais de um convite corresponde — especifique o convidado.',
          opcoes: (await opcoesConvites(filtrados)).map(({ convidado, evento }) => ({
            convidado,
            evento,
          })),
        };
      }
      const c = filtrados[0];
      await db
        .collection('convites_evento')
        .doc(c.id)
        .update({ pagamento: 'ISENTO' });
      return { ok: true, convidado: c.nomeConvidado, evento: ev.titulo, valor: c.valor ?? undefined };
    },
  );
}

function removerConvidadosEvento(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'removerConvidadosEvento',
      description:
        'Remove convidados de um evento pelo nome (inscritos ou chefes). Convite já pago não é apagado: vira RECUSADO e a chefia é avisada para verificar estorno.',
      inputSchema: z.object({
        evento: EVENTO_NOME,
        nomes: z.array(z.string()).describe('Nomes dos convidados a remover (match parcial).'),
      }),
      outputSchema: z.object({
        erro: z.string().optional(),
        evento: z.string().optional(),
        removidos: z.array(z.string()).optional(),
        recusadosPagos: z.array(z.string()).optional(),
        naoEncontrados: z.array(z.string()).optional(),
      }),
    },
    async ({ evento, nomes }) => {
      const ev = await resolverEvento(evento);
      if (!ev) return { erro: 'Evento não encontrado.' };
      const convites = await convitesDoEvento(ev.id);

      const removidos: string[] = [];
      const recusadosPagos: string[] = [];
      const naoEncontrados: string[] = [];
      const processados = new Set<string>();

      for (const nome of nomes) {
        const alvo = convites.filter((c) => !processados.has(c.id) && nomeMatch(c.nomeConvidado, nome));
        if (!alvo.length) {
          naoEncontrados.push(nome);
          continue;
        }
        for (const c of alvo) {
          processados.add(c.id);
          if (c.pagamento === 'PAGO') {
            await db
              .collection('convites_evento')
              .doc(c.id)
              .update({ rsvp: 'RECUSADO', respondidoEm: Timestamp.now() });
            recusadosPagos.push(c.nomeConvidado);
            if (ctx.config.grupoChefiaJid) {
              await enqueueWhatsapp({
                to: ctx.config.grupoChefiaJid,
                kind: 'text',
                text:
                  `↩️ Convite de ${c.nomeConvidado} para "${ev.titulo}" removido com ` +
                  `pagamento já registrado (R$ ${(c.valor ?? 0).toFixed(2).replace('.', ',')}). ` +
                  `Verificar estorno.`,
              });
            }
          } else {
            await db.collection('convites_evento').doc(c.id).delete();
            removidos.push(c.nomeConvidado);
          }
        }
      }
      return { evento: ev.titulo, removidos, recusadosPagos, naoEncontrados };
    },
  );
}

function darBaixaPagamentoEvento() {
  return ai.defineTool(
    {
      name: 'darBaixaPagamentoEvento',
      description:
        'Marca a taxa de evento de um convidado como PAGO (baixa manual pela chefia). Também confirma a presença.',
      inputSchema: z.object({
        telefoneResponsavel: z.string().describe('Telefone do responsável.'),
        nomeConvidado: NOME_CONVIDADO,
        evento: EVENTO_NOME,
      }),
      outputSchema: z.object({
        baixada: z.boolean(),
        motivo: z.string().optional(),
        opcoes: z.array(z.object({ convidado: z.string(), evento: z.string() })).optional(),
        convidado: z.string().optional(),
        evento: z.string().optional(),
        valor: z.number().optional(),
      }),
    },
    async ({ telefoneResponsavel, nomeConvidado, evento }) => {
      const resp = await findResponsavelByTelefone(telefoneResponsavel);
      if (!resp) return { baixada: false, motivo: 'Responsável não encontrado.' };
      const filtrados = await filtrarConvites(
        (await convitesDoResponsavel(resp.id)).filter((c) => c.pagamento === 'PENDENTE'),
        { nomeConvidado, evento },
      );
      if (!filtrados.length) {
        return { baixada: false, motivo: 'Nenhuma taxa de evento pendente para esse responsável.' };
      }
      if (filtrados.length > 1) {
        return {
          baixada: false,
          motivo: 'Mais de uma cobrança corresponde — especifique.',
          opcoes: (await opcoesConvites(filtrados)).map(({ convidado, evento }) => ({
            convidado,
            evento,
          })),
        };
      }
      const c = filtrados[0];
      await db.collection('convites_evento').doc(c.id).update({
        pagamento: 'PAGO',
        pagoEm: Timestamp.now(),
        rsvp: 'CONFIRMADO',
        respondidoEm: Timestamp.now(),
      });
      const evSnap = await db.collection('eventos').doc(c.eventoId).get();
      return {
        baixada: true,
        convidado: c.nomeConvidado,
        evento: evSnap.exists ? (evSnap.data() as Evento).titulo : c.eventoId,
        valor: c.valor ?? undefined,
      };
    },
  );
}

// ---------------------------------------------------------------------------
// Avisos agendados — somente chefia
// ---------------------------------------------------------------------------

/** Campos de agenda compartilhados entre agendarAviso e editarAviso. */
const RECORRENCIA_INPUT = {
  recorrencia: z
    .enum(['unico', 'diario', 'semanal', 'mensal'])
    .optional()
    .describe('Frequência do envio (default: "unico").'),
  dataHora: z
    .string()
    .optional()
    .describe('Obrigatório para "unico": "AAAA-MM-DD HH:mm" (só a data = 09:00).'),
  hora: z.string().optional().describe('"HH:mm" para diario/semanal/mensal (default "09:00").'),
  diaSemana: z
    .number()
    .int()
    .min(0)
    .max(6)
    .optional()
    .describe('Semanal: 0=domingo … 6=sábado.'),
  diaMes: z.number().int().min(1).max(28).optional().describe('Mensal: dia do mês (1-28).'),
};

interface RecorrenciaInput {
  recorrencia?: 'unico' | 'diario' | 'semanal' | 'mensal';
  dataHora?: string;
  hora?: string;
  diaSemana?: number;
  diaMes?: number;
}

/** Converte os campos de agenda em RecorrenciaAviso; string = mensagem de erro. */
function montaRecorrencia(i: RecorrenciaInput): RecorrenciaAviso | string {
  const hora = /^\d{1,2}:\d{2}$/.test(i.hora ?? '') ? i.hora! : '09:00';
  switch (i.recorrencia ?? 'unico') {
    case 'unico': {
      if (!i.dataHora) {
        return 'Para aviso único informe dataHora ("AAAA-MM-DD HH:mm" ou só a data = 09:00).';
      }
      const s = i.dataHora.trim();
      const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})/.exec(s);
      const iso = m
        ? `${m[1]}T${m[2]}:00-03:00`
        : /^\d{4}-\d{2}-\d{2}$/.test(s)
          ? `${s}T${hora}:00-03:00`
          : null;
      if (!iso) return 'dataHora inválida — use "AAAA-MM-DD HH:mm".';
      return { tipo: 'unico', em: Timestamp.fromDate(new Date(iso)) };
    }
    case 'diario':
      return { tipo: 'diario', hora };
    case 'semanal':
      if (i.diaSemana == null) return 'Para recorrência semanal informe diaSemana (0=domingo … 6=sábado).';
      return { tipo: 'semanal', diaSemana: i.diaSemana, hora };
    case 'mensal':
      if (!i.diaMes) return 'Para recorrência mensal informe diaMes (1-28).';
      return { tipo: 'mensal', diaMes: i.diaMes, hora };
  }
}

function listarAvisos() {
  return ai.defineTool(
    {
      name: 'listarAvisos',
      description:
        'Lista os avisos e lembretes agendados — rotinas automáticas do sistema e avisos customizados — com agenda, destino, status e próximo envio.',
      inputSchema: z.object({
        somenteAtivos: z.boolean().optional().describe('Somente avisos ativos (default: todos).'),
      }),
      outputSchema: z.object({
        avisos: z.array(
          z.object({
            titulo: z.string(),
            tipo: z.string(),
            sistema: z.boolean(),
            ativo: z.boolean(),
            agenda: z.string(),
            destino: z.string(),
            proximoEnvio: z.string().optional(),
          }),
        ),
      }),
    },
    async ({ somenteAtivos }) => {
      const snap = await db.collection('avisos').get();
      let docs = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Aviso) }));
      if (somenteAtivos) docs = docs.filter((a) => a.ativo);
      docs.sort((a, b) => Number(b.sistema) - Number(a.sistema) || a.titulo.localeCompare(b.titulo));
      return {
        avisos: docs.map((a) => ({
          titulo: a.titulo,
          tipo: a.tipo,
          sistema: a.sistema,
          ativo: a.ativo,
          agenda: descricaoRecorrencia(a.recorrencia),
          destino: descricaoDestino(a.destino),
          proximoEnvio: a.proximoEnvioEm
            ? a.proximoEnvioEm.toDate().toLocaleString('pt-BR', { timeZone: TIMEZONE })
            : undefined,
        })),
      };
    },
  );
}

function agendarAviso(ctx: ToolContext) {
  const canais = (ctx.config.canaisBroadcast ?? []).filter(
    (c) => c.nome?.trim() && c.jid?.trim(),
  );
  return ai.defineTool(
    {
      name: 'agendarAviso',
      description:
        'Agenda um aviso/lembrete para envio futuro ou recorrente (uma vez, diário, semanal ou mensal). O texto aceita placeholders {{nome}}, {{grupo.nome}}, {{hoje}}, {{competencia}} e {{valorAberto}} (destino em_atraso). Use enviarAviso para envio imediato; use listarAvisos para conferir o que já está agendado.',
      inputSchema: z.object({
        titulo: z.string().describe('Nome curto que identifica o aviso na lista.'),
        texto: z.string().describe('Texto do aviso (aceita placeholders).'),
        destino: z
          .enum([
            'grupo_pais',
            'grupo_chefia',
            'todos_responsaveis',
            'chefes',
            'ramo',
            'em_atraso',
            'convidados_evento',
            'telefone',
            'canal',
          ])
          .describe('Para quem enviar.'),
        ramo: z.enum(['Lobinho', 'Escoteiro', 'Senior', 'Pioneiro']).optional(),
        evento: EVENTO_NOME.describe('Obrigatório para destino "convidados_evento".'),
        telefone: z.string().optional().describe('Obrigatório para destino "telefone".'),
        canal: canais.length
          ? z.enum(canais.map((c) => c.nome.trim()) as [string, ...string[]]).optional()
          : z.never().optional(),
        ...RECORRENCIA_INPUT,
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        erro: z.string().optional(),
        avisoId: z.string().optional(),
        proximoEnvio: z.string().optional(),
      }),
    },
    async (input) => {
      let destino: DestinoAviso;
      switch (input.destino) {
        case 'grupo_pais':
          destino = { tipo: 'grupoPais' };
          break;
        case 'grupo_chefia':
          destino = { tipo: 'grupoChefia' };
          break;
        case 'todos_responsaveis':
          destino = { tipo: 'segmento', segmento: 'todosResponsaveis' };
          break;
        case 'chefes':
          destino = { tipo: 'segmento', segmento: 'chefes' };
          break;
        case 'ramo':
          if (!input.ramo) return { ok: false, erro: 'Para destino "ramo" informe o ramo.' };
          destino = { tipo: 'segmento', segmento: 'responsaveisRamo', ramo: input.ramo };
          break;
        case 'em_atraso':
          destino = { tipo: 'segmento', segmento: 'responsaveisEmAtraso' };
          break;
        case 'convidados_evento': {
          const ev = await resolverEvento(input.evento);
          if (!ev) return { ok: false, erro: 'Evento não encontrado para os convidados.' };
          destino = { tipo: 'segmento', segmento: 'convidadosEvento', eventoId: ev.id };
          break;
        }
        case 'telefone':
          if (!input.telefone) return { ok: false, erro: 'Para destino "telefone" informe o telefone.' };
          destino = { tipo: 'jid', jid: normalizarTelefone(input.telefone) };
          break;
        case 'canal': {
          const alvo = canais.find((c) => c.nome === input.canal);
          if (!alvo) return { ok: false, erro: 'Canal não configurado ou sem JID.' };
          destino = { tipo: 'canal', nome: alvo.nome };
          break;
        }
      }

      const rec = montaRecorrencia(input);
      if (typeof rec === 'string') return { ok: false, erro: rec };
      const proxima = proximoEnvio(rec, hojeBrasil());
      if (!proxima) return { ok: false, erro: 'A data/hora informada já passou.' };

      const ref = await db.collection('avisos').add({
        sistema: false,
        titulo: input.titulo,
        tipo: 'texto',
        ativo: true,
        template: input.texto,
        destino,
        recorrencia: rec,
        proximoEnvioEm: proxima,
        criadoEm: Timestamp.now(),
      } satisfies Omit<Aviso, 'params' | 'ultimoEnvioEm'>);
      return {
        ok: true,
        avisoId: ref.id,
        proximoEnvio: proxima.toDate().toLocaleString('pt-BR', { timeZone: TIMEZONE }),
      };
    },
  );
}

function editarAviso() {
  return ai.defineTool(
    {
      name: 'editarAviso',
      description:
        'Pausa, reativa, reagenda, edita o texto ou remove um aviso agendado (busca parcial pelo título). Rotinas de sistema podem ser pausadas, reativadas, reagendadas e ter o texto editado — nunca removidas.',
      inputSchema: z.object({
        titulo: z.string().describe('Nome (ou parte) do aviso/rotina.'),
        acao: z.enum(['pausar', 'ativar', 'reagendar', 'editar_texto', 'remover']),
        texto: z.string().optional().describe('Novo texto (para acao="editar_texto").'),
        ...RECORRENCIA_INPUT,
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        titulo: z.string().optional(),
        motivo: z.string().optional(),
        opcoes: z.array(z.object({ titulo: z.string() })).optional(),
      }),
    },
    async (input) => {
      const snap = await db.collection('avisos').get();
      const alvos = snap.docs.filter((d) =>
        nomeMatch((d.data() as Aviso).titulo, input.titulo),
      );
      if (!alvos.length) {
        return { ok: false, motivo: 'Nenhum aviso encontrado — confira os títulos com listarAvisos.' };
      }
      if (alvos.length > 1) {
        return {
          ok: false,
          motivo: 'Mais de um aviso corresponde — especifique o título.',
          opcoes: alvos.map((d) => ({ titulo: (d.data() as Aviso).titulo })),
        };
      }
      const alvo = alvos[0];
      const a = alvo.data() as Aviso;

      switch (input.acao) {
        case 'pausar':
          await alvo.ref.update({ ativo: false });
          break;
        case 'ativar':
          // proximoEnvioEm=null → dispatcher recalcula pela recorrência atual.
          await alvo.ref.update({ ativo: true, proximoEnvioEm: null });
          break;
        case 'remover':
          if (a.sistema) {
            return { ok: false, motivo: 'Rotina de sistema não pode ser removida — use "pausar".' };
          }
          await alvo.ref.delete();
          break;
        case 'editar_texto':
          if (!input.texto) return { ok: false, motivo: 'Informe o novo texto.' };
          await alvo.ref.update({ template: input.texto });
          break;
        case 'reagendar': {
          const rec = montaRecorrencia({ ...input, recorrencia: input.recorrencia ?? a.recorrencia.tipo });
          if (typeof rec === 'string') return { ok: false, motivo: rec };
          await alvo.ref.update({ recorrencia: rec, proximoEnvioEm: null });
          break;
        }
      }
      return { ok: true, titulo: a.titulo };
    },
  );
}

// ---------------------------------------------------------------------------
// Montagem por persona
// ---------------------------------------------------------------------------

/**
 * Retorna o conjunto de tools liberado para a persona do remetente.
 * Essa função é o "gate" de segurança — tools de escrita só existem
 * para a chefia.
 */
export function buildTools(ctx: ToolContext) {
  switch (ctx.persona) {
    case 'chefia':
      return [
        consultarMensalidades(ctx),
        gerarPixMensalidade(ctx),
        listarEventos(ctx),
        infoGrupo(ctx),
        consultarConvites(ctx),
        responderConviteEvento(ctx),
        gerarPixEvento(ctx),
        buscarInscritos(),
        buscarAdultos(),
        cadastrarAdulto(),
        cadastrarEvento(),
        enviarAviso(ctx),
        listarAvisos(),
        agendarAviso(ctx),
        editarAviso(),
        darBaixaMensalidade(),
        cadastrarInscrito(),
        editarCadastro(),
        listarInteressados(),
        removerInteressado(),
        resumoInadimplencia(),
        consultarConvidadosEvento(),
        convidarParticipantesEvento(),
        enviarConvitesEventoTool(ctx),
        removerConvidadosEvento(ctx),
        dispensarPagamentoEvento(),
        darBaixaPagamentoEvento(),
        escalarParaChefia(ctx),
      ];
    case 'responsavel':
      return [
        consultarMensalidades(ctx),
        gerarPixMensalidade(ctx),
        listarEventos(ctx),
        infoGrupo(ctx),
        consultarConvites(ctx),
        responderConviteEvento(ctx),
        gerarPixEvento(ctx),
        escalarParaChefia(ctx),
      ];
    case 'jovem':
      return [listarEventos(ctx), infoGrupo(ctx), escalarParaChefia(ctx)];
    case 'curioso':
      return [listarEventos(ctx), infoGrupo(ctx), registrarInteresse(ctx), escalarParaChefia(ctx)];
  }
}
