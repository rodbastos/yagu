import { useEffect, useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../firebase';
import {
  ConviteEvento,
  Evento,
  Inscrito,
  RAMOS,
  Responsavel,
  StatusPagamentoConvite,
  StatusRsvp,
} from '../types';
import { Badge, Btn, exportCsv, inputCls, Modal, MultiSelect, PageTitle } from '../components/ui';

type EventoDoc = Evento & { id: string };
type ConviteDoc = ConviteEvento & { id: string };
type InscritoDoc = Inscrito & { id: string };
type ResponsavelDoc = Responsavel & { id: string };

const tonePgto: Record<StatusPagamentoConvite, 'green' | 'yellow' | 'slate'> = {
  PAGO: 'green',
  PENDENTE: 'yellow',
  NAO_EXIGIDO: 'slate',
  ISENTO: 'slate',
};
const rotuloPgto: Record<StatusPagamentoConvite, string> = {
  PAGO: 'PAGO',
  PENDENTE: 'PENDENTE',
  NAO_EXIGIDO: 'grátis',
  ISENTO: 'isento',
};

export function Eventos() {
  const [lista, setLista] = useState<EventoDoc[]>([]);
  const [convites, setConvites] = useState<ConviteDoc[]>([]);
  const [inscritos, setInscritos] = useState<InscritoDoc[]>([]);
  const [responsaveis, setResponsaveis] = useState<ResponsavelDoc[]>([]);
  const [form, setForm] = useState({ titulo: '', data: '', dataFim: '', local: '', descricao: '', valor: '', todosRamos: true, ramos: [] as string[] });
  const [eventoAberto, setEventoAberto] = useState<EventoDoc | null>(null);

  async function carregar() {
    const [ev, cv, ins, resp] = await Promise.all([
      getDocs(query(collection(db, 'eventos'), orderBy('dataInicio', 'asc'))),
      getDocs(collection(db, 'convites_evento')),
      getDocs(query(collection(db, 'inscritos'), where('ativo', '==', true))),
      getDocs(collection(db, 'responsaveis')),
    ]);
    setLista(ev.docs.map((d) => ({ id: d.id, ...(d.data() as Evento) })));
    setConvites(cv.docs.map((d) => ({ id: d.id, ...(d.data() as ConviteEvento) })));
    setInscritos(
      ins.docs
        .map((d) => ({ id: d.id, ...(d.data() as Inscrito) }))
        .sort((a, b) => a.nome.localeCompare(b.nome)),
    );
    setResponsaveis(resp.docs.map((d) => ({ id: d.id, ...(d.data() as Responsavel) })));
  }
  useEffect(() => {
    void carregar();
  }, []);

  const convitesPorEvento = useMemo(() => {
    const mapa = new Map<string, ConviteDoc[]>();
    for (const c of convites) {
      const l = mapa.get(c.eventoId) ?? [];
      l.push(c);
      mapa.set(c.eventoId, l);
    }
    return mapa;
  }, [convites]);

  async function salvar() {
    if (!form.titulo.trim() || !form.data) return;
    await addDoc(collection(db, 'eventos'), {
      titulo: form.titulo.trim(),
      dataInicio: Timestamp.fromDate(new Date(`${form.data}T12:00:00`)),
      dataFim: form.dataFim ? Timestamp.fromDate(new Date(`${form.dataFim}T12:00:00`)) : null,
      ramos: form.todosRamos ? ['Todos'] : form.ramos,
      local: form.local || null,
      descricao: form.descricao || null,
      valor: form.valor ? Number(String(form.valor).replace(',', '.')) : null,
    });
    setForm({ titulo: '', data: '', dataFim: '', local: '', descricao: '', valor: '', todosRamos: true, ramos: [] });
    await carregar();
  }

  async function remover(id: string) {
    if (confirm('Remover este evento? Os convites vinculados também serão removidos.')) {
      const batch = (convitesPorEvento.get(id) ?? []).map((c) =>
        deleteDoc(doc(db, 'convites_evento', c.id)),
      );
      await Promise.all(batch);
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

  function resumoConvidados(eventoId: string) {
    const cv = convitesPorEvento.get(eventoId) ?? [];
    if (!cv.length) return '—';
    const confirmados = cv.filter((c) => c.rsvp === 'CONFIRMADO').length;
    const pagos = cv.filter((c) => c.pagamento === 'PAGO').length;
    return `${confirmados}/${cv.length} conf. · ${pagos} pagos`;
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
          <input className={inputCls} style={{ width: 130 }} placeholder="R$/participante" title="Taxa por participante (vazio = gratuito)"
            value={form.valor} onChange={(e) => setForm({ ...form, valor: e.target.value })} />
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
            <th className="p-3">Ramos</th><th className="p-3">Taxa</th><th className="p-3">Convidados</th><th className="p-3" />
          </tr>
        </thead>
        <tbody>
          {lista.map((e) => (
            <tr key={e.id} className="border-b last:border-0">
              <td className="p-3">{e.dataInicio.toDate().toLocaleDateString('pt-BR')}</td>
              <td className="p-3 font-medium">{e.titulo}<div className="text-xs text-slate-500">{e.descricao}</div></td>
              <td className="p-3">{e.local ?? '—'}</td>
              <td className="p-3">{e.ramos.join(', ')}</td>
              <td className="p-3">{e.valor ? `R$ ${Number(e.valor).toFixed(2)}` : 'grátis'}</td>
              <td className="p-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-600">{resumoConvidados(e.id)}</span>
                  <Btn variant="ghost" onClick={() => setEventoAberto(e)}>Convidados</Btn>
                </div>
              </td>
              <td className="p-3"><Btn variant="danger" onClick={() => remover(e.id)}>Remover</Btn></td>
            </tr>
          ))}
        </tbody>
      </table>
      {eventoAberto && (
        <ConvidadosModal
          evento={eventoAberto}
          convites={convitesPorEvento.get(eventoAberto.id) ?? []}
          inscritos={inscritos}
          responsaveis={responsaveis}
          onFechar={() => setEventoAberto(null)}
          onAtualizar={carregar}
        />
      )}
    </div>
  );
}

function ConvidadosModal({
  evento,
  convites,
  inscritos,
  responsaveis,
  onFechar,
  onAtualizar,
}: {
  evento: EventoDoc;
  convites: ConviteDoc[];
  inscritos: InscritoDoc[];
  responsaveis: ResponsavelDoc[];
  onFechar: () => void;
  onAtualizar: () => Promise<void>;
}) {
  const [selecionados, setSelecionados] = useState<string[]>([]);
  const [selecionadosChefes, setSelecionadosChefes] = useState<string[]>([]);
  const [msg, setMsg] = useState('');

  const respPorId = new Map(responsaveis.map((r) => [r.id, r]));
  const convidadosIds = new Set(convites.map((c) => c.inscritoId));
  const elegiveis = inscritos.filter(
    (i) =>
      !convidadosIds.has(i.id) &&
      (evento.ramos.includes('Todos') || evento.ramos.includes(i.ramo)),
  );
  const opcoes = elegiveis.map((i) => ({ value: i.id, label: `${i.nome} (${i.ramo})` }));

  const chefesConvidados = new Set(convites.map((c) => c.chefeId).filter(Boolean));
  const chefesElegiveis = responsaveis.filter(
    (r) => r.isChefe && r.telefone && !chefesConvidados.has(r.id),
  );
  const opcoesChefes = chefesElegiveis.map((r) => ({ value: r.id, label: r.nome }));

  const confirmados = convites.filter((c) => c.rsvp === 'CONFIRMADO').length;
  const pagos = convites.filter((c) => c.pagamento === 'PAGO').length;
  const emAberto = convites
    .filter((c) => c.pagamento === 'PENDENTE')
    .reduce((s, c) => s + (c.valor ?? 0), 0);

  async function adicionar(inscritoIds: string[], chefeIds: string[] = []) {
    if (!inscritoIds.length && !chefeIds.length) return;
    const fn = httpsCallable<
      { eventoId: string; inscritoIds: string[]; chefeIds: string[] },
      { criados: number; existentes: number; semPagador: string[] }
    >(functions, 'convidarInscritosEvento');
    const r = await fn({ eventoId: evento.id, inscritoIds, chefeIds });
    setMsg(
      `Convites criados: ${r.data.criados}.` +
        (r.data.existentes ? ` ${r.data.existentes} já existiam.` : '') +
        (r.data.semPagador.length ? ` Sem responsável/telefone: ${r.data.semPagador.join(', ')}.` : ''),
    );
    setSelecionados([]);
    setSelecionadosChefes([]);
    await onAtualizar();
  }

  async function enviarConvites(conviteId?: string) {
    setMsg('Enfileirando convites…');
    const fn = httpsCallable<{ eventoId: string; conviteId?: string }, { enviados: number }>(
      functions,
      'enviarConvitesEvento',
    );
    const r = await fn({ eventoId: evento.id, conviteId });
    setMsg(`${r.data.enviados} convite(s) enfileirado(s) para envio (~3s entre mensagens).`);
    await onAtualizar();
  }

  async function mudarRsvp(c: ConviteDoc, rsvp: StatusRsvp) {
    await updateDoc(doc(db, 'convites_evento', c.id), { rsvp, respondidoEm: serverTimestamp() });
    await onAtualizar();
  }

  async function baixar(c: ConviteDoc) {
    await updateDoc(doc(db, 'convites_evento', c.id), {
      pagamento: 'PAGO',
      pagoEm: serverTimestamp(),
      rsvp: 'CONFIRMADO',
      respondidoEm: serverTimestamp(),
    });
    await onAtualizar();
  }

  async function estornar(c: ConviteDoc) {
    await updateDoc(doc(db, 'convites_evento', c.id), { pagamento: 'PENDENTE', pagoEm: null });
    await onAtualizar();
  }

  async function dispensar(c: ConviteDoc) {
    await updateDoc(doc(db, 'convites_evento', c.id), { pagamento: 'ISENTO' });
    await onAtualizar();
  }

  async function removerConvite(c: ConviteDoc) {
    if (confirm(`Remover o convite de ${c.nomeConvidado}?`)) {
      await deleteDoc(doc(db, 'convites_evento', c.id));
      await onAtualizar();
    }
  }

  const ordenados = [...convites].sort((a, b) => a.nomeConvidado.localeCompare(b.nomeConvidado));

  return (
    <Modal titulo={`Convidados — ${evento.titulo}`} onClose={onFechar} wide>
      <p className="mb-3 text-sm text-slate-600">
        {convites.length} convidado(s) · {confirmados} confirmado(s) · {pagos} pago(s)
        {emAberto > 0 ? ` · R$ ${emAberto.toFixed(2)} em aberto` : ''}
        {evento.valor ? ` · taxa R$ ${Number(evento.valor).toFixed(2)}` : ' · evento gratuito'}
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <MultiSelect options={opcoes} selected={selecionados} placeholder="Adicionar inscritos…"
          onChange={setSelecionados} />
        <MultiSelect options={opcoesChefes} selected={selecionadosChefes} placeholder="Adicionar chefes…"
          onChange={setSelecionadosChefes} />
        <Btn onClick={() => adicionar(selecionados, selecionadosChefes)}
          disabled={!selecionados.length && !selecionadosChefes.length}>Adicionar</Btn>
        <Btn variant="ghost" onClick={() => adicionar(elegiveis.map((i) => i.id))}
          disabled={!elegiveis.length}>Todos do(s) ramo(s)</Btn>
        <Btn variant="ghost" onClick={() => adicionar([], chefesElegiveis.map((r) => r.id))}
          disabled={!chefesElegiveis.length}>Todos os chefes</Btn>
        <div className="ml-auto flex gap-2">
          <Btn variant="ghost" onClick={() => void enviarConvites()}>Enviar convites</Btn>
          <Btn variant="ghost" onClick={() =>
            exportCsv(`convidados-${evento.titulo}.csv`,
              ['convidado', 'responsavel', 'telefone', 'rsvp', 'pagamento', 'valor'],
              ordenados.map((c) => [
                c.nomeConvidado,
                respPorId.get(c.responsavelId)?.nome ?? '',
                c.telefone,
                c.rsvp,
                c.pagamento,
                c.valor,
              ]))
          }>CSV</Btn>
        </div>
      </div>
      {msg && <div className="mb-3 rounded bg-emerald-50 p-3 text-sm text-emerald-800">{msg}</div>}
      <table className="w-full rounded-lg bg-white text-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-2">Convidado</th><th className="p-2">Responsável</th>
            <th className="p-2">RSVP</th><th className="p-2">Pagamento</th>
            <th className="p-2">Enviado</th><th className="p-2" />
          </tr>
        </thead>
        <tbody>
          {ordenados.map((c) => (
            <tr key={c.id} className="border-b last:border-0">
              <td className="p-2 font-medium">
                {c.nomeConvidado}
                {c.chefeId && <> <Badge tone="slate">chefia</Badge></>}
              </td>
              <td className="p-2">{respPorId.get(c.responsavelId)?.nome ?? '—'}</td>
              <td className="p-2">
                <select className="rounded border border-slate-300 px-1 py-0.5 text-xs" value={c.rsvp}
                  onChange={(e) => void mudarRsvp(c, e.target.value as StatusRsvp)}>
                  {(['PENDENTE', 'CONFIRMADO', 'RECUSADO'] as StatusRsvp[]).map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </td>
              <td className="p-2">
                <Badge tone={tonePgto[c.pagamento]}>{rotuloPgto[c.pagamento]}</Badge>
                {c.pagamento === 'PAGO' && c.valor ? ` R$ ${c.valor.toFixed(2)}` : ''}
              </td>
              <td className="p-2">{c.enviadoEm ? 'sim' : 'não'}</td>
              <td className="p-2">
                <div className="flex gap-1">
                  {(c.rsvp === 'PENDENTE' || c.pagamento === 'PENDENTE') && (
                    <Btn variant="ghost" onClick={() => void enviarConvites(c.id)}>Reenviar</Btn>
                  )}
                  {c.pagamento === 'PENDENTE' && <Btn onClick={() => baixar(c)}>Baixar</Btn>}
                  {c.pagamento === 'PENDENTE' && <Btn variant="ghost" onClick={() => dispensar(c)}>Dispensar</Btn>}
                  {c.pagamento === 'PAGO' && <Btn variant="ghost" onClick={() => estornar(c)}>Estornar</Btn>}
                  <Btn variant="danger" onClick={() => removerConvite(c)}>Remover</Btn>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!ordenados.length && (
        <p className="mt-2 text-sm text-slate-500">
          Nenhum convidado ainda — selecione inscritos acima ou use "Todos do(s) ramo(s)".
        </p>
      )}
      <p className="mt-3 text-xs text-slate-500">
        "Enviar convites" dispara o convite por WhatsApp para os pendentes ainda não enviados
        {evento.valor ? ' — junto com o Pix da taxa' : ''}. O responsável pode confirmar ou recusar
        respondendo ao assistente; quando há taxa, o comprovante Pix dá baixa e confirma a presença
        automaticamente.
      </p>
    </Modal>
  );
}
