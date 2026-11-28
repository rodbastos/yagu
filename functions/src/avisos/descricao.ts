import { DestinoAviso, RecorrenciaAviso } from '../firestore';
import { TIMEZONE } from '../config';

const DIAS_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

const ROTULO_SEGMENTO: Record<string, string> = {
  todosResponsaveis: 'todos os responsáveis',
  chefes: 'chefes',
  responsaveisRamo: 'responsáveis do ramo',
  responsaveisEmAtraso: 'responsáveis em atraso',
  convidadosEvento: 'convidados do evento',
};

/** "todo dia às 09:20" — descrição legível da recorrência (para o LLM e logs). */
export function descricaoRecorrencia(r: RecorrenciaAviso): string {
  switch (r.tipo) {
    case 'unico':
      return `uma vez em ${r.em
        .toDate()
        .toLocaleString('pt-BR', { timeZone: TIMEZONE, dateStyle: 'short', timeStyle: 'short' })}`;
    case 'diario':
      return `todo dia às ${r.hora}`;
    case 'semanal':
      return `toda ${DIAS_SEMANA[r.diaSemana]} às ${r.hora}`;
    case 'mensal':
      return `todo dia ${r.diaMes} às ${r.hora}`;
  }
}

/** Descrição legível do destino de um aviso. */
export function descricaoDestino(d?: DestinoAviso | null): string {
  if (!d) return 'roteamento interno';
  switch (d.tipo) {
    case 'grupoPais':
      return 'grupo de pais';
    case 'grupoChefia':
      return 'grupo da chefia';
    case 'canal':
      return `canal "${d.nome}"`;
    case 'jid':
      return d.jid;
    case 'segmento':
      return (
        ROTULO_SEGMENTO[d.segmento] +
        (d.ramo ? ` ${d.ramo}` : '') +
        (d.eventoId ? ` (evento ${d.eventoId})` : '')
      );
  }
}
