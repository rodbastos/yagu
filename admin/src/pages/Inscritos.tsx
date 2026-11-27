import { useEffect, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  getDocs,
  updateDoc,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import Papa from 'papaparse';
import { db, functions } from '../firebase';
import { Inscrito, RAMOS, Responsavel } from '../types';
import { Badge, Btn, exportCsv, inputCls, PageTitle } from '../components/ui';

type InscritoDoc = Inscrito & { id: string };
type ResponsavelDoc = Responsavel & { id: string };

const formVazio = {
  nome: '',
  ramo: 'Escoteiro',
  registroUEB: '',
  telefone: '',
  valorMensalidade: '',
  dataNascimento: '',
  validadeRegistro: '',
  responsavelIds: [] as string[],
};

function fmtData(iso?: string | null) {
  if (!iso) return '—';
  return iso.split('-').reverse().join('/');
}

function hojeIso() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${String(d.getDate()).padStart(2, '0')}`;
}

export function Inscritos() {
  const [lista, setLista] = useState<InscritoDoc[]>([]);
  const [responsaveis, setResponsaveis] = useState<ResponsavelDoc[]>([]);
  const [filtroRamo, setFiltroRamo] = useState('');
  const [editando, setEditando] = useState<InscritoDoc | null>(null);
  const [form, setForm] = useState(formVazio);
  const [msg, setMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  async function carregar() {
    const [snap, respSnap] = await Promise.all([
      getDocs(collection(db, 'inscritos')),
      getDocs(collection(db, 'responsaveis')),
    ]);
    setLista(
      snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Inscrito) }))
        .sort((a, b) => a.nome.localeCompare(b.nome)),
    );
    setResponsaveis(
      respSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Responsavel) }))
        .sort((a, b) => a.nome.localeCompare(b.nome)),
    );
  }
  useEffect(() => {
    void carregar();
  }, []);

  async function salvar() {
    if (!form.nome.trim()) return;
    const dados = {
      nome: form.nome.trim(),
      ramo: form.ramo,
      registroUEB: form.registroUEB || null,
      telefone: form.telefone.replace(/\D/g, '') || null,
      valorMensalidade: form.valorMensalidade ? Number(form.valorMensalidade) : null,
      dataNascimento: form.dataNascimento || null,
      validadeRegistro: form.validadeRegistro || null,
      responsavelIds: form.responsavelIds,
    };
    if (editando) {
      await updateDoc(doc(db, 'inscritos', editando.id), dados);
    } else {
      await addDoc(collection(db, 'inscritos'), { ...dados, ativo: true });
    }
    cancelarEdicao();
    await carregar();
  }

  function iniciarEdicao(i: InscritoDoc) {
    setEditando(i);
    setForm({
      nome: i.nome,
      ramo: i.ramo,
      registroUEB: i.registroUEB ?? '',
      telefone: i.telefone ?? '',
      valorMensalidade: i.valorMensalidade != null ? String(i.valorMensalidade) : '',
      dataNascimento: i.dataNascimento ?? '',
      validadeRegistro: i.validadeRegistro ?? '',
      responsavelIds: i.responsavelIds ?? [],
    });
  }

  function cancelarEdicao() {
    setEditando(null);
    setForm(formVazio);
  }

  function toggleResponsavel(id: string) {
    setForm((f) => ({
      ...f,
      responsavelIds: f.responsavelIds.includes(id)
        ? f.responsavelIds.filter((r) => r !== id)
        : [...f.responsavelIds, id],
    }));
  }

  async function alternarAtivo(i: InscritoDoc) {
    await updateDoc(doc(db, 'inscritos', i.id), { ativo: !i.ativo });
    await carregar();
  }

  function importarCsv(file: File) {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: async (res) => {
        const linhas = res.data.map((r) => ({
          nomeInscrito: r.nomeInscrito ?? r.nome ?? '',
          ramo: r.ramo ?? '',
          registroUEB: r.registroUEB ?? '',
          validadeRegistro: r.validadeRegistro ?? r.validade ?? '',
          telefoneResponsavel: r.telefoneResponsavel ?? '',
          telefoneInscrito: r.telefoneInscrito ?? r.telefoneJovem ?? r.telefone ?? '',
          nomeResponsavel: r.nomeResponsavel ?? '',
          valorMensalidade: r.valorMensalidade ? Number(String(r.valorMensalidade).replace(',', '.')) : undefined,
        }));
        const fn = httpsCallable<{ linhas: unknown[] }, { criados: number; atualizados: number; erros: string[] }>(
          functions,
          'importInscritos',
        );
        try {
          const r = await fn({ linhas });
          setMsg(`Importados: ${r.data.criados} novos, ${r.data.atualizados} atualizados. ${r.data.erros.join(' ')}`);
        } catch (e) {
          setMsg(`Erro na importação: ${(e as Error).message}`);
        }
        await carregar();
      },
    });
  }

  const filtrados = lista.filter((i) => !filtroRamo || i.ramo === filtroRamo);
  const respPorId = new Map(responsaveis.map((r) => [r.id, r]));

  return (
    <div>
      <PageTitle>Inscritos</PageTitle>
      <div className="mb-4 flex flex-wrap items-end gap-2 rounded-lg bg-white p-4 shadow-sm">
        {editando && (
          <div className="w-full text-sm font-medium text-emerald-800">
            Editando: {editando.nome}
          </div>
        )}
        <input className={inputCls} style={{ width: 220 }} placeholder="Nome *" value={form.nome}
          onChange={(e) => setForm({ ...form, nome: e.target.value })} />
        <select className={inputCls} style={{ width: 140 }} value={form.ramo}
          onChange={(e) => setForm({ ...form, ramo: e.target.value })}>
          {RAMOS.map((r) => <option key={r}>{r}</option>)}
        </select>
        <input className={inputCls} style={{ width: 140 }} placeholder="Registro UEB" value={form.registroUEB}
          onChange={(e) => setForm({ ...form, registroUEB: e.target.value })} />
        <input className={inputCls} style={{ width: 150 }} placeholder="Tel. do jovem" value={form.telefone}
          onChange={(e) => setForm({ ...form, telefone: e.target.value })} />
        <input className={inputCls} style={{ width: 110 }} placeholder="Mensalidade R$" value={form.valorMensalidade}
          onChange={(e) => setForm({ ...form, valorMensalidade: e.target.value })} />
        <label className="text-sm text-slate-600">
          Nascimento
          <input type="date" className={inputCls} style={{ width: 150 }} value={form.dataNascimento}
            onChange={(e) => setForm({ ...form, dataNascimento: e.target.value })} />
        </label>
        <label className="text-sm text-slate-600">
          Validade do registro
          <input type="date" className={inputCls} style={{ width: 150 }} value={form.validadeRegistro}
            onChange={(e) => setForm({ ...form, validadeRegistro: e.target.value })} />
        </label>
        <Btn onClick={salvar}>{editando ? 'Salvar' : 'Adicionar'}</Btn>
        {editando && <Btn variant="ghost" onClick={cancelarEdicao}>Cancelar</Btn>}
        <div className="ml-auto flex gap-2">
          <Btn variant="ghost" onClick={() => fileRef.current?.click()}>Importar CSV</Btn>
          <Btn variant="ghost" onClick={() =>
            exportCsv('inscritos.csv',
              ['nomeInscrito', 'ramo', 'registroUEB', 'validadeRegistro', 'telefoneInscrito', 'telefoneResponsavel', 'valorMensalidade', 'ativo'],
              filtrados.map((i) => [
                i.nome, i.ramo, i.registroUEB, i.validadeRegistro, i.telefone,
                i.responsavelIds?.[0] ? respPorId.get(i.responsavelIds[0])?.telefone : '',
                i.valorMensalidade, i.ativo ? 'sim' : 'não',
              ]))
          }>Exportar CSV</Btn>
          <input ref={fileRef} type="file" accept=".csv" className="hidden"
            onChange={(e) => e.target.files?.[0] && importarCsv(e.target.files[0])} />
        </div>
        <div className="w-full">
          <div className="mb-1 text-xs text-slate-500">
            Responsáveis (recebem a cobrança no WhatsApp). Se vazio, o próprio jovem passa a pagar — um responsável é criado
            automaticamente com o telefone dele na próxima cobrança.
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {responsaveis.map((r) => (
              <label key={r.id} className="flex items-center gap-1 text-sm text-slate-700">
                <input type="checkbox" checked={form.responsavelIds.includes(r.id)}
                  onChange={() => toggleResponsavel(r.id)} />
                {r.nome}{r.isento ? ' (isento)' : ''}
              </label>
            ))}
            {!responsaveis.length && <span className="text-sm text-slate-400">Nenhum responsável cadastrado.</span>}
          </div>
        </div>
      </div>
      {msg && <div className="mb-3 rounded bg-emerald-50 p-3 text-sm text-emerald-800">{msg}</div>}
      <div className="mb-3">
        <select className={inputCls} style={{ width: 180 }} value={filtroRamo} onChange={(e) => setFiltroRamo(e.target.value)}>
          <option value="">Todos os ramos</option>
          {RAMOS.map((r) => <option key={r}>{r}</option>)}
        </select>
      </div>
      <table className="w-full rounded-lg bg-white text-sm shadow-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-3">Nome</th><th className="p-3">Ramo</th><th className="p-3">UEB</th>
            <th className="p-3">Validade</th>
            <th className="p-3">Telefone</th><th className="p-3">Mensalidade</th><th className="p-3">Responsáveis</th>
            <th className="p-3">Status</th><th className="p-3" />
          </tr>
        </thead>
        <tbody>
          {filtrados.map((i) => (
            <tr key={i.id} className="border-b last:border-0">
              <td className="p-3 font-medium">{i.nome}</td>
              <td className="p-3">{i.ramo}</td>
              <td className="p-3">{i.registroUEB ?? '—'}</td>
              <td className="p-3">
                {i.validadeRegistro ? (
                  <Badge tone={i.validadeRegistro < hojeIso() ? 'red' : 'slate'}>{fmtData(i.validadeRegistro)}</Badge>
                ) : '—'}
              </td>
              <td className="p-3">{i.telefone ?? '—'}</td>
              <td className="p-3">{i.valorMensalidade != null ? `R$ ${Number(i.valorMensalidade).toFixed(2)}` : 'padrão'}</td>
              <td className="p-3">
                {(i.responsavelIds ?? [])
                  .map((id) => {
                    const r = respPorId.get(id);
                    return r ? `${r.nome}${r.isento ? ' (isento)' : ''}` : id;
                  })
                  .join(', ') || '—'}
              </td>
              <td className="p-3"><Badge tone={i.ativo ? 'green' : 'slate'}>{i.ativo ? 'Ativo' : 'Inativo'}</Badge></td>
              <td className="flex gap-1 p-3">
                <Btn variant="ghost" onClick={() => iniciarEdicao(i)}>Editar</Btn>
                <Btn variant="ghost" onClick={() => alternarAtivo(i)}>{i.ativo ? 'Desativar' : 'Reativar'}</Btn>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-slate-500">
        CSV esperado: <code>nomeInscrito;ramo;registroUEB;validadeRegistro;telefoneResponsavel;nomeResponsavel;telefoneInscrito;valorMensalidade</code> (também aceita vírgula).
        <code>validadeRegistro</code> no formato AAAA-MM-DD — quando o registro vence, o responsável recebe aviso no WhatsApp.
        Ao menos um telefone é obrigatório; sem <code>telefoneResponsavel</code> o jovem vira seu próprio pagador.
      </p>
    </div>
  );
}
