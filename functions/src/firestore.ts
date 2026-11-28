import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

if (!getApps().length) {
  initializeApp();
}

export const db = getFirestore();
export { Timestamp };

// ---------------------------------------------------------------------------
// Tipos das collections
// ---------------------------------------------------------------------------

export type Persona = 'chefia' | 'responsavel' | 'jovem' | 'curioso';
export type Ramo = 'Lobinho' | 'Escoteiro' | 'Senior' | 'Pioneiro';
export type StatusMensalidade = 'PENDENTE' | 'PAGO' | 'ATRASADO';
export type StatusInteressado = 'NOVO' | 'CONTATADO' | 'CONVERTIDO' | 'ARQUIVADO';

export interface Inscrito {
  nome: string;
  registroUEB?: string;
  /** Validade do registro UEB ("AAAA-MM-DD"). Avisos de vencimento saem na rotina diária. */
  validadeRegistro?: string;
  ramo: Ramo;
  ativo: boolean;
  /** Sobrescreve o valor padrão da mensalidade; se ausente, usa config.valorMensalidadePadrao. */
  valorMensalidade?: number;
  /** Telefone WhatsApp do próprio jovem (opcional) — identifica a persona `jovem`. */
  telefone?: string;
  responsavelIds: string[];
}

export interface Responsavel {
  nome: string;
  /** Apenas dígitos com DDI+DDD, ex.: "5512999999999". Chave de busca do WhatsApp. */
  telefone: string;
  isChefe: boolean;
  /** Validade do registro UEB do chefe ("AAAA-MM-DD"). Avisos de vencimento saem na rotina diária. */
  validadeRegistro?: string;
  /** Bolsista/isento: a cobrança mensal não gera mensalidades para este responsável. */
  isento?: boolean;
}

export interface Mensalidade {
  responsavelId: string;
  /** "2026-11" */
  competencia: string;
  valor: number;
  status: StatusMensalidade;
  pixTxid?: string;
  pixCopiaECola?: string;
  vencimento?: Timestamp;
  pagoEm?: Timestamp;
  comprovanteE2E?: string;
  /** Texto livre (cobrança manual, ex. "Mar, Abr e Mai — João e Maria") anexado ao lembrete/cobrança. */
  descricao?: string;
  criadoEm: Timestamp;
}

export interface Evento {
  titulo: string;
  dataInicio: Timestamp;
  dataFim?: Timestamp;
  /** ["Todos"] ou lista de ramos. */
  ramos: string[];
  descricao?: string;
  local?: string;
  /** Taxa por participante em R$; ausente = evento gratuito (convite sem cobrança). */
  valor?: number;
}

export type StatusRsvp = 'PENDENTE' | 'CONFIRMADO' | 'RECUSADO';
/** ISENTO: taxa dispensada pela chefia caso a caso; NAO_EXIGIDO: evento gratuito. */
export type StatusPagamentoConvite = 'NAO_EXIGIDO' | 'PENDENTE' | 'PAGO' | 'ISENTO';

/**
 * Convite de evento — `convites_evento/{eventoId}_{inscritoId|chefeId}`.
 * O responsável (pagador) confirma a presença pelo WhatsApp; quando o evento
 * tem valor, o pagamento do Pix confirma automaticamente (rsvp → CONFIRMADO).
 */
export interface ConviteEvento {
  eventoId: string;
  /** Ausente quando o convidado é um chefe — nesse caso o pagador é ele mesmo. */
  inscritoId?: string;
  /** Presente quando o convidado é um chefe (convite da chefia). */
  chefeId?: string;
  /** Denormalizado para exibição sem join. */
  nomeConvidado: string;
  /** Responsável que confirma e paga (pode ser o jovem autopagador). */
  responsavelId: string;
  /** Telefone WhatsApp para onde o convite foi/será enviado (snapshot). */
  telefone: string;
  rsvp: StatusRsvp;
  /** NAO_EXIGIDO quando o evento é gratuito. */
  pagamento: StatusPagamentoConvite;
  /** Snapshot do valor do evento no momento do convite. */
  valor?: number;
  pixTxid?: string;
  pixCopiaECola?: string;
  enviadoEm?: Timestamp;
  respondidoEm?: Timestamp;
  pagoEm?: Timestamp;
  comprovanteE2E?: string;
  criadoEm: Timestamp;
}

export interface Interessado {
  nome?: string;
  telefone: string;
  mensagem?: string;
  criadoEm: Timestamp;
  status: StatusInteressado;
}

// ---------------------------------------------------------------------------
// Avisos agendados — `avisos/{id}`
// ---------------------------------------------------------------------------

/**
 * 'texto' é o tipo customizado (template + destino); os demais são rotinas de
 * sistema com gerador próprio em `avisos/rotinas.ts` (criadas via seed, docs
 * com slug fixo — podem ser pausadas/reagendadas na página de Avisos, nunca
 * removidas).
 */
