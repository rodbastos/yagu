import { describe, expect, it } from 'vitest';
import {
  deveAvisar,
  diasParaVencer,
  formatarData,
  parseDataRegistro,
  prazoValidade,
} from '../src/cron/validadeRegistro';

const base = new Date(2026, 10, 27); // 27/11/2026

describe('diasParaVencer', () => {
  it('conta dias até o vencimento', () => {
    expect(diasParaVencer('2026-12-27', base)).toBe(30);
    expect(diasParaVencer('2026-12-04', base)).toBe(7);
  });

  it('retorna 0 no dia do vencimento e negativo após', () => {
    expect(diasParaVencer('2026-11-27', base)).toBe(0);
    expect(diasParaVencer('2026-11-24', base)).toBe(-3);
  });

  it('cruza virada de ano', () => {
    expect(diasParaVencer('2027-01-10', base)).toBe(44);
  });

  it('retorna null para data inválida', () => {
    expect(diasParaVencer('27/11/2026', base)).toBeNull();
    expect(diasParaVencer('', base)).toBeNull();
    expect(diasParaVencer('abc', base)).toBeNull();
  });
});

describe('deveAvisar', () => {
  it('avisa nos marcos 30, 7, 0 e -3', () => {
    for (const d of [30, 7, 0, -3]) expect(deveAvisar(d)).toBe(true);
  });

  it('não avisa fora dos marcos', () => {
    for (const d of [31, 15, 1, -1, -7]) expect(deveAvisar(d)).toBe(false);
  });
});

describe('prazoValidade', () => {
  it('descreve o prazo corretamente', () => {
    expect(prazoValidade(30)).toBe('vence em 30 dias');
    expect(prazoValidade(1)).toBe('vence em 1 dia');
    expect(prazoValidade(0)).toBe('vence hoje');
    expect(prazoValidade(-1)).toBe('venceu há 1 dia');
    expect(prazoValidade(-3)).toBe('venceu há 3 dias');
  });
});

describe('formatarData', () => {
  it('converte ISO para dd/mm/aaaa', () => {
    expect(formatarData('2027-03-31')).toBe('31/03/2027');
  });
});

describe('parseDataRegistro', () => {
  it('mantém ISO inalterado', () => {
    expect(parseDataRegistro('2027-04-30')).toBe('2027-04-30');
  });

  it('converte dd/mm/aaaa para ISO', () => {
    expect(parseDataRegistro('30/04/2027')).toBe('2027-04-30');
    expect(parseDataRegistro('31-03-2027')).toBe('2027-03-31');
  });

  it('ignora espaços ao redor', () => {
    expect(parseDataRegistro('  30/04/2027 ')).toBe('2027-04-30');
  });

  it('rejeita formatos desconhecidos e datas inexistentes', () => {
    expect(parseDataRegistro('')).toBeNull();
    expect(parseDataRegistro('abc')).toBeNull();
    expect(parseDataRegistro('04/2027')).toBeNull();
    expect(parseDataRegistro('31/02/2027')).toBeNull();
    expect(parseDataRegistro('30/13/2027')).toBeNull();
    expect(parseDataRegistro('2027-13-01')).toBeNull();
  });
});
