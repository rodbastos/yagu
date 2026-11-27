import { describe, expect, it } from 'vitest';
import { escolherPagador, matchConviteComprovante } from '../src/payments/convites';
import { ConviteEvento } from '../src/firestore';
import { buildTxidEvento } from '../src/payments/pix';

function convite(id: string, valor: number | undefined, criadoMs: number, pagamento: ConviteEvento['pagamento'] = 'PENDENTE'): ConviteEvento & { id: string } {
  return {
    id,
    eventoId: 'ev1',
    inscritoId: 'i1',
    nomeConvidado: 'João',
    responsavelId: 'r1',
    telefone: '5511999999999',
    rsvp: 'PENDENTE',
    pagamento,
    valor,
    criadoEm: { toMillis: () => criadoMs } as any,
  };
}

describe('escolherPagador', () => {
  it('usa o primeiro responsável não-isento', () => {
    const p = escolherPagador(
      { responsavelIds: ['r1', 'r2'], telefone: undefined },
      new Set(['r1']),
    );
    expect(p).toEqual({ tipo: 'responsavel', responsavelId: 'r2' });
  });

  it('usa o primeiro responsável mesmo quando todos são isentos', () => {
    const p = escolherPagador({ responsavelIds: ['r1', 'r2'], telefone: '5511999' }, new Set(['r1', 'r2']));
    expect(p).toEqual({ tipo: 'responsavel', responsavelId: 'r1' });
  });

  it('cai no autopagamento quando não há responsáveis e o jovem tem telefone', () => {
    const p = escolherPagador({ responsavelIds: [], telefone: '(11) 99999-0000' }, new Set());
    expect(p).toEqual({ tipo: 'autopagamento', telefone: '5511999990000' });
  });

  it('retorna sem-pagador quando não há responsáveis nem telefone', () => {
    const p = escolherPagador({ responsavelIds: [], telefone: undefined }, new Set());
    expect(p).toEqual({ tipo: 'sem-pagador' });
  });
});

describe('matchConviteComprovante', () => {
  const pendentes = [
    convite('ev1_i1', 50, 200),
    convite('ev2_i1', 50, 100),
    convite('ev3_i1', 80, 300),
  ];

  it('retorna null quando não é comprovante ou valor inválido', () => {
    expect(matchConviteComprovante({ isComprovante: false }, pendentes)).toBeNull();
    expect(matchConviteComprovante({ isComprovante: true, valor: 0 }, pendentes)).toBeNull();
  });

  it('casa com o convite de mesmo valor; em empate, o mais antigo', () => {
    expect(matchConviteComprovante({ isComprovante: true, valor: 80 }, pendentes)?.id).toBe('ev3_i1');
    expect(matchConviteComprovante({ isComprovante: true, valor: 50 }, pendentes)?.id).toBe('ev2_i1');
  });

  it('ignora convites já pagos, sem cobrança ou dispensados', () => {
    const lista = [
      convite('pago', 50, 100, 'PAGO'),
      convite('gratis', 50, 50, 'NAO_EXIGIDO'),
      convite('dispensado', 50, 60, 'ISENTO'),
    ];
    expect(matchConviteComprovante({ isComprovante: true, valor: 50 }, lista)).toBeNull();
  });
});

describe('buildTxidEvento', () => {
  it('gera txid alfanumérico dentro do limite de 25 chars do Pix', () => {
    const txid = buildTxidEvento('eventoA_inscritoB');
    expect(txid).toMatch(/^YAGUEVT[A-Z0-9]{10}$/);
    expect(txid.length).toBeLessThanOrEqual(25);
  });

  it('é determinístico e distinto por convite', () => {
    expect(buildTxidEvento('a_b')).toBe(buildTxidEvento('a_b'));
    expect(buildTxidEvento('a_b')).not.toBe(buildTxidEvento('a_c'));
  });
});
