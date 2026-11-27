import { MessageData, z } from 'genkit';
import { ai, geminiFlash } from './genkit';
import { resolvePersona, PersonaContext } from './personas';
import { buildSystemPrompt } from './prompts';
import { buildTools } from './tools';
import {
  ChatMessage,
  db,
  getConfig,
  inscritosDoResponsavel,
  Timestamp,
  TurnoLog,
} from '../firestore';
import { mensalidadesEmAberto } from '../payments/receipt';
import { convitesDoResponsavel, titulosEventos } from '../payments/convites';

const MAX_HISTORY = 10;

async function loadHistory(telefone: string): Promise<ChatMessage[]> {
  const snap = await db
    .collection('sessoes_chat')
    .doc(telefone)
    .collection('mensagens')
    .orderBy('timestamp', 'desc')
    .limit(MAX_HISTORY)
    .get();
  return snap.docs.reverse().map((d) => d.data() as ChatMessage);
}

export async function appendHistory(telefone: string, userText: string, modelText: string): Promise<void> {
  const msgs = db.collection('sessoes_chat').doc(telefone).collection('mensagens');
  const batch = db.batch();
  batch.set(msgs.doc(), { role: 'user', text: userText, timestamp: Timestamp.now() });
  batch.set(msgs.doc(), { role: 'model', text: modelText, timestamp: Timestamp.now() });
  // Mantém apenas as últimas MAX_HISTORY mensagens.
  const old = await msgs.orderBy('timestamp', 'desc').offset(MAX_HISTORY).get();
  old.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

/** Serializa mensagens genkit para JSON legível no log de turnos. */
function serializeMessages(msgs: MessageData[]): unknown[] {
  return msgs.map((m) => ({
    role: m.role,
    parts: (m.content ?? []).map((p) => {
      if (p.text !== undefined) return { text: p.text };
      if (p.toolRequest) {
        return { toolRequest: { name: p.toolRequest.name, input: p.toolRequest.input } };
      }
      if (p.toolResponse) {
        return { toolResponse: { name: p.toolResponse.name, output: p.toolResponse.output } };
      }
      return p;
    }),
  }));
}

/** Contexto extra injetado no system prompt conforme a persona. */
async function buildExtraContext(pctx: PersonaContext): Promise<string> {
  if (pctx.responsavel) {
    const r = pctx.responsavel;
    const cadastro = [
      r.isChefe ? 'chefe' : 'responsável',
      r.isento ? 'isento de mensalidade' : null,
      r.validadeRegistro ? `registro UEB até ${r.validadeRegistro}` : null,
    ].filter(Boolean);
    const linhas = [`Cadastro: ${r.nome} — ${cadastro.join(', ')}.`];

    const filhos = await inscritosDoResponsavel(r.id);
    const ativos = filhos.filter((f) => f.ativo);
    if (ativos.length) {
      linhas.push('Inscritos sob responsabilidade:');
      for (const f of ativos) {
        const info = [
          f.ramo,
          f.registroUEB ? `UEB ${f.registroUEB}` : null,
          f.validadeRegistro ? `registro até ${f.validadeRegistro}` : null,
          f.telefone ? `tel ${f.telefone}` : null,
          f.valorMensalidade != null ? `mensalidade R$ ${f.valorMensalidade.toFixed(2)}` : null,
        ].filter(Boolean);
        linhas.push(`- ${f.nome} (${info.join(', ')})`);
      }
    }

    const abertas = await mensalidadesEmAberto(r.id);
    if (abertas.length) {
      linhas.push(
        `Mensalidades em aberto: ${abertas
          .map((m) => `${m.competencia} R$ ${m.valor.toFixed(2)} (${m.status})`)
          .join(', ')}`,
      );
    }

    const convites = (await convitesDoResponsavel(r.id)).filter(
      (c) => c.rsvp === 'PENDENTE' || c.pagamento === 'PENDENTE',
    );
    if (convites.length) {
      const titulos = await titulosEventos(convites.map((c) => c.eventoId));
      linhas.push('Convites de evento aguardando resposta/pagamento:');
      for (const c of convites) {
        const ev = titulos.get(c.eventoId);
        const data = ev?.dataInicio.toDate().toLocaleDateString('pt-BR') ?? '';
        const valor = c.pagamento === 'PENDENTE' ? ` — R$ ${(c.valor ?? 0).toFixed(2)}` : '';
        linhas.push(`- ${c.nomeConvidado}: ${ev?.titulo ?? 'evento'} ${data} (rsvp ${c.rsvp}${valor})`);
      }
    }
    return linhas.join('\n');
  }
  if (pctx.inscrito) {
    const i = pctx.inscrito;
    const info = [
      i.ramo,
      i.registroUEB ? `UEB ${i.registroUEB}` : null,
      i.validadeRegistro ? `registro até ${i.validadeRegistro}` : null,
    ].filter(Boolean);
    return `Jovem identificado: ${i.nome} (${info.join(', ')}).`;
  }
  return '';
}

function nomePessoa(pctx: PersonaContext): string | undefined {
  return pctx.responsavel?.nome ?? pctx.inscrito?.nome ?? pctx.pushName;
}

export const whatsappReplyFlow = ai.defineFlow(
  {
    name: 'whatsappReply',
    inputSchema: z.object({
      /** Telefone do remetente (dígitos) — chave da sessão de chat. */
      telefone: z.string(),
      /** JID para onde a resposta será enviada (telefone ou grupo). */
      replyTo: z.string(),
      text: z.string(),
      pushName: z.string().optional(),
      /** Observação sobre mídia recebida (ex.: comprovante não identificado). */
      mediaNota: z.string().optional(),
    }),
    outputSchema: z.object({ reply: z.string(), persona: z.string() }),
  },
  async (input) => {
    const config = await getConfig();
    const pctx = await resolvePersona(input.telefone, config.atenderJovens, input.pushName);

    const history = await loadHistory(input.telefone);
    const extra = await buildExtraContext(pctx);
    const system = buildSystemPrompt(pctx.persona, {
      config,
      nomePessoa: nomePessoa(pctx),
      extra: extra || undefined,
    });
    const tools = buildTools({
      persona: pctx.persona,
      telefone: input.telefone,
      replyTo: input.replyTo,
      responsavel: pctx.responsavel,
      inscrito: pctx.inscrito,
      config,
    });

    const userText = input.mediaNota ? `${input.text}\n\n[obs: ${input.mediaNota}]` : input.text;

    const messages: MessageData[] = [
      ...history.map(
        (m): MessageData => ({ role: m.role as MessageData['role'], content: [{ text: m.text }] }),
      ),
      { role: 'user', content: [{ text: userText }] },
    ];

    const turnoRef = db
      .collection('sessoes_chat')
      .doc(input.telefone)
      .collection('turnos')
      .doc();
    const turnoBase: Omit<TurnoLog, 'generated' | 'reply' | 'error'> = {
      timestamp: Timestamp.now(),
      persona: pctx.persona,
      system,
      // Só a mensagem do turno — o histórico já está em `mensagens`.
      input: serializeMessages(messages.slice(-1)),
    };

    try {
      const resp = await ai.generate({
        model: geminiFlash,
        system,
        messages,
        tools,
      });
      const reply = resp.text || 'Desculpe, não consegui processar sua mensagem. Pode repetir?';
      await appendHistory(input.telefone, input.text, reply);
      // resp.messages ecoa [system?] + input + geradas — loga só as novas.
      const sysOffset = resp.messages[0]?.role === 'system' ? 1 : 0;
      await turnoRef.set({
        ...turnoBase,
        generated: serializeMessages(resp.messages.slice(sysOffset + messages.length)),
        reply,
      });
      return { reply, persona: pctx.persona };
    } catch (err) {
      await turnoRef.set({ ...turnoBase, error: String(err) }).catch(() => {});
      throw err;
    }
  },
);
