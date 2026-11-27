import { useEffect, useState } from 'react';
import { addDoc, collection, doc, getDocs, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { Responsavel } from '../types';
import { Badge, Btn, inputCls, PageTitle } from '../components/ui';

type ResponsavelDoc = Responsavel & { id: string };

export function Responsaveis() {
  const [lista, setLista] = useState<ResponsavelDoc[]>([]);
  const [form, setForm] = useState({ nome: '', telefone: '', isChefe: false });

  async function carregar() {
    const snap = await getDocs(collection(db, 'responsaveis'));
    setLista(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Responsavel) })).sort((a, b) => a.nome.localeCompare(b.nome)));
  }
  useEffect(() => {
    void carregar();
  }, []);

  async function salvar() {
    if (!form.nome.trim() || !form.telefone.trim()) return;
    await addDoc(collection(db, 'responsaveis'), {
      nome: form.nome.trim(),
      telefone: form.telefone.replace(/\D/g, ''),
      isChefe: form.isChefe,
    });
    setForm({ nome: '', telefone: '', isChefe: false });
    await carregar();
  }

  async function toggleChefe(r: ResponsavelDoc) {
    await updateDoc(doc(db, 'responsaveis', r.id), { isChefe: !r.isChefe });
    await carregar();
  }

  return (
    <div>
      <PageTitle>Responsáveis</PageTitle>
      <div className="mb-4 flex flex-wrap items-end gap-2 rounded-lg bg-white p-4 shadow-sm">
        <input className={inputCls} style={{ width: 240 }} placeholder="Nome *" value={form.nome}
          onChange={(e) => setForm({ ...form, nome: e.target.value })} />
        <input className={inputCls} style={{ width: 180 }} placeholder="Telefone WhatsApp * (5512...)" value={form.telefone}
          onChange={(e) => setForm({ ...form, telefone: e.target.value })} />
        <label className="flex items-center gap-1 text-sm text-slate-600">
          <input type="checkbox" checked={form.isChefe} onChange={(e) => setForm({ ...form, isChefe: e.target.checked })} />
          É chefe
        </label>
        <Btn onClick={salvar}>Adicionar</Btn>
      </div>
      <table className="w-full rounded-lg bg-white text-sm shadow-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-3">Nome</th><th className="p-3">Telefone</th><th className="p-3">Papel</th><th className="p-3" />
          </tr>
        </thead>
        <tbody>
          {lista.map((r) => (
            <tr key={r.id} className="border-b last:border-0">
              <td className="p-3 font-medium">{r.nome}</td>
              <td className="p-3">{r.telefone}</td>
              <td className="p-3">{r.isChefe ? <Badge tone="green">Chefia</Badge> : <Badge tone="slate">Responsável</Badge>}</td>
              <td className="p-3"><Btn variant="ghost" onClick={() => toggleChefe(r)}>{r.isChefe ? 'Remover chefia' : 'Tornar chefe'}</Btn></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-slate-500">
        O telefone é a chave que identifica quem fala com o bot no WhatsApp. <code>isChefe</code> libera comandos administrativos.
      </p>
    </div>
  );
}
