import { describe, expect, it } from 'vitest';
import { normalizarTelefone, variantesTelefone } from '../src/firestore';

describe('normalizarTelefone', () => {
  it('mantém número já com DDI 55', () => {
    expect(normalizarTelefone('5511999990000')).toBe('5511999990000');
    expect(normalizarTelefone('+55 11 99999-0000')).toBe('5511999990000');
  });

  it('assume +55 quando vem só DDD+número', () => {
    expect(normalizarTelefone('(11) 99999-0000')).toBe('5511999990000');
    expect(normalizarTelefone('1298765432')).toBe('551298765432');
  });

  it('não inventa DDI para números fora do padrão BR', () => {
    // Local sem DDD (< 10 dígitos): não dá para inferir — usa como está.
    expect(normalizarTelefone('999990000')).toBe('999990000');
    // Internacional com DDI (12+ dígitos que não começam por 55): intacto.
    expect(normalizarTelefone('5491155552671')).toBe('5491155552671');
  });
});

describe('variantesTelefone', () => {
  it('número com DDI também busca a forma sem DDI', () => {
    expect(variantesTelefone('5511999990000')).toEqual(['5511999990000', '11999990000']);
  });

  it('número local também busca a forma com DDI', () => {
    expect(variantesTelefone('(12) 98765-4321')).toEqual(['12987654321', '5512987654321']);
  });

  it('número curto não gera variante', () => {
    expect(variantesTelefone('99990000')).toEqual(['99990000']);
  });
});
