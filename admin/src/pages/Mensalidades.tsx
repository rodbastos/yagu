import { useEffect, useState } from 'react';
import { collection, doc, getDocs, query, updateDoc, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../firebase';
import { Mensalidade, Responsavel, StatusMensalidade } from '../types';
import { Badge, Btn, exportCsv, inputCls, PageTitle } from '../components/ui';

type MensalidadeDoc = Mensalidade & { id: string; responsavelNome?: string; responsavelTel?: string };
type ResponsavelDoc = Responsavel & { id: string };

const tonePorStatus: Record<StatusMensalidade, 'green' | 'yellow' | 'red'> = {
  PAGO: 'green',
  PENDENTE: 'yellow',
  ATRASADO: 'red',
};

const formVazio = () => ({
  responsavelId: '',
  competencia: new Date().toISOString().slice(0, 7),
  valor: '',
  vencimento: '',
  descricao: '',
  enviarAgora: false,
});

export function Mensalidades() {
  const [lista, setLista] = useState<MensalidadeDoc[]>([]);
  const [resps, setResps] = useState<ResponsavelDoc[]>([]);
  const [competencia, setCompetencia] = useState(new Date().toISOString().slice(0, 7));
  const [msg, setMsg] = useState('');
  const [erro, setErro] = useState('');
  const [mostrarForm, setMostrarForm] = useState(false);
  const [novo, setNovo] = useState(formVazio());

  async function carregar() {
    const mensQuery = competencia
      ? query(collection(db, 'mensalidades'), where('competencia', '==', competencia))
      : collection(db, 'mensalidades');
    const [mens, respsSnap] = await Promise.all([getDocs(mensQuery), getDocs(collection(db, 'responsaveis'))]);
    const respMap = new Map(respsSnap.docs.map((d) => [d.id, d.data() as Responsavel]));
    setResps(respsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Responsavel) })));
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

  async function criar() {
    setMsg('');
    setErro('');
    try {
      const r = await httpsCallable(functions, 'criarMensalidade')({
        responsavelId: novo.responsavelId,
        competencia: novo.competencia,
        valor: Number(novo.valor),
        vencimento: novo.vencimento || undefined,
        descricao: novo.descricao || undefined,
        enviarAgora: novo.enviarAgora,
      });
      const { pixEnviado } = r.data as { pixEnviado?: boolean };
      setMsg(pixEnviado ? 'Cobrança criada e Pix enviado.' : 'Cobrança criada.');
      setNovo(formVazio());
      setMostrarForm(false);
      await carregar();
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao criar cobrança.');
    }
  }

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

  async function excluir(m: MensalidadeDoc) {
    if (!window.confirm(`Excluir a mensalidade ${m.competencia} de ${m.responsavelNome ?? m.responsavelId}?`)) return;
    setErro('');
    try {
      await httpsCallable(functions, 'excluirMensalidade')({ mensalidadeId: m.id });
      await carregar();
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao excluir mensalidade.');
    }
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
        <Btn onClick={() => setMostrarForm((v) => !v)}>Nova cobrança</Btn>
        <div className="ml-auto">
          <Btn variant="ghost" onClick={() =>
            exportCsv(`mensalidades${competencia ? `-${competencia}` : ''}.csv`,
              ['responsavel', 'telefone', 'competencia', 'valor', 'status'],
              lista.map((m) => [m.responsavelNome, m.responsavelTel, m.competencia, m.valor, m.status]))
          }>Exportar CSV</Btn>
        </div>
      </div>
      {mostrarForm && (
        <div className="mb-4 rounded-lg bg-white p-4 shadow-sm">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-sm text-slate-600">
              Responsável
              <select className={inputCls} value={novo.responsavelId}
                onChange={(e) => setNovo({ ...novo, responsavelId: e.target.value })}>
                <option value="">Selecione…</option>
                {resps.map((r) => (
                  <option key={r.id} value={r.id}>{r.nome} — {r.telefone}</option>
                ))}
              </select>
            </label>
            <label className="text-sm text-slate-600">
              Competência
              <input type="month" className={inputCls} value={novo.competencia}
                onChange={(e) => setNovo({ ...novo, competencia: e.target.value })} />
            </label>
            <label className="text-sm text-slate-600">
              Valor (R$)
              <input type="number" min="0" step="0.01" className={inputCls} value={novo.valor}
                onChange={(e) => setNovo({ ...novo, valor: e.target.value })} />
            </label>
            <label className="text-sm text-slate-600">
              Vencimento (vazio = dia de vencimento da competência)
              <input type="date" className={inputCls} value={novo.vencimento}
                onChange={(e) => setNovo({ ...novo, vencimento: e.target.value })} />
            </label>
            <label className="text-sm text-slate-600 sm:col-span-2">
              Descrição (vai no lembrete e na cobrança)
              <input type="text" className={inputCls} value={novo.descricao}
                placeholder="Ex.: Mensalidades Mar, Abr e Mai — João e Maria"
                onChange={(e) => setNovo({ ...novo, descricao: e.target.value })} />
            </label>
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={novo.enviarAgora}
              onChange={(e) => setNovo({ ...novo, enviarAgora: e.target.checked })} />
            Enviar Pix agora (sem isso, o lembrete agendado envia perto do vencimento)
          </label>
          <div className="mt-3 flex gap-2">
            <Btn onClick={criar} disabled={!novo.responsavelId || !novo.competencia || !novo.valor}>
              Criar cobrança
            </Btn>
            <Btn variant="ghost" onClick={() => setMostrarForm(false)}>Cancelar</Btn>
          </div>
        </div>
      )}
      {msg && <div className="mb-3 rounded bg-emerald-50 p-3 text-sm text-emerald-800">{msg}</div>}
      {erro && <div className="mb-3 rounded bg-red-50 p-3 text-sm text-red-800">{erro}</div>}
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
              <td className="p-3 font-medium">
                {m.responsavelNome ?? m.responsavelId}
                {m.descricao && <div className="text-xs font-normal text-slate-500">{m.descricao}</div>}
              </td>
              <td className="p-3">{m.competencia}</td>
              <td className="p-3">R$ {m.valor.toFixed(2)}</td>
              <td className="p-3"><Badge tone={tonePorStatus[m.status]}>{m.status}</Badge></td>
              <td className="p-3">{m.vencimento?.toDate().toLocaleDateString('pt-BR') ?? '—'}</td>
              <td className="flex gap-1 p-3">
                {m.status !== 'PAGO' ? (
                  <>
                    <Btn onClick={() => baixar(m)}>Baixa</Btn>
                    <Btn variant="ghost" onClick={() => reenviar(m)}>Reenviar Pix</Btn>
                    <Btn variant="danger" onClick={() => excluir(m)}>Excluir</Btn>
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
