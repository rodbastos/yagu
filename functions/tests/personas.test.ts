import { describe, expect, it } from 'vitest';
import { choosePersona } from '../src/agent/personas';
import { Inscrito, Responsavel } from '../src/firestore';

const chefe: Responsavel & { id: string } = {
  id: 'r1',
  nome: 'Chefe Ana',
  telefone: '5512111111111',
  isChefe: true,
};

const pai: Responsavel & { id: string } = {
  id: 'r2',
  nome: 'Carlos',
  telefone: '5512222222222',
  isChefe: false,
};

const jovem: Inscrito & { id: string } = {
  id: 'i1',
  nome: 'Pedro',
  ramo: 'Escoteiro',
  ativo: true,
  telefone: '5512333333333',
  responsavelIds: ['r2'],
};

describe('choosePersona', () => {
  it('chefe (isChefe) resolve para chefia', () => {
    expect(choosePersona({ responsavel: chefe, inscrito: null, atenderJovens: true })).toBe('chefia');
  });

  it('responsável comum resolve para responsavel', () => {
    expect(choosePersona({ responsavel: pai, inscrito: null, atenderJovens: true })).toBe('responsavel');
  });

  it('inscrito com telefone próprio resolve para jovem', () => {
    expect(choosePersona({ responsavel: null, inscrito: jovem, atenderJovens: true })).toBe('jovem');
  });

  it('inscrito vira curioso quando atenderJovens=false', () => {
    expect(choosePersona({ responsavel: null, inscrito: jovem, atenderJovens: false })).toBe('curioso');
  });

  it('desconhecido resolve para curioso', () => {
    expect(choosePersona({ responsavel: null, inscrito: null, atenderJovens: true })).toBe('curioso');
  });

  it('chefia tem precedência sobre jovem', () => {
    expect(choosePersona({ responsavel: chefe, inscrito: jovem, atenderJovens: true })).toBe('chefia');
  });
});
