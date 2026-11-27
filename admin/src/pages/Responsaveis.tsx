import { useEffect, useState } from 'react';
import { addDoc, collection, doc, getDocs, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { Inscrito, Responsavel } from '../types';
import { Badge, Btn, inputCls, PageTitle } from '../components/ui';

type ResponsavelDoc = Responsavel & { id: string };
type InscritoDoc = Inscrito & { id: string };

const formVazio = { nome: '', telefone: '', isChefe: false, isento: false, validadeRegistro: '' };

function fmtData(iso?: string | null) {
  if (!iso) return '—';
  return iso.split('-').reverse().join('/');
}

function hojeIso() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${String(d.getDate()).padStart(2, '0')}`;
}

export function Responsaveis() {
  const [lista, setLista] = useState<ResponsavelDoc[]>([]);
  const [inscritos, setInscritos] = useState<InscritoDoc[]>([]);
  const [editando, setEditando] = useState<ResponsavelDoc | null>(null);
  const [form, setForm] = useState(formVazio);

  async function carregar() {
    const [snap, inscSnap] = await Promise.all([
      getDocs(collection(db, 'responsaveis')),
      getDocs(collection(db, 'inscritos')),
    ]);
    setLista(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Responsavel) })).sort((a, b) => a.nome.localeCompare(b.nome)));
    setInscritos(inscSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Inscrito) })));
  }
  useEffect(() => {
    void carregar();
  }, []);

  async function salvar() {
    if (!form.nome.trim() || !form.telefone.trim()) return;
    const dados = {
      nome: form.nome.trim(),
      telefone: form.telefone.replace(/\D/g, ''),
      isChefe: form.isChefe,
      isento: form.isento,
      validadeRegistro: form.validadeRegistro || null,
    };
    if (editando) {
      await updateDoc(doc(db, 'responsaveis', editando.id), dados);
    } else {
      await addDoc(collection(db, 'responsaveis'), dados);
    }
    cancelarEdicao();
    await carregar();
  }

  function iniciarEdicao(r: ResponsavelDoc) {
    setEditando(r);
    setForm({ nome: r.nome, telefone: r.telefone, isChefe: r.isChefe, isento: r.isento ?? false, validadeRegistro: r.validadeRegistro ?? '' });
  }

  function cancelarEdicao() {
    setEditando(null);
    setForm(formVazio);
  }

  async function toggleChefe(r: ResponsavelDoc) {
    await updateDoc(doc(db, 'responsaveis', r.id), { isChefe: !r.isChefe });
    await carregar();
  }

  return (
    <div>
      <PageTitle>Responsáveis</PageTitle>
      <div className="mb-4 flex flex-wrap items-end gap-2 rounded-lg bg-white p-4 shadow-sm">
        {editando && (
          <div className="w-full text-sm font-medium text-emerald-800">
            Editando: {editando.nome}
          </div>
        )}
        <input className={inputCls} style={{ width: 240 }} placeholder="Nome *" value={form.nome}
          onChange={(e) => setForm({ ...form, nome: e.target.value })} />
        <input className={inputCls} style={{ width: 180 }} placeholder="Telefone WhatsApp * (5512...)" value={form.telefone}
          onChange={(e) => setForm({ ...form, telefone: e.target.value })} />
        <label className="flex items-center gap-1 text-sm text-slate-600">
          <input type="checkbox" checked={form.isChefe} onChange={(e) => setForm({ ...form, isChefe: e.target.checked })} />
          É chefe
        </label>
        <label className="flex items-center gap-1 text-sm text-slate-600">
          <input type="checkbox" checked={form.isento} onChange={(e) => setForm({ ...form, isento: e.target.checked })} />
          Isento/bolsista
        </label>
        <label className="text-sm text-slate-600">
          Validade do registro (chefia)
          <input type="date" className={inputCls} style={{ width: 150 }} value={form.validadeRegistro}
            onChange={(e) => setForm({ ...form, validadeRegistro: e.target.value })} />
        </label>
        <Btn onClick={salvar}>{editando ? 'Salvar' : 'Adicionar'}</Btn>
        {editando && <Btn variant="ghost" onClick={cancelarEdicao}>Cancelar</Btn>}
      </div>
      <table className="w-full rounded-lg bg-white text-sm shadow-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-3">Nome</th><th className="p-3">Telefone</th><th className="p-3">Papel</th>
            <th className="p-3">Validade registro</th><th className="p-3">Inscritos</th><th className="p-3" />
          </tr>
        </thead>
        <tbody>
          {lista.map((r) => (
            <tr key={r.id} className="border-b last:border-0">
              <td className="p-3 font-medium">{r.nome}</td>
              <td className="p-3">{r.telefone}</td>
              <td className="p-3">
                <div className="flex gap-1">
                  {r.isChefe ? <Badge tone="green">Chefia</Badge> : <Badge tone="slate">Responsável</Badge>}
                  {r.isento && <Badge tone="yellow">Isento</Badge>}
                </div>
              </td>
              <td className="p-3">
                {r.validadeRegistro ? (
                  <Badge tone={r.validadeRegistro < hojeIso() ? 'red' : 'slate'}>{fmtData(r.validadeRegistro)}</Badge>
                ) : '—'}
              </td>
              <td className="p-3">
                {inscritos.filter((i) => (i.responsavelIds ?? []).includes(r.id)).map((i) => i.nome).join(', ') || '—'}
              </td>
              <td className="flex gap-1 p-3">
                <Btn variant="ghost" onClick={() => iniciarEdicao(r)}>Editar</Btn>
                <Btn variant="ghost" onClick={() => toggleChefe(r)}>{r.isChefe ? 'Remover chefia' : 'Tornar chefe'}</Btn>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-slate-500">
        O telefone é a chave que identifica quem fala com o bot no WhatsApp. <code>isChefe</code> libera comandos administrativos.
        <code>Isento/bolsista</code> não recebe cobranças de mensalidade — se todos os responsáveis de um inscrito forem isentos, nenhuma mensalidade é gerada.
        <code>Validade do registro</code> é a data de expiração do registro UEB do chefe — quando vence, ele recebe aviso no WhatsApp.
      </p>
    </div>
  );
}