export type TipoAviso =
  | 'texto'
  | 'cobrancaMensal'
  | 'lembreteMensalidade'
  | 'lembreteEvento'
  | 'validadeRegistro'
  | 'resumoSemanal';

export type SegmentoAviso =
  | 'todosResponsaveis'
  | 'chefes'
  | 'responsaveisRamo'
  | 'responsaveisEmAtraso'
  | 'convidadosEvento';

/** Destino de um aviso 'texto': JID de grupo/canal ou segmento de pessoas (envio individual). */
export type DestinoAviso =
  | { tipo: 'grupoPais' | 'grupoChefia' }
  | { tipo: 'canal'; nome: string }
  | { tipo: 'jid'; jid: string }
  | { tipo: 'segmento'; segmento: SegmentoAviso; ramo?: string; eventoId?: string };

export type RecorrenciaAviso =
  | { tipo: 'unico'; em: Timestamp }
  | { tipo: 'diario'; hora: string }
  | { tipo: 'semanal'; diaSemana: number; hora: string }
  | { tipo: 'mensal'; diaMes: number; hora: string };

export interface Aviso {
  /** true = rotina de sistema (seed); pode pausar/reagendar, nunca remover. */
  sistema: boolean;
  titulo: string;
  ativo: boolean;
  tipo: TipoAviso;
  /** Template com placeholders {{chave}} — obrigatório para tipo 'texto'. */
  template?: string | null;
  /** Parâmetros do gerador de sistema (ex.: { marcos: [7,1] } no lembreteEvento). */
  params?: Record<string, unknown> | null;
  /** Destino do aviso — rotinas sem destino próprio têm roteamento interno. */
  destino?: DestinoAviso | null;
  recorrencia: RecorrenciaAviso;
  /** Próximo disparo; null = ainda não calculado (dispatcher preenche). */
  proximoEnvioEm?: Timestamp | null;
  ultimoEnvioEm?: Timestamp;
  criadoEm: Timestamp;
}

export interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  /** Quem falou, em sessões de grupo (sessões de DM deixam vazio). */
  autor?: string;
  timestamp: Timestamp;
}

/**
 * Log de auditoria por turno do agente — `sessoes_chat/{telefone}/turnos`.
 * Guarda o system prompt renderizado, a mensagem do turno e as mensagens
 * geradas pelo modelo (tool calls inclusos). O histórico não é repetido
 * aqui — fica em `mensagens`. Diferente de `mensagens`, nunca é aparado.
 */
export interface TurnoLog {
  persona: Persona;
  system: string;
  input: unknown[];
  generated?: unknown[];
  reply?: string;
  error?: string;
  timestamp: Timestamp;
}

/** Canal broadcast extra configurável no admin (máx. 4). */
export interface CanalBroadcast {
  /** Nome curto do canal — usado pela IA para escolher o destino do aviso. */
  nome: string;
  /** JID do grupo/canal WhatsApp (ex.: "12036...@g.us", "...@newsletter"). */
  jid: string;
  /** Descrição de quando usar o canal — lida pela IA na escolha do destino. */
  uso?: string;
}

export interface AppConfig {
  nomeGrupo: string;
  /** Chave Pix da conta do grupo (ex.: CNPJ, e-mail ou EVP da Caixa). */
  chavePix: string;
  nomeRecebedor: string;
  cidadeRecebedor: string;
  valorMensalidadePadrao: number;
  /** Dia do mês em que a cobrança é disparada (1-28). */
  diaCobranca: number;
  /** Dia do mês do vencimento (1-28). */
  diaVencimento: number;
  /** JID do grupo WhatsApp da chefia (ex.: "12036...@g.us"). */
  grupoChefiaJid?: string;
  /** JID do grupo de pais/responsáveis para avisos broadcast. */
  grupoPaisJid?: string;
  /** Canais broadcast extras (máx. 4) — destinos adicionais da tool enviarAviso. */
  canaisBroadcast?: CanalBroadcast[];
  /** Se false, o agente não conversa com jovens — orienta a falar com os responsáveis. */
  atenderJovens: boolean;
  /** Texto livre com informações institucionais: horário de reunião, endereço, como ingressar etc. */
  infoGrupo?: string;
}

// ---------------------------------------------------------------------------
// Config cacheada (evita leitura a cada mensagem)
// ---------------------------------------------------------------------------

const CONFIG_TTL_MS = 5 * 60 * 1000;
let configCache: { value: AppConfig; at: number } | null = null;

