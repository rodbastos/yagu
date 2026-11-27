import { Timestamp } from 'firebase/firestore';

export type Ramo = 'Lobinho' | 'Escoteiro' | 'Senior' | 'Pioneiro';
export const RAMOS: Ramo[] = ['Lobinho', 'Escoteiro', 'Senior', 'Pioneiro'];

export type StatusMensalidade = 'PENDENTE' | 'PAGO' | 'ATRASADO';
export type StatusInteressado = 'NOVO' | 'CONTATADO' | 'CONVERTIDO' | 'ARQUIVADO';

export interface Inscrito {
  nome: string;
  registroUEB?: string | null;
  validadeRegistro?: string | null;
  ramo: Ramo;
  ativo: boolean;
  valorMensalidade?: number | null;
  telefone?: string;
  responsavelIds: string[];
}

export interface Responsavel {
  nome: string;
  telefone: string;
  isChefe: boolean;
  isento?: boolean;
  validadeRegistro?: string | null;
}

export interface Mensalidade {
  responsavelId: string;
  competencia: string;
  valor: number;
  status: StatusMensalidade;
  pixTxid?: string;
  pixCopiaECola?: string;
  vencimento?: Timestamp;
  pagoEm?: Timestamp;
}

export interface Evento {
  titulo: string;
  dataInicio: Timestamp;
  dataFim?: Timestamp | null;
  ramos: string[];
  descricao?: string | null;
  local?: string | null;
  /** Taxa por participante em R$; ausente = evento gratuito. */
  valor?: number | null;
}

export type StatusRsvp = 'PENDENTE' | 'CONFIRMADO' | 'RECUSADO';
/** ISENTO: taxa dispensada caso a caso; NAO_EXIGIDO: evento gratuito. */
export type StatusPagamentoConvite = 'NAO_EXIGIDO' | 'PENDENTE' | 'PAGO' | 'ISENTO';

export interface ConviteEvento {
  eventoId: string;
  /** Ausente quando o convidado é um chefe. */
  inscritoId?: string | null;
  /** Presente quando o convidado é um chefe. */
  chefeId?: string | null;
  nomeConvidado: string;
  responsavelId: string;
  telefone: string;
  rsvp: StatusRsvp;
  pagamento: StatusPagamentoConvite;
  valor?: number | null;
  enviadoEm?: Timestamp;
  respondidoEm?: Timestamp;
  pagoEm?: Timestamp;
}

export interface Interessado {
  nome?: string;
  telefone: string;
  mensagem?: string;
  criadoEm: Timestamp;
  status: StatusInteressado;
}

export interface CanalBroadcast {
  nome: string;
  jid: string;
  /** Quando usar o canal — lido pela IA na escolha do destino do aviso. */
  uso?: string;
}

export interface AppConfig {
  nomeGrupo: string;
  chavePix: string;
  nomeRecebedor: string;
  cidadeRecebedor: string;
  valorMensalidadePadrao: number;
  diaCobranca: number;
  diaVencimento: number;
  grupoChefiaJid?: string;
  grupoPaisJid?: string;
  /** Canais broadcast extras (máx. 4) — destinos adicionais da tool enviarAviso. */
  canaisBroadcast?: CanalBroadcast[];
  atenderJovens: boolean;
  infoGrupo?: string;
}
