import { useEffect, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  updateDoc,
  where,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import Papa from 'papaparse';
import { db, functions } from '../firebase';
import { Inscrito, RAMOS, Responsavel } from '../types';
import { Badge, Btn, exportCsv, inputCls, Modal, MultiSelect, PageTitle } from '../components/ui';

type InscritoDoc = Inscrito & { id: string };
type ResponsavelDoc = Responsavel & { id: string };

const NOVO = '__novo__';

const formVazio = {
  nome: '',
  ramo: 'Escoteiro',
  registroUEB: '',
  telefone: '',
  valorMensalidade: '',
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
  const [editandoId, setEditandoId] = useState<string | null>(null);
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
      validadeRegistro: form.validadeRegistro || null,
      responsavelIds: form.responsavelIds,
    };
    if (editandoId && editandoId !== NOVO) {
      await updateDoc(doc(db, 'inscritos', editandoId), dados);
    } else {
      await addDoc(collection(db, 'inscritos'), { ...dados, ativo: true });
    }
    cancelarEdicao();
    await carregar();
  }

  function iniciarEdicao(i: InscritoDoc) {
    setEditandoId(i.id);
    setForm({
      nome: i.nome,
      ramo: i.ramo,
      registroUEB: i.registroUEB ?? '',
      telefone: i.telefone ?? '',
      valorMensalidade: i.valorMensalidade != null ? String(i.valorMensalidade) : '',
      validadeRegistro: i.validadeRegistro ?? '',
      responsavelIds: i.responsavelIds ?? [],
    });
  }

  function iniciarNovo() {
    setEditandoId(NOVO);
    setForm(formVazio);
  }

  function cancelarEdicao() {
    setEditandoId(null);
    setForm(formVazio);
  }

  async function alternarAtivo(i: InscritoDoc) {
    await updateDoc(doc(db, 'inscritos', i.id), { ativo: !i.ativo });
    await carregar();
  }

  async function apagarInscrito(i: InscritoDoc) {
    if (!window.confirm(`Apagar definitivamente o registro de ${i.nome}?`)) return;
    await deleteDoc(doc(db, 'inscritos', i.id));
    const removidos: string[] = [];
    const mantidos: string[] = [];
    for (const respId of i.responsavelIds ?? []) {
      const aindaVinculados = await getDocs(
        query(collection(db, 'inscritos'), where('responsavelIds', 'array-contains', respId), limit(1)),
      );
      if (!aindaVinculados.empty) continue;
      const nome = respPorId.get(respId)?.nome ?? respId;
      const mensalidades = await getDocs(
        query(collection(db, 'mensalidades'), where('responsavelId', '==', respId), limit(1)),
      );
      if (mensalidades.empty) {
        await deleteDoc(doc(db, 'responsaveis', respId));
        removidos.push(nome);
      } else {
        mantidos.push(nome);
      }
    }
    setMsg(
      `${i.nome} apagado.` +
      (removidos.length ? ` Responsáveis sem vínculos apagados: ${removidos.join(', ')}.` : '') +
      (mantidos.length ? ` Mantidos por terem mensalidades no histórico: ${mantidos.join(', ')}.` : ''),
    );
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
  const respOpcoes = responsaveis.map((r) => ({
    value: r.id,
    label: `${r.nome}${r.isento ? ' (isento)' : ''}`,
  }));

  const linhaEdicao = (key: string) => (
    <tr key={key} className="border-b bg-emerald-50/50 last:border-0">
      <td className="p-2">
        <input className={inputCls} placeholder="Nome *" value={form.nome} autoFocus
          onChange={(e) => setForm({ ...form, nome: e.target.value })} />
      </td>
      <td className="p-2">
        <select className={inputCls} value={form.ramo}
          onChange={(e) => setForm({ ...form, ramo: e.target.value })}>
          {RAMOS.map((r) => <option key={r}>{r}</option>)}
        </select>
      </td>
      <td className="p-2">
        <input className={inputCls} placeholder="Registro UEB" value={form.registroUEB}
          onChange={(e) => setForm({ ...form, registroUEB: e.target.value })} />
      </td>
      <td className="p-2">
        <input type="date" className={inputCls} title="Validade do registro" value={form.validadeRegistro}
          onChange={(e) => setForm({ ...form, validadeRegistro: e.target.value })} />
      </td>
      <td className="p-2">
        <input className={inputCls} placeholder="Tel. do jovem" value={form.telefone}
          onChange={(e) => setForm({ ...form, telefone: e.target.value })} />
      </td>
      <td className="p-2">
        <input className={inputCls} placeholder="R$" value={form.valorMensalidade}
          onChange={(e) => setForm({ ...form, valorMensalidade: e.target.value })} />
      </td>
      <td className="p-2">
        <MultiSelect options={respOpcoes} selected={form.responsavelIds} placeholder="Responsáveis"
          onChange={(responsavelIds) => setForm({ ...form, responsavelIds })} />
      </td>
      <td className="p-2" />
      <td className="p-2">
        <div className="flex gap-1">
          <Btn onClick={salvar} disabled={!form.nome.trim()}>Salvar</Btn>
          <Btn variant="ghost" onClick={cancelarEdicao}>Cancelar</Btn>
        </div>
      </td>
    </tr>
  );

  return (
    <div>
      <PageTitle>Inscritos</PageTitle>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select className={inputCls} style={{ width: 180 }} value={filtroRamo} onChange={(e) => setFiltroRamo(e.target.value)}>
          <option value="">Todos os ramos</option>
          {RAMOS.map((r) => <option key={r}>{r}</option>)}
        </select>
        <Btn onClick={iniciarNovo} disabled={editandoId === NOVO}>Novo inscrito</Btn>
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
      </div>
      {msg && <div className="mb-3 rounded bg-emerald-50 p-3 text-sm text-emerald-800">{msg}</div>}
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
            editandoId === i.id ? linhaEdicao(i.id) : (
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
                <td className="p-3">
                  <div className="flex gap-1">
                    <Btn variant="ghost" onClick={() => iniciarEdicao(i)}>Editar</Btn>
                    <Btn variant="ghost" onClick={() => alternarAtivo(i)}>{i.ativo ? 'Desativar' : 'Reativar'}</Btn>
                    {!i.ativo && <Btn variant="danger" onClick={() => apagarInscrito(i)}>Apagar</Btn>}
                  </div>
                </td>
              </tr>
            )
          ))}
        </tbody>
      </table>
      {editandoId === NOVO && (
        <Modal titulo="Novo inscrito" onClose={cancelarEdicao}>
          <div className="grid grid-cols-2 gap-3">
            <label className="col-span-2 block text-xs font-medium text-slate-600">
              Nome *
              <input className={`${inputCls} mt-1`} value={form.nome} autoFocus
                onChange={(e) => setForm({ ...form, nome: e.target.value })} />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Ramo
              <select className={`${inputCls} mt-1`} value={form.ramo}
                onChange={(e) => setForm({ ...form, ramo: e.target.value })}>
                {RAMOS.map((r) => <option key={r}>{r}</option>)}
              </select>
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Registro UEB
              <input className={`${inputCls} mt-1`} value={form.registroUEB}
                onChange={(e) => setForm({ ...form, registroUEB: e.target.value })} />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Telefone do jovem
              <input className={`${inputCls} mt-1`} value={form.telefone}
                onChange={(e) => setForm({ ...form, telefone: e.target.value })} />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Mensalidade (R$)
              <input className={`${inputCls} mt-1`} placeholder="em branco = padrão" value={form.valorMensalidade}
                onChange={(e) => setForm({ ...form, valorMensalidade: e.target.value })} />
            </label>
            <label className="col-span-2 block text-xs font-medium text-slate-600">
              Validade do registro
              <input type="date" className={`${inputCls} mt-1`} value={form.validadeRegistro}
                onChange={(e) => setForm({ ...form, validadeRegistro: e.target.value })} />
            </label>
            <label className="col-span-2 block text-xs font-medium text-slate-600">
              Responsáveis
              <div className="mt-1">
                <MultiSelect options={respOpcoes} selected={form.responsavelIds} placeholder="Selecionar responsáveis…"
                  onChange={(responsavelIds) => setForm({ ...form, responsavelIds })} />
              </div>
            </label>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Responsáveis recebem a cobrança no WhatsApp. Se vazio, o próprio jovem passa a pagar — um responsável é
            criado automaticamente com o telefone dele na próxima cobrança.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Btn variant="ghost" onClick={cancelarEdicao}>Cancelar</Btn>
            <Btn onClick={salvar} disabled={!form.nome.trim()}>Salvar</Btn>
          </div>
        </Modal>
      )}
      <p className="mt-3 text-xs text-slate-500">
        Responsáveis recebem a cobrança no WhatsApp; se vazio, o próprio jovem passa a pagar — um responsável é criado
        automaticamente com o telefone dele na próxima cobrança.<br />
        CSV esperado: <code>nomeInscrito;ramo;registroUEB;validadeRegistro;telefoneResponsavel;nomeResponsavel;telefoneInscrito;valorMensalidade</code> (também aceita vírgula).
        <code>validadeRegistro</code> no formato AAAA-MM-DD ou DD/MM/AAAA — quando o registro vence, o responsável recebe aviso no WhatsApp.
        Inscritos com o mesmo <code>registroUEB</code> (ou nome+ramo) são atualizados, não duplicados.
        Ao menos um telefone é obrigatório; sem <code>telefoneResponsavel</code> o jovem vira seu próprio pagador.
      </p>
    </div>
  );
}
