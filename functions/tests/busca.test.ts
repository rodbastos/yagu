import { describe, expect, it } from 'vitest';
import { nomeMatch, normalizarNome } from '../src/firestore';

describe('normalizarNome', () => {
  it('remove acentos e minúsculas', () => {
    expect(normalizarNome('João Guimarães')).toBe('joao guimaraes');
    expect(normalizarNome('  Éder ')).toBe('eder');
  });
});

describe('nomeMatch', () => {
  it('casa por substring sem acento e sem caixa', () => {
    expect(nomeMatch('João Guimarães', 'guimaraes')).toBe(true);
    expect(nomeMatch('João Guimarães', 'JOÃO')).toBe(true);
    expect(nomeMatch('Ana Beatriz', 'beatriz')).toBe(true);
  });

  it('rejeita quando não há substring', () => {
    expect(nomeMatch('Ana Beatriz', 'carlos')).toBe(false);
  });
});
