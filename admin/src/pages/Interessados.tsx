import { useEffect, useState } from 'react';
import { collection, deleteDoc, doc, getDocs, orderBy, query, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { Interessado, StatusInteressado } from '../types';
import { Badge, Btn, PageTitle } from '../components/ui';

type InteressadoDoc = Interessado & { id: string };

const statusList: StatusInteressado[] = ['NOVO', 'CONTATADO', 'CONVERTIDO', 'ARQUIVADO'];

export function Interessados() {
  const [lista, setLista] = useState<InteressadoDoc[]>([]);

  async function carregar() {
    const snap = await getDocs(query(collection(db, 'interessados'), orderBy('criadoEm', 'desc')));
    setLista(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Interessado) })));
  }
  useEffect(() => {
    void carregar();
  }, []);

  async function mudarStatus(i: InteressadoDoc, status: StatusInteressado) {
    await updateDoc(doc(db, 'interessados', i.id), { status });
    await carregar();
  }

  async function apagarInteressado(i: InteressadoDoc) {
    if (!window.confirm(`Apagar definitivamente o registro de ${i.nome ?? i.telefone}?`)) return;
    await deleteDoc(doc(db, 'interessados', i.id));
    await carregar();
  }

  return (
    <div>
      <PageTitle>Interessados</PageTitle>
      <p className="mb-4 text-sm text-slate-500">
        Pessoas que falaram com o bot sem cadastro e demonstraram interesse — retorne o contato.
      </p>
      <table className="w-full rounded-lg bg-white text-sm shadow-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-3">Data</th><th className="p-3">Nome</th><th className="p-3">Telefone</th>
            <th className="p-3">Mensagem</th><th className="p-3">Status</th><th className="p-3" />
          </tr>
        </thead>
        <tbody>
          {lista.map((i) => (
            <tr key={i.id} className="border-b last:border-0">
              <td className="p-3">{i.criadoEm?.toDate().toLocaleDateString('pt-BR')}</td>
              <td className="p-3 font-medium">{i.nome ?? '—'}</td>
              <td className="p-3">{i.telefone}</td>
              <td className="p-3 max-w-xs"><span className="line-clamp-2">{i.mensagem}</span></td>
              <td className="p-3">
                <Badge tone={i.status === 'NOVO' ? 'yellow' : i.status === 'CONVERTIDO' ? 'green' : 'slate'}>
                  {i.status}
                </Badge>
              </td>
              <td className="p-3">
                <div className="flex items-center gap-2">
                  <select className="rounded border border-slate-300 px-2 py-1 text-sm" value={i.status}
                    onChange={(e) => mudarStatus(i, e.target.value as StatusInteressado)}>
                    {statusList.map((s) => <option key={s}>{s}</option>)}
                  </select>
                  <Btn variant="danger" onClick={() => apagarInteressado(i)}>Apagar</Btn>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!lista.length && <p className="mt-3 text-sm text-slate-500">Nenhum interessado ainda.</p>}
    </div>
  );
}
