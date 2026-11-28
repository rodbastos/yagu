import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../src/avisos/template';
import { proximoEnvio } from '../src/avisos/agenda';
import { Timestamp } from '../src/firestore';

describe('renderTemplate', () => {
  it('substitui placeholders simples e com dot-path', () => {
    const ctx = { nome: 'Maria', grupo: { nome: 'GE Yagu' } };
    expect(renderTemplate('Olá, {{nome}} do {{grupo.nome}}!', ctx)).toBe('Olá, Maria do GE Yagu!');
  });

  it('tolera espaços dentro das chaves', () => {
    expect(renderTemplate('{{ nome }}', { nome: 'João' })).toBe('João');
  });

  it('renderiza vazio para chave ausente ou null', () => {
    expect(renderTemplate('a{{x}}b {{y.z}}!', { y: {} })).toBe('ab !');
  });

  it('converte números para texto', () => {
    expect(renderTemplate('R$ {{valor}}', { valor: 42 })).toBe('R$ 42');
  });

  it('não toca texto sem placeholder', () => {
    expect(renderTemplate('sem chaves', {})).toBe('sem chaves');
  });

  it('seção {{#campo}} renderiza o conteúdo quando truthy', () => {
    const tpl = 'Linha{{#local}}\nLocal: {{local}}{{/local}}';
    expect(renderTemplate(tpl, { local: 'Sítio' })).toBe('Linha\nLocal: Sítio');
  });

  it('seção {{#campo}} some quando valor ausente/vazio', () => {
    const tpl = 'Linha{{#local}}\nLocal: {{local}}{{/local}}';
    expect(renderTemplate(tpl, {})).toBe('Linha');
    expect(renderTemplate(tpl, { local: '' })).toBe('Linha');
  });

  it('seção com dot-path', () => {
    const tpl = 'A{{#evento.local}}:{{evento.local}}{{/evento.local}}Z';
    expect(renderTemplate(tpl, { evento: { local: 'X' } })).toBe('A:XZ');
    expect(renderTemplate(tpl, { evento: {} })).toBe('AZ');
  });

  it('seções sequenciais', () => {
    const tpl = '{{#a}}A{{/a}}{{#b}}B{{/b}}{{#c}}C{{/c}}';
    expect(renderTemplate(tpl, { a: 1, c: 1 })).toBe('AC');
  });
});

const sex = new Date(2026, 10, 27, 8, 30); // sexta-feira 27/11/2026 08:30

describe('proximoEnvio', () => {
  it('unico: devolve a data se futura, null se passada', () => {
    const futuro = Timestamp.fromDate(new Date(2026, 11, 1, 9, 0));
    const passado = Timestamp.fromDate(new Date(2026, 10, 20, 9, 0));
    expect(proximoEnvio({ tipo: 'unico', em: futuro }, sex)).toEqual(futuro);
    expect(proximoEnvio({ tipo: 'unico', em: passado }, sex)).toBeNull();
  });

  it('diario: hoje se a hora ainda não passou, amanhã caso contrário', () => {
    const p1 = proximoEnvio({ tipo: 'diario', hora: '09:00' }, sex)!.toDate();
    expect(p1.getDate()).toBe(27);
    expect(p1.getHours()).toBe(9);
    const p2 = proximoEnvio({ tipo: 'diario', hora: '08:00' }, sex)!.toDate();
    expect(p2.getDate()).toBe(28);
  });

  it('semanal: próximo dia da semana no horário', () => {
    // sexta → segunda (diaSemana 1) é daqui a 3 dias
    const p = proximoEnvio({ tipo: 'semanal', diaSemana: 1, hora: '08:00' }, sex)!.toDate();
    expect(p.getDay()).toBe(1);
    expect(p.getDate()).toBe(30);
  });

  it('semanal: se hoje é o dia mas já passou a hora, pula 7 dias', () => {
    const p = proximoEnvio({ tipo: 'semanal', diaSemana: 5, hora: '08:00' }, sex)!.toDate();
    expect(p.getDate()).toBe(4); // sexta seguinte (4/12)
  });

  it('semanal: hoje mesmo se a hora ainda não passou', () => {
    const p = proximoEnvio({ tipo: 'semanal', diaSemana: 5, hora: '09:00' }, sex)!.toDate();
    expect(p.getDate()).toBe(27);
  });

  it('mensal: mesmo mês se o dia ainda não passou, mês seguinte caso contrário', () => {
    const p1 = proximoEnvio({ tipo: 'mensal', diaMes: 28, hora: '09:00' }, sex)!.toDate();
    expect([p1.getMonth(), p1.getDate()]).toEqual([10, 28]);
    const p2 = proximoEnvio({ tipo: 'mensal', diaMes: 5, hora: '09:00' }, sex)!.toDate();
    expect([p2.getMonth(), p2.getDate()]).toEqual([11, 5]);
  });

  it('mensal: cruza virada de ano', () => {
    const dez = new Date(2026, 11, 20, 9, 0);
    const p = proximoEnvio({ tipo: 'mensal', diaMes: 5, hora: '09:00' }, dez)!.toDate();
    expect([p.getFullYear(), p.getMonth(), p.getDate()]).toEqual([2027, 0, 5]);
  });

  it('retorna null para hora inválida ou diaMes fora de 1-28', () => {
    expect(proximoEnvio({ tipo: 'diario', hora: '25:00' }, sex)).toBeNull();
    expect(proximoEnvio({ tipo: 'diario', hora: 'abc' }, sex)).toBeNull();
    expect(proximoEnvio({ tipo: 'mensal', diaMes: 31, hora: '09:00' }, sex)).toBeNull();
  });
});
