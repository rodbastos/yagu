import { RecorrenciaAviso, Timestamp } from '../firestore';
import { TIMEZONE } from '../config';

/**
 * "Agora" com os campos (dia/mês/ano/hora) no fuso de São Paulo — mesma
 * convenção dos outros módulos: Date construído via toLocaleString tem os
 * campos locais iguais ao horário de Brasília.
 */
export function hojeBrasil(): Date {
  return new Date(new Date().toLocaleString('en-US', { timeZone: TIMEZONE }));
}

/** "HH:mm" → [h, m]; inválido retorna null. */
function parseHora(hora: string): [number, number] | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hora.trim());
  if (!m) return null;
  const [h, min] = [+m[1], +m[2]];
  if (h > 23 || min > 59) return null;
  return [h, min];
}

/** Date no mesmo dia de `base`, às `hora` ("HH:mm"); null se hora inválida. */
function noHorario(base: Date, hora: string): Date | null {
  const hm = parseHora(hora);
  if (!hm) return null;
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), hm[0], hm[1]);
}

/**
 * Próximo disparo de uma recorrência a partir de `agora` (campos em horário
 * de Brasília — usar `hojeBrasil()`). Retorna null quando não há próximo
 * (aviso 'unico' já vencido ou hora inválida).
 */
export function proximoEnvio(rec: RecorrenciaAviso, agora: Date): Timestamp | null {
  switch (rec.tipo) {
    case 'unico':
      return rec.em.toMillis() > agora.getTime() ? rec.em : null;
    case 'diario': {
      const hoje = noHorario(agora, rec.hora);
      if (!hoje) return null;
      const alvo = hoje.getTime() > agora.getTime() ? hoje : new Date(hoje.getTime() + 86400000);
      return Timestamp.fromDate(alvo);
    }
    case 'semanal': {
      const hoje = noHorario(agora, rec.hora);
      if (!hoje) return null;
      const alvo = new Date(hoje);
      let delta = (((rec.diaSemana - alvo.getDay()) % 7) + 7) % 7;
      if (delta === 0 && alvo.getTime() <= agora.getTime()) delta = 7;
      alvo.setDate(alvo.getDate() + delta);
      return Timestamp.fromDate(alvo);
    }
    case 'mensal': {
      const hm = parseHora(rec.hora);
      if (!hm || rec.diaMes < 1 || rec.diaMes > 28) return null;
      let alvo = new Date(agora.getFullYear(), agora.getMonth(), rec.diaMes, hm[0], hm[1]);
      if (alvo.getTime() <= agora.getTime()) {
        alvo = new Date(agora.getFullYear(), agora.getMonth() + 1, rec.diaMes, hm[0], hm[1]);
      }
      return Timestamp.fromDate(alvo);
    }
  }
}
