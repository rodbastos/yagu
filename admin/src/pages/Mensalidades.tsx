import { useEffect, useState } from 'react';
import { collection, doc, getDocs, query, updateDoc, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../firebase';
import { Mensalidade, Responsavel, StatusMensalidade } from '../types';
import { Badge, Btn, exportCsv, inputCls, PageTitle } from '../components/ui';

type MensalidadeDoc = Mensalidade & { id: string; responsavelNome?: string; responsavelTel?: string };

const tonePorStatus: Record<StatusMensalidade, 'green' | 'yellow' | 'red'> = {
  PAGO: 'green',
  PENDENTE: 'yellow',
  ATRASADO: 'red',
};

export function Mensalidades() {
  const [lista, setLista] = useState<MensalidadeDoc[]>([]);
  const [competencia, setCompetencia] = useState(new Date().toISOString().slice(0, 7));
  const [msg, setMsg] = useState('');

  async function carregar() {
    const mensQuery = competencia
      ? query(collection(db, 'mensalidades'), where('competencia', '==', competencia))
      : collection(db, 'mensalidades');
    const [mens, resps] = await Promise.all([getDocs(mensQuery), getDocs(collection(db, 'responsaveis'))]);
    const respMap = new Map(resps.docs.map((d) => [d.id, d.data() as Responsavel]));
    setLista(
      mens.docs
        .map((d) => {
          const m = d.data() as Mensalidade;
          const r = respMap.get(m.responsavelId);
          return { id: d.id, ...m, responsavelNome: r?.nome, responsavelTel: r?.telefone };
        })
        .sort((a, b) => a.competencia.localeCompare(b.competencia) || (a.responsavelNome ?? '').localeCompare(b.responsavelNome ?? '')),
    );
  }
  useEffect(() => {
    void carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [competencia]);

  async function baixar(m: MensalidadeDoc) {
    await httpsCallable(functions, 'baixarMensalidade')({ mensalidadeId: m.id });
    await carregar();
  }

  async function reenviar(m: MensalidadeDoc) {
    setMsg('Reenviando Pix…');
    await httpsCallable(functions, 'reenviarPix')({ mensalidadeId: m.id });
    setMsg(`Pix reenviado para ${m.responsavelNome ?? m.responsavelTel}.`);
  }

  async function estornar(m: MensalidadeDoc) {
    await updateDoc(doc(db, 'mensalidades', m.id), { status: 'PENDENTE', pagoEm: null });
    await carregar();
  }

  return (
    <div>
      <PageTitle>Mensalidades</PageTitle>
      <div className="mb-4 flex items-end gap-2">
        <label className="text-sm text-slate-600">
          Competência
          <input type="month" className={inputCls} style={{ width: 160 }} value={competencia}
            onChange={(e) => setCompetencia(e.target.value)} />
        </label>
        <Btn variant="ghost" onClick={() => setCompetencia('')}>Todas</Btn>
        <div className="ml-auto">
          <Btn variant="ghost" onClick={() =>
            exportCsv(`mensalidades${competencia ? `-${competencia}` : ''}.csv`,
              ['responsavel', 'telefone', 'competencia', 'valor', 'status'],
              lista.map((m) => [m.responsavelNome, m.responsavelTel, m.competencia, m.valor, m.status]))
          }>Exportar CSV</Btn>
        </div>
      </div>
      {msg && <div className="mb-3 rounded bg-emerald-50 p-3 text-sm text-emerald-800">{msg}</div>}
      <table className="w-full rounded-lg bg-white text-sm shadow-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-3">Responsável</th><th className="p-3">Competência</th>
            <th className="p-3">Valor</th><th className="p-3">Status</th><th className="p-3">Vencimento</th><th className="p-3" />
          </tr>
        </thead>
        <tbody>
          {lista.map((m) => (
            <tr key={m.id} className="border-b last:border-0">
              <td className="p-3 font-medium">{m.responsavelNome ?? m.responsavelId}</td>
              <td className="p-3">{m.competencia}</td>
              <td className="p-3">R$ {m.valor.toFixed(2)}</td>
              <td className="p-3"><Badge tone={tonePorStatus[m.status]}>{m.status}</Badge></td>
              <td className="p-3">{m.vencimento?.toDate().toLocaleDateString('pt-BR') ?? '—'}</td>
              <td className="flex gap-1 p-3">
                {m.status !== 'PAGO' ? (
                  <>
                    <Btn onClick={() => baixar(m)}>Baixa</Btn>
                    <Btn variant="ghost" onClick={() => reenviar(m)}>Reenviar Pix</Btn>
                  </>
                ) : (
                  <Btn variant="ghost" onClick={() => estornar(m)}>Estornar</Btn>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!lista.length && <p className="mt-3 text-sm text-slate-500">Nenhuma mensalidade nesta competência.</p>}
    </div>
  );
}