export async function getConfig(): Promise<AppConfig> {
  if (configCache && Date.now() - configCache.at < CONFIG_TTL_MS) {
    return configCache.value;
  }
  const snap = await db.collection('config').doc('app').get();
  if (!snap.exists) {
    throw new Error('Documento config/app não existe no Firestore. Veja docs/setup.md.');
  }
  const value = snap.data() as AppConfig;
  configCache = { value, at: Date.now() };
  return value;
}

/** Invalida o cache de config (útil em testes e após edições no admin). */
export function clearConfigCache(): void {
  configCache = null;
}

// ---------------------------------------------------------------------------
// Telefones
// ---------------------------------------------------------------------------

/**
 * Normaliza um telefone para "somente dígitos com DDI" — assume +55 (Brasil)
 * quando vem só DDD+número (10-11 dígitos). Números já com DDI passam intactos.
 */
export function normalizarTelefone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 10 && digits.length <= 11) return `55${digits}`;
  return digits;
}

/**
 * Variações de um telefone aceitas na busca: com e sem o DDI 55.
 * Cobre cadastros antigos gravados sem o código do país.
 */
export function variantesTelefone(telefone: string): string[] {
  const digits = telefone.replace(/\D/g, '');
  const variantes = new Set([digits]);
  if (digits.startsWith('55') && digits.length >= 12 && digits.length <= 14) {
    variantes.add(digits.slice(2));
  } else if (digits.length >= 10 && digits.length <= 11) {
    variantes.add(`55${digits}`);
  }
  return [...variantes];
}

// ---------------------------------------------------------------------------
// Helpers de leitura
// ---------------------------------------------------------------------------

export async function findResponsavelByTelefone(
  telefone: string,
): Promise<(Responsavel & { id: string }) | null> {
  for (const tel of variantesTelefone(telefone)) {
    const snap = await db
      .collection('responsaveis')
      .where('telefone', '==', tel)
      .limit(1)
      .get();
    if (!snap.empty) {
      const doc = snap.docs[0];
      return { id: doc.id, ...(doc.data() as Responsavel) };
    }
  }
  return null;
}

/** Marca interessados em aberto desse telefone como CONVERTIDO (dedup do funil). */
export async function marcarInteressadoConvertido(telefone: string): Promise<void> {
  for (const tel of variantesTelefone(telefone)) {
    const snap = await db.collection('interessados').where('telefone', '==', tel).get();
    const abertos = snap.docs.filter((d) =>
      ['NOVO', 'CONTATADO'].includes((d.data() as Interessado).status),
    );
    await Promise.all(abertos.map((d) => d.ref.update({ status: 'CONVERTIDO' })));
  }
}

/**
 * Busca responsável pelo telefone (com e sem DDI 55); cria o doc se não
 * existir e já sai com o telefone normalizado. Retorna o id.
 */
export async function findOrCreateResponsavel(
  telefone: string,
  nome: string,
): Promise<string> {
  const tel = normalizarTelefone(telefone);
  const existente = await findResponsavelByTelefone(tel);
  if (existente) {
    // Repara cadastros antigos gravados sem o DDI.
    if (existente.telefone !== tel) {
      await db.collection('responsaveis').doc(existente.id).update({ telefone: tel });
    }
    await marcarInteressadoConvertido(tel);
    return existente.id;
  }
  const ref = await db.collection('responsaveis').add({ nome, telefone: tel, isChefe: false });
  await marcarInteressadoConvertido(tel);
  return ref.id;
}

export async function findInscritoByTelefone(
  telefone: string,
): Promise<(Inscrito & { id: string }) | null> {
  for (const tel of variantesTelefone(telefone)) {
    const snap = await db
      .collection('inscritos')
      .where('telefone', '==', tel)
      .where('ativo', '==', true)
      .limit(1)
      .get();
    if (!snap.empty) {
      const doc = snap.docs[0];
      return { id: doc.id, ...(doc.data() as Inscrito) };
    }
  }
  return null;
}

export async function inscritosDoResponsavel(
  responsavelId: string,
): Promise<(Inscrito & { id: string })[]> {
  const snap = await db
    .collection('inscritos')
    .where('responsavelIds', 'array-contains', responsavelId)
    .get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Inscrito) }));
}

/** Minúsculas, sem acentos e sem espaços nas pontas — base de comparação de nomes. */
export function normalizarNome(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Busca por substring em nome, insensível a acentos e caixa. */
export function nomeMatch(nome: string, busca: string): boolean {
  return normalizarNome(nome).includes(normalizarNome(busca));
}

/** Normaliza o remoteJid/participant da Evolution para "somente dígitos". */
export function jidToTelefone(jid: string): string {
  return jid.replace(/@.*$/, '').replace(/\D/g, '');
}

/** Competência atual no formato "AAAA-MM" (timezone Brasil). */
export function competenciaAtual(): string {
  const now = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }),
  );
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${now.getFullYear()}-${m}`;
}
