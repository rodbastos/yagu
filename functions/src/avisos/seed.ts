import { Aviso, db, DestinoAviso, RecorrenciaAviso, Timestamp, TipoAviso } from '../firestore';
import { proximoEnvio, hojeBrasil } from './agenda';
import { DIAS_AVISO_REGISTRO } from './registro';
import {
  TEMPLATE_COBRANCA,
  TEMPLATE_COBRANCA_CAPTION,
} from '../payments/cobranca';
import {
  TEMPLATE_LEMBRETE_MENSALIDADE,
  TEMPLATE_LEMBRETE_EVENTO,
  TEMPLATE_VALIDADE,
  TEMPLATE_VALIDADE_RESUMO,
  TEMPLATE_RESUMO,
} from './rotinas';

interface AvisoSistema {
  id: string;
  titulo: string;
  tipo: TipoAviso;
  recorrencia: RecorrenciaAviso;
  template?: string;
  destino?: DestinoAviso;
  params?: Record<string, unknown>;
}

/**
 * Rotinas de sistema — equivalentes das crons antigas, agora dirigidas por
 * docs editáveis na coleção `avisos` (pausar/reagendar/editar template e
 * destino na página de Avisos). `lembrete-mensalidades` e `lembrete-eventos`
 * dividem a antiga cron diária de lembretes em dois avisos gerenciáveis.
 * Templates gravados aqui são os defaults — editáveis; se apagados do doc,
 * a rotina cai no default embutido em `rotinas.ts`/`payments/cobranca.ts`.
 */
const AVISOS_SISTEMA: AvisoSistema[] = [
  {
    id: 'cobranca-mensal',
    titulo: 'Cobrança mensal (Pix)',
    tipo: 'cobrancaMensal',
    recorrencia: { tipo: 'diario', hora: '09:00' },
    template: TEMPLATE_COBRANCA,
    params: { templateCaption: TEMPLATE_COBRANCA_CAPTION },
  },
  {
    id: 'lembrete-mensalidades',
    titulo: 'Lembretes de mensalidade',
    tipo: 'lembreteMensalidade',
    recorrencia: { tipo: 'diario', hora: '09:20' },
    template: TEMPLATE_LEMBRETE_MENSALIDADE,
    params: { diasAntes: 3, diasDepois: 3 },
  },
  {
    id: 'lembrete-eventos',
    titulo: 'Lembretes de eventos',
    tipo: 'lembreteEvento',
    recorrencia: { tipo: 'diario', hora: '09:20' },
    template: TEMPLATE_LEMBRETE_EVENTO,
    destino: { tipo: 'grupoPais' },
    params: { marcos: [7, 1] },
  },
  {
    id: 'aviso-validade-registro',
    titulo: 'Validade de registro UEB',
    tipo: 'validadeRegistro',
    recorrencia: { tipo: 'diario', hora: '09:40' },
    template: TEMPLATE_VALIDADE,
    destino: { tipo: 'grupoChefia' },
    params: { diasAviso: DIAS_AVISO_REGISTRO, templateResumo: TEMPLATE_VALIDADE_RESUMO },
  },
  {
    id: 'resumo-semanal-chefia',
    titulo: 'Resumo semanal da chefia',
    tipo: 'resumoSemanal',
    recorrencia: { tipo: 'semanal', diaSemana: 1, hora: '08:00' },
    template: TEMPLATE_RESUMO,
    destino: { tipo: 'grupoChefia' },
    params: { diasEventos: 14 },
  },
];

export const IDS_AVISOS_SISTEMA = AVISOS_SISTEMA.map((s) => s.id);

/**
 * Cria os docs das rotinas de sistema se não existirem (`.create()` —
 * idempotente, nunca sobrescreve edições feitas no admin). O dispatcher só
 * chama quando falta algum slug — docs novos nunca nascem vencidos
 * (`proximoEnvio` só retorna instante futuro).
 */
export async function seedAvisosSistema(): Promise<void> {
  const agora = hojeBrasil();
  for (const s of AVISOS_SISTEMA) {
    try {
      await db.collection('avisos').doc(s.id).create({
        sistema: true,
        titulo: s.titulo,
        tipo: s.tipo,
        ativo: true,
        template: s.template ?? null,
        params: s.params ?? null,
        destino: s.destino ?? null,
        recorrencia: s.recorrencia,
        proximoEnvioEm: proximoEnvio(s.recorrencia, agora),
        criadoEm: Timestamp.now(),
      } satisfies Omit<Aviso, 'ultimoEnvioEm'>);
    } catch (err: any) {
      if (err?.code !== 6 && err?.code !== 'already-exists') throw err; // já existe = ok
    }
  }
}
