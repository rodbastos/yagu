import { useEffect, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  orderBy,
  query,
  Timestamp,
} from 'firebase/firestore';
import { db } from '../firebase';
import { Evento, RAMOS } from '../types';
import { Btn, inputCls, PageTitle } from '../components/ui';

type EventoDoc = Evento & { id: string };

export function Eventos() {
  const [lista, setLista] = useState<EventoDoc[]>([]);
  const [form, setForm] = useState({ titulo: '', data: '', dataFim: '', local: '', descricao: '', todosRamos: true, ramos: [] as string[] });

  async function carregar() {
    const snap = await getDocs(query(collection(db, 'eventos'), orderBy('dataInicio', 'asc')));
    setLista(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Evento) })));
  }
  useEffect(() => {
    void carregar();
  }, []);

  async function salvar() {
    if (!form.titulo.trim() || !form.data) return;
    await addDoc(collection(db, 'eventos'), {
      titulo: form.titulo.trim(),
      dataInicio: Timestamp.fromDate(new Date(`${form.data}T12:00:00`)),
      dataFim: form.dataFim ? Timestamp.fromDate(new Date(`${form.dataFim}T12:00:00`)) : null,
      ramos: form.todosRamos ? ['Todos'] : form.ramos,
      local: form.local || null,
      descricao: form.descricao || null,
    });
    setForm({ titulo: '', data: '', dataFim: '', local: '', descricao: '', todosRamos: true, ramos: [] });
    await carregar();
  }

  async function remover(id: string) {
    if (confirm('Remover este evento?')) {
      await deleteDoc(doc(db, 'eventos', id));
      await carregar();
    }
  }

  function toggleRamo(r: string) {
    setForm((f) => ({
      ...f,
      ramos: f.ramos.includes(r) ? f.ramos.filter((x) => x !== r) : [...f.ramos, r],
    }));
  }

  return (
    <div>
      <PageTitle>Eventos</PageTitle>
      <div className="mb-4 rounded-lg bg-white p-4 shadow-sm space-y-2">
        <div className="flex flex-wrap gap-2">
          <input className={inputCls} style={{ width: 260 }} placeholder="Título *" value={form.titulo}
            onChange={(e) => setForm({ ...form, titulo: e.target.value })} />
          <input type="date" className={inputCls} style={{ width: 150 }} value={form.data}
            onChange={(e) => setForm({ ...form, data: e.target.value })} />
          <input type="date" className={inputCls} style={{ width: 150 }} value={form.dataFim}
            onChange={(e) => setForm({ ...form, dataFim: e.target.value })} />
          <input className={inputCls} style={{ width: 200 }} placeholder="Local" value={form.local}
            onChange={(e) => setForm({ ...form, local: e.target.value })} />
        </div>
        <input className={inputCls} placeholder="Descrição / o que levar" value={form.descricao}
          onChange={(e) => setForm({ ...form, descricao: e.target.value })} />
        <div className="flex items-center gap-3 text-sm">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={form.todosRamos} onChange={(e) => setForm({ ...form, todosRamos: e.target.checked })} />
            Todos os ramos
          </label>
          {!form.todosRamos && RAMOS.map((r) => (
            <label key={r} className="flex items-center gap-1">
              <input type="checkbox" checked={form.ramos.includes(r)} onChange={() => toggleRamo(r)} />
              {r}
            </label>
          ))}
          <Btn onClick={salvar}>Cadastrar evento</Btn>
        </div>
      </div>
      <table className="w-full rounded-lg bg-white text-sm shadow-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-3">Data</th><th className="p-3">Evento</th><th className="p-3">Local</th>
            <th className="p-3">Ramos</th><th className="p-3" />
          </tr>
        </thead>
        <tbody>
          {lista.map((e) => (
            <tr key={e.id} className="border-b last:border-0">
              <td className="p-3">{e.dataInicio.toDate().toLocaleDateString('pt-BR')}</td>
              <td className="p-3 font-medium">{e.titulo}<div className="text-xs text-slate-500">{e.descricao}</div></td>
              <td className="p-3">{e.local ?? '—'}</td>
              <td className="p-3">{e.ramos.join(', ')}</td>
              <td className="p-3"><Btn variant="danger" onClick={() => remover(e.id)}>Remover</Btn></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
