import { z } from 'genkit';
import { Query, DocumentSnapshot } from 'firebase-admin/firestore';
import { ai } from './genkit';
import {
  AppConfig,
  db,
  Evento,
  findOrCreateResponsavel,
  Inscrito,
  Mensalidade,
  nomeMatch,
  Persona,
  Responsavel,
  Timestamp,
} from '../firestore';
import { gerarOuAtualizarPix, enviarCobrancaPix } from '../payments/cobranca';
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
        const tel = telefoneResponsavel.replace(/\D/g, '');
        const snap = await db
          .collection('responsaveis')
          .where('telefone', '==', tel)
          .limit(1)
          .get();
        responsavelId = snap.empty ? undefined : snap.docs[0].id;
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
          local: e.local,
          descricao: e.descricao,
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
      await db.collection('interessados').add({
        nome: nome ?? ctx.telefone,
        telefone: ctx.telefone,
        mensagem,
        criadoEm: Timestamp.now(),
        status: 'NOVO',
      });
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
            telefone: i.telefone,
            registroUEB: i.registroUEB,
            validadeRegistro: i.validadeRegistro,
            valorMensalidade: i.valorMensalidade,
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
            isento: r.isento,
            validadeRegistro: r.validadeRegistro,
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
        telefone: z.string().describe('Telefone WhatsApp com DDD (pode vir formatado).'),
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
      const tel = input.telefone.replace(/\D/g, '');
      const snap = await db
        .collection('responsaveis')
        .where('telefone', '==', tel)
        .limit(1)
        .get();
      if (!snap.empty) return { adultoId: snap.docs[0].id, existente: true };
      const ref = await db.collection('responsaveis').add({
        nome: input.nome,
        telefone: tel,
        isChefe: input.isChefe,
        ...(input.validadeRegistro ? { validadeRegistro: input.validadeRegistro } : {}),
        ...(input.isento ? { isento: true } : {}),
      });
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
      });
      return { eventoId: ref.id };
    },
  );
}

function enviarAviso(ctx: ToolContext) {
  return ai.defineTool(
    {
      name: 'enviarAviso',
      description:
        'Envia um aviso para o grupo de pais, para os responsáveis de um ramo, ou para um telefone específico.',
      inputSchema: z.object({
        destino: z.enum(['grupo_pais', 'ramo', 'telefone']),
        ramo: z.enum(['Lobinho', 'Escoteiro', 'Senior', 'Pioneiro']).optional(),
        telefone: z.string().optional(),
        texto: z.string().describe('Texto do aviso.'),
      }),
      outputSchema: z.object({ destinatarios: z.number() }),
    },
    async ({ destino, ramo, telefone, texto }) => {
      if (destino === 'grupo_pais') {
        if (!ctx.config.grupoPaisJid) return { destinatarios: 0 };
        await enqueueWhatsapp({ to: ctx.config.grupoPaisJid, kind: 'text', text: `📢 ${texto}` });
        return { destinatarios: 1 };
      }
      if (destino === 'telefone' && telefone) {
        await enqueueWhatsapp({ to: telefone.replace(/\D/g, ''), kind: 'text', text: `📢 ${texto}` });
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
      const tel = telefoneResponsavel.replace(/\D/g, '');
      const resp = await db.collection('responsaveis').where('telefone', '==', tel).limit(1).get();
      if (resp.empty) return { baixada: false };
      const responsavelId = resp.docs[0].id;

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
        'Cadastra um jovem inscrito. Vincula o responsável pelo telefone (criando o cadastro se necessário); sem responsável, o jovem vira autopagador via telefoneInscrito.',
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
        erro: z.string().optional(),
      }),
    },
    async (input) => {
      const telResp = input.telefoneResponsavel?.replace(/\D/g, '');
      const telInscrito = input.telefoneInscrito?.replace(/\D/g, '');
      if (!telResp && !telInscrito) {
        return { erro: 'Informe telefoneResponsavel ou telefoneInscrito.' };
      }
      const responsavelId = telResp
        ? await findOrCreateResponsavel(telResp, input.nomeResponsavel ?? 'Responsável')
        : undefined;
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
          return { nome: i.nome, telefone: i.telefone, mensagem: i.mensagem, status: i.status };
        }),
      };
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
        buscarInscritos(),
        buscarAdultos(),
        cadastrarAdulto(),
        cadastrarEvento(),
        enviarAviso(ctx),
        darBaixaMensalidade(),
        cadastrarInscrito(),
        listarInteressados(),
        resumoInadimplencia(),
        escalarParaChefia(ctx),
      ];
    case 'responsavel':
      return [
        consultarMensalidades(ctx),
        gerarPixMensalidade(ctx),
        listarEventos(ctx),
        infoGrupo(ctx),
        escalarParaChefia(ctx),
      ];
    case 'jovem':
      return [listarEventos(ctx), infoGrupo(ctx), escalarParaChefia(ctx)];
    case 'curioso':
      return [listarEventos(ctx), infoGrupo(ctx), registrarInteresse(ctx), escalarParaChefia(ctx)];
  }
}
