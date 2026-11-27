import { describe, expect, it } from 'vitest';
import { matchComprovante } from '../src/payments/receipt';
import { Mensalidade } from '../src/firestore';

function mensalidade(id: string, valor: number, competencia: string): Mensalidade & { id: string } {
  return {
    id,
    responsavelId: 'r1',
    competencia,
    valor,
    status: 'PENDENTE',
    criadoEm: {} as any,
  };
}

const pendentes = [
  mensalidade('r1_2026-10', 85, '2026-10'),
  mensalidade('r1_2026-11', 85, '2026-11'),
  mensalidade('r1_2026-09', 30, '2026-09'),
];

describe('matchComprovante', () => {
  it('retorna null quando não é comprovante', () => {
    expect(matchComprovante({ isComprovante: false }, pendentes)).toBeNull();
  });

  it('retorna null quando valor ausente ou inválido', () => {
    expect(matchComprovante({ isComprovante: true }, pendentes)).toBeNull();
    expect(matchComprovante({ isComprovante: true, valor: 0 }, pendentes)).toBeNull();
  });

  it('casa com a mensalidade de mesmo valor', () => {
    const m = matchComprovante({ isComprovante: true, valor: 30 }, pendentes);
    expect(m?.id).toBe('r1_2026-09');
  });

  it('em empate de valor, prefere a competência mais antiga', () => {
    const m = matchComprovante({ isComprovante: true, valor: 85 }, pendentes);
    expect(m?.id).toBe('r1_2026-10');
  });

  it('retorna null quando nenhuma mensalidade tem o valor', () => {
    expect(matchComprovante({ isComprovante: true, valor: 999 }, pendentes)).toBeNull();
  });
});
