import { useEffect, useState } from 'react';
import { addDoc, collection, deleteDoc, doc, getDocs, limit, query, updateDoc, where } from 'firebase/firestore';
import { db } from '../firebase';
import { Inscrito, Responsavel } from '../types';
import { Badge, Btn, inputCls, Modal, PageTitle } from '../components/ui';

type ResponsavelDoc = Responsavel & { id: string };
type InscritoDoc = Inscrito & { id: string };

const NOVO = '__novo__';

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
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const [form, setForm] = useState(formVazio);
  const [msg, setMsg] = useState('');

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
    if (editandoId && editandoId !== NOVO) {
      await updateDoc(doc(db, 'responsaveis', editandoId), dados);
    } else {
      await addDoc(collection(db, 'responsaveis'), dados);
    }
    cancelarEdicao();
    await carregar();
  }

  function iniciarEdicao(r: ResponsavelDoc) {
    setEditandoId(r.id);
    setForm({ nome: r.nome, telefone: r.telefone, isChefe: r.isChefe, isento: r.isento ?? false, validadeRegistro: r.validadeRegistro ?? '' });
  }

  function iniciarNovo() {
    setEditandoId(NOVO);
    setForm(formVazio);
  }

  function cancelarEdicao() {
    setEditandoId(null);
    setForm(formVazio);
  }

  async function toggleChefe(r: ResponsavelDoc) {
    await updateDoc(doc(db, 'responsaveis', r.id), { isChefe: !r.isChefe });
    await carregar();
  }

  async function apagarResponsavel(r: ResponsavelDoc) {
    const vinculados = inscritos.filter((i) => (i.responsavelIds ?? []).includes(r.id));
    if (vinculados.length) {
      setMsg(`${r.nome} ainda é responsável por ${vinculados.map((i) => i.nome).join(', ')} — remova o vínculo nos inscritos antes de apagar.`);
      return;
    }
    const mensalidades = await getDocs(
      query(collection(db, 'mensalidades'), where('responsavelId', '==', r.id), limit(1)),
    );
    if (!mensalidades.empty) {
      setMsg(`${r.nome} tem mensalidades no histórico de cobranças — mantenha o cadastro para não perder o histórico.`);
      return;
    }
    if (!window.confirm(`Apagar definitivamente ${r.nome}?`)) return;
    await deleteDoc(doc(db, 'responsaveis', r.id));
    setMsg('');
    await carregar();
  }

  return (
    <div>
      <PageTitle>Responsáveis</PageTitle>
      <div className="mb-3">
        <Btn onClick={iniciarNovo} disabled={editandoId === NOVO}>Novo responsável</Btn>
      </div>
      {msg && <div className="mb-3 rounded bg-amber-50 p-3 text-sm text-amber-800">{msg}</div>}
      <table className="w-full rounded-lg bg-white text-sm shadow-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-3">Nome</th><th className="p-3">Telefone</th><th className="p-3">Papel</th>
            <th className="p-3">Validade registro</th><th className="p-3">Inscritos</th><th className="p-3" />
          </tr>
        </thead>
        <tbody>
          {lista.map((r) => (
            editandoId === r.id ? (
              <tr key={r.id} className="border-b bg-emerald-50/50 last:border-0">
                <td className="p-2">
                  <input className={inputCls} placeholder="Nome *" value={form.nome} autoFocus
                    onChange={(e) => setForm({ ...form, nome: e.target.value })} />
                </td>
                <td className="p-2">
                  <input className={inputCls} placeholder="5512..." value={form.telefone}
                    onChange={(e) => setForm({ ...form, telefone: e.target.value })} />
                </td>
                <td className="p-2">
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1 text-sm text-slate-600">
                      <input type="checkbox" checked={form.isChefe}
                        onChange={(e) => setForm({ ...form, isChefe: e.target.checked })} />
                      Chefia
                    </label>
                    <label className="flex items-center gap-1 text-sm text-slate-600">
                      <input type="checkbox" checked={form.isento}
                        onChange={(e) => setForm({ ...form, isento: e.target.checked })} />
                      Isento
                    </label>
                  </div>
                </td>
                <td className="p-2">
                  <input type="date" className={inputCls} title="Validade do registro UEB (chefia)"
                    value={form.validadeRegistro}
                    onChange={(e) => setForm({ ...form, validadeRegistro: e.target.value })} />
                </td>
                <td className="p-2" />
                <td className="p-2">
                  <div className="flex gap-1">
                    <Btn onClick={salvar} disabled={!form.nome.trim() || !form.telefone.trim()}>Salvar</Btn>
                    <Btn variant="ghost" onClick={cancelarEdicao}>Cancelar</Btn>
                  </div>
                </td>
              </tr>
            ) : (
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
                <td className="p-3">
                  <div className="flex gap-1">
                    <Btn variant="ghost" onClick={() => iniciarEdicao(r)}>Editar</Btn>
                    <Btn variant="ghost" onClick={() => toggleChefe(r)}>{r.isChefe ? 'Remover chefia' : 'Tornar chefe'}</Btn>
                    <Btn variant="danger" onClick={() => apagarResponsavel(r)}>Apagar</Btn>
                  </div>
                </td>
              </tr>
            )
          ))}
        </tbody>
      </table>
      {editandoId === NOVO && (
        <Modal titulo="Novo responsável" onClose={cancelarEdicao}>
          <div className="grid grid-cols-2 gap-3">
            <label className="col-span-2 block text-xs font-medium text-slate-600">
              Nome *
              <input className={`${inputCls} mt-1`} value={form.nome} autoFocus
                onChange={(e) => setForm({ ...form, nome: e.target.value })} />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Telefone WhatsApp *
              <input className={`${inputCls} mt-1`} placeholder="5512..." value={form.telefone}
                onChange={(e) => setForm({ ...form, telefone: e.target.value })} />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Validade do registro (chefia)
              <input type="date" className={`${inputCls} mt-1`} value={form.validadeRegistro}
                onChange={(e) => setForm({ ...form, validadeRegistro: e.target.value })} />
            </label>
            <label className="col-span-2 flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={form.isChefe}
                onChange={(e) => setForm({ ...form, isChefe: e.target.checked })} />
              É chefe (libera comandos administrativos no bot)
            </label>
            <label className="col-span-2 flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={form.isento}
                onChange={(e) => setForm({ ...form, isento: e.target.checked })} />
              Isento/bolsista (não recebe cobranças de mensalidade)
            </label>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Btn variant="ghost" onClick={cancelarEdicao}>Cancelar</Btn>
            <Btn onClick={salvar} disabled={!form.nome.trim() || !form.telefone.trim()}>Salvar</Btn>
          </div>
        </Modal>
      )}
      <p className="mt-3 text-xs text-slate-500">
        O telefone é a chave que identifica quem fala com o bot no WhatsApp. <code>isChefe</code> libera comandos administrativos.
        <code>Isento/bolsista</code> não recebe cobranças de mensalidade — se todos os responsáveis de um inscrito forem isentos, nenhuma mensalidade é gerada.
        <code>Validade do registro</code> é a data de expiração do registro UEB do chefe — quando vence, ele recebe aviso no WhatsApp.
      </p>
    </div>
  );
}
