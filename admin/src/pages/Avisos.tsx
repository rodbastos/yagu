import { useEffect, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  AppConfig,
  Aviso,
  DestinoAviso,
  Evento,
  RAMOS,
  RecorrenciaAviso,
  SegmentoAviso,
  TipoAviso,
} from '../types';
import { Badge, Btn, inputCls, Modal, PageTitle } from '../components/ui';

type AvisoDoc = Aviso & { id: string };
type EventoDoc = Evento & { id: string };

const DIAS_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

const ROTULO_TIPO: Record<TipoAviso, string> = {
  texto: 'texto',
  cobrancaMensal: 'cobrança Pix',
  lembreteMensalidade: 'lembrete mensalidade',
  lembreteEvento: 'lembrete evento',
  validadeRegistro: 'validade registro',
  resumoSemanal: 'resumo semanal',
};

const ROTULO_SEGMENTO: Record<SegmentoAviso, string> = {
  todosResponsaveis: 'Todos os responsáveis',
  chefes: 'Chefes',
  responsaveisRamo: 'Responsáveis de um ramo',
  responsaveisEmAtraso: 'Responsáveis em atraso',
  convidadosEvento: 'Convidados de um evento',
};

/** Rotinas em que o doc carrega destino próprio (demais têm roteamento interno). */
const TIPO_TEM_DESTINO = new Set<TipoAviso>(['texto', 'lembreteEvento', 'resumoSemanal']);

const TIPO_TEMPLATE_LABEL: Record<TipoAviso, string> = {
  texto: 'Texto do aviso',
  cobrancaMensal: 'Texto da cobrança',
  lembreteMensalidade: 'Texto do lembrete',
  lembreteEvento: 'Texto do lembrete',
  validadeRegistro: 'Texto do aviso individual',
  resumoSemanal: 'Texto do resumo',
};

const TIPO_PLACEHOLDERS: Record<TipoAviso, string> = {
  texto: '{{nome}} {{grupo.nome}} {{hoje}} {{competencia}} {{valorAberto}} (segmento em atraso)',
  cobrancaMensal: '{{nome}} {{competencia}} {{valor}}',
  lembreteMensalidade: '{{nome}} {{competencia}} {{valor}} {{intro}} {{situacao}}',
  lembreteEvento:
    '{{marco}} {{evento.titulo}} {{evento.data}} {{evento.local}} {{evento.descricao}}',
  validadeRegistro: '{{nome}} {{frase}} {{prazo}} {{vencimento}} {{grupo.nome}}',
  resumoSemanal:
    '{{grupo.nome}} {{diasEventos}} {{linhasEventos}} {{competencia}} {{pagas}} {{pendentes}} {{atrasadas}} {{aberto}} {{linhasRegistros}} (seção opcional)',
};

/** Mesma regra do backend (avisos/template.ts) — usada no preview do editor. */
function renderTemplate(template: string, ctx: Record<string, unknown>): string {
  const SECTION_RE = /\{\{#\s*([\w.]+)\s*\}\}([\s\S]*?)\{\{\/\s*\1\s*\}\}/;
  const lookup = (path: string) =>
    path
      .split('.')
      .reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), ctx);
  let out = template;
  let m: RegExpExecArray | null;
  while ((m = SECTION_RE.exec(out))) {
    const inner = lookup(m[1]) ? renderTemplate(m[2], ctx) : '';
    out = out.slice(0, m.index) + inner + out.slice(m.index + m[0].length);
  }
  return out.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_match, path: string) => {
    const valor = lookup(path);
    return valor == null ? '' : String(valor);
  });
}

const CTX_EXEMPLO: Record<string, unknown> = {
  nome: 'Maria Silva',
  grupo: { nome: 'GE Yagu' },
  hoje: new Date().toLocaleDateString('pt-BR'),
  competencia: '11/2026',
  valorAberto: 'R$ 120,00',
  valor: 'R$ 120,00',
  intro: 'Lembrete: a',
  situacao: 'vence em 3 dia(s)',
  marco: 'Faltam 7 dias',
  evento: { titulo: 'Acampamento', data: '15/12/2026', local: 'Sítio do Zé', descricao: 'Levar barraca' },
  frase: 'Seu registro UEB',
  prazo: 'vence em 30 dias',
  vencimento: '31/03/2027',
  linhas: '• João (Escoteiro) — vence em 30 dias (31/03/2027)',
  diasEventos: 14,
  diasRegistro: 30,
  linhasEventos: '• 15/12/2026 — Acampamento — 8/20 confirmados, 5 pagos',
  linhasRegistros: '• João (Escoteiro) — vence em 12 dias (15/12/2026)\n• Maria (chefia) — venceu há 3 dias',
  pagas: 12,
  pendentes: 5,
  atrasadas: 3,
  aberto: 'R$ 960,00',
};

function fmtTs(ts?: Timestamp | null): string {
  return ts ? ts.toDate().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
}

function descricaoRecorrencia(r: RecorrenciaAviso): string {
  switch (r.tipo) {
    case 'unico':
      return `uma vez em ${r.em.toDate().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`;
    case 'diario':
      return `todo dia às ${r.hora}`;
    case 'semanal':
      return `toda ${DIAS_SEMANA[r.diaSemana]} às ${r.hora}`;
    case 'mensal':
      return `todo dia ${r.diaMes} às ${r.hora}`;
  }
}

function descricaoDestino(d?: DestinoAviso | null): string {
  if (!d) return '—';
  switch (d.tipo) {
    case 'grupoPais':
      return 'Grupo de pais';
    case 'grupoChefia':
      return 'Grupo da chefia';
    case 'canal':
      return `Canal "${d.nome}"`;
    case 'jid':
      return d.jid;
    case 'segmento':
      return `${ROTULO_SEGMENTO[d.segmento]}${d.ramo ? ` (${d.ramo})` : ''}`;
  }
}

/** "7, 1" | "30;7;0;-3" | "30 7 0 -3" → [7,1] / [30,7,0,-3]. */
function parseListaNums(s: string): number[] {
  return s
    .split(/[,;\s]+/)
    .filter(Boolean)
    .map(Number)
    .filter((n) => !Number.isNaN(n));
}

interface Draft {
  titulo: string;
  template: string;
  destinoTipo: DestinoAviso['tipo'];
  canalNome: string;
  jid: string;
  segmento: SegmentoAviso;
  segRamo: string;
  segEventoId: string;
  recTipo: RecorrenciaAviso['tipo'];
  dataUnica: string;
  hora: string;
  diaSemana: number;
  diaMes: number;
  ativo: boolean;
  // params por tipo de rotina
  diasAntes: number;
  diasDepois: number;
  marcos: string;
  diasAviso: string;
  diasEventos: number;
  diasRegistro: number;
  templateCaption: string;
}

const draftVazio: Draft = {
  titulo: '',
  template: '',
  destinoTipo: 'grupoPais',
  canalNome: '',
  jid: '',
  segmento: 'todosResponsaveis',
  segRamo: RAMOS[0],
  segEventoId: '',
  recTipo: 'diario',
  dataUnica: '',
  hora: '09:00',
  diaSemana: 1,
  diaMes: 5,
  ativo: true,
  diasAntes: 3,
  diasDepois: 3,
  marcos: '7, 1',
  diasAviso: '30, 7, 0, -3',
  diasEventos: 14,
  diasRegistro: 30,
  templateCaption: '',
};

function draftDoAviso(a: Aviso): Draft {
  const d = a.destino;
  const r = a.recorrencia;
  const p = a.params ?? {};
  return {
    ...draftVazio,
    titulo: a.titulo,
    template: a.template ?? '',
    destinoTipo: d?.tipo ?? 'grupoPais',
    canalNome: d?.tipo === 'canal' ? d.nome : '',
    jid: d?.tipo === 'jid' ? d.jid : '',
    segmento: d?.tipo === 'segmento' ? d.segmento : 'todosResponsaveis',
    segRamo: d?.tipo === 'segmento' ? (d.ramo ?? RAMOS[0]) : RAMOS[0],
    segEventoId: d?.tipo === 'segmento' ? (d.eventoId ?? '') : '',
    recTipo: r.tipo,
    dataUnica:
      r.tipo === 'unico'
        ? r.em
            .toDate()
            .toLocaleString('sv-SE')
            .replace(' ', 'T')
            .slice(0, 16)
        : '',
    hora: r.tipo !== 'unico' ? r.hora : '09:00',
    diaSemana: r.tipo === 'semanal' ? r.diaSemana : 1,
    diaMes: r.tipo === 'mensal' ? r.diaMes : 5,
    ativo: a.ativo,
    diasAntes: (p.diasAntes as number) ?? 3,
    diasDepois: (p.diasDepois as number) ?? 3,
    marcos: ((p.marcos as number[]) ?? [7, 1]).join(', '),
    diasAviso: ((p.diasAviso as number[]) ?? [30, 7, 0, -3]).join(', '),
    diasEventos: (p.diasEventos as number) ?? 14,
    diasRegistro: (p.diasRegistro as number) ?? 30,
    templateCaption: (p.templateCaption as string) ?? '',
  };
}

export function Avisos() {
  const [avisos, setAvisos] = useState<AvisoDoc[]>([]);
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [eventos, setEventos] = useState<EventoDoc[]>([]);
  const [editando, setEditando] = useState<AvisoDoc | 'novo' | null>(null);

  async function carregar() {
    const [av, cf, ev] = await Promise.all([
      getDocs(collection(db, 'avisos')),
      getDoc(doc(db, 'config', 'app')),
      getDocs(query(collection(db, 'eventos'), orderBy('dataInicio', 'desc'))),
    ]);
    const lista = av.docs.map((d) => ({ id: d.id, ...(d.data() as Aviso) }));
    lista.sort((a, b) => Number(b.sistema) - Number(a.sistema) || a.titulo.localeCompare(b.titulo));
    setAvisos(lista);
    setCfg(cf.exists() ? (cf.data() as AppConfig) : null);
    setEventos(ev.docs.map((d) => ({ id: d.id, ...(d.data() as Evento) })));
  }
  useEffect(() => {
    void carregar();
  }, []);

  async function toggleAtivo(a: AvisoDoc) {
    // Ao reativar, zera proximoEnvioEm para o dispatcher recalcular em vez
    // de disparar imediatamente se a data salva já passou.
    await updateDoc(doc(db, 'avisos', a.id), {
      ativo: !a.ativo,
      ...(a.ativo ? {} : { proximoEnvioEm: null }),
    });
    await carregar();
  }

  async function remover(a: AvisoDoc) {
    if (confirm(`Remover o aviso "${a.titulo}"?`)) {
      await deleteDoc(doc(db, 'avisos', a.id));
      await carregar();
    }
  }

  const sistema = avisos.filter((a) => a.sistema);
  const custom = avisos.filter((a) => !a.sistema);

  const linha = (a: AvisoDoc) => (
    <tr key={a.id} className="border-b last:border-0">
      <td className="p-3 font-medium">
        {a.titulo}
        <div className="text-xs text-slate-500">
          {a.template ? a.template.slice(0, 60) + (a.template.length > 60 ? '…' : '') : null}
        </div>
      </td>
      <td className="p-3">
        <Badge tone={a.sistema ? 'slate' : 'green'}>{ROTULO_TIPO[a.tipo]}</Badge>
      </td>
      <td className="p-3">{descricaoRecorrencia(a.recorrencia)}</td>
      <td className="p-3">{a.destino ? descricaoDestino(a.destino) : 'roteamento interno'}</td>
      <td className="p-3">{fmtTs(a.proximoEnvioEm)}</td>
      <td className="p-3">{fmtTs(a.ultimoEnvioEm)}</td>
      <td className="p-3">
        <input type="checkbox" checked={a.ativo} onChange={() => void toggleAtivo(a)} />
      </td>
      <td className="p-3">
        <div className="flex gap-1">
          <Btn variant="ghost" onClick={() => setEditando(a)}>
            Editar
          </Btn>
          {!a.sistema && (
            <Btn variant="danger" onClick={() => void remover(a)}>
              Remover
            </Btn>
          )}
        </div>
      </td>
    </tr>
  );

  return (
    <div>
      <PageTitle>Avisos</PageTitle>

      <h2 className="mb-2 text-sm font-semibold text-slate-600">Rotinas do sistema</h2>
      <table className="mb-6 w-full rounded-lg bg-white text-sm shadow-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-3">Rotina</th>
            <th className="p-3">Tipo</th>
            <th className="p-3">Agenda</th>
            <th className="p-3">Destino</th>
            <th className="p-3">Próximo envio</th>
            <th className="p-3">Último envio</th>
            <th className="p-3">Ativo</th>
            <th className="p-3" />
          </tr>
        </thead>
        <tbody>{sistema.map(linha)}</tbody>
      </table>

      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-600">Avisos customizados</h2>
        <Btn onClick={() => setEditando('novo')}>+ Novo aviso</Btn>
      </div>
      <table className="w-full rounded-lg bg-white text-sm shadow-sm">
        <thead>
          <tr className="border-b text-left text-slate-500">
            <th className="p-3">Título</th>
            <th className="p-3">Tipo</th>
            <th className="p-3">Agenda</th>
            <th className="p-3">Destino</th>
            <th className="p-3">Próximo envio</th>
            <th className="p-3">Último envio</th>
            <th className="p-3">Ativo</th>
            <th className="p-3" />
          </tr>
        </thead>
        <tbody>
          {custom.map(linha)}
          {!custom.length && (
            <tr>
              <td colSpan={8} className="p-4 text-center text-slate-400">
                Nenhum aviso customizado ainda.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="mt-3 max-w-2xl text-xs text-slate-500">
        Os avisos são disparados por uma rotina que roda a cada 30 minutos — o "próximo envio" é
        recalculado automaticamente após cada disparo (ou ao salvar uma alteração).
      </p>

      {editando && (
        <AvisoModal
          aviso={editando === 'novo' ? null : editando}
          cfg={cfg}
          eventos={eventos}
          onFechar={() => setEditando(null)}
          onSalvo={async () => {
            setEditando(null);
            await carregar();
          }}
        />
      )}
    </div>
  );
}

function AvisoModal({
  aviso,
  cfg,
  eventos,
  onFechar,
  onSalvo,
}: {
  aviso: AvisoDoc | null;
  cfg: AppConfig | null;
  eventos: EventoDoc[];
  onFechar: () => void;
  onSalvo: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(aviso ? draftDoAviso(aviso) : draftVazio);
  const [msg, setMsg] = useState('');
  const tipo: TipoAviso = aviso?.tipo ?? 'texto';
  const sistema = aviso?.sistema ?? false;
  const temDestino = TIPO_TEM_DESTINO.has(tipo);
  const canais = cfg?.canaisBroadcast ?? [];

  function montaDestino(): DestinoAviso {
    switch (draft.destinoTipo) {
      case 'canal':
        return { tipo: 'canal', nome: draft.canalNome };
      case 'jid':
        return { tipo: 'jid', jid: draft.jid.trim() };
      case 'segmento':
        return {
          tipo: 'segmento',
          segmento: draft.segmento,
          ...(draft.segmento === 'responsaveisRamo' ? { ramo: draft.segRamo } : {}),
          ...(draft.segmento === 'convidadosEvento' ? { eventoId: draft.segEventoId } : {}),
        };
      default:
        return { tipo: draft.destinoTipo as 'grupoPais' | 'grupoChefia' };
    }
  }

  function montaRecorrencia(): RecorrenciaAviso | null {
    switch (draft.recTipo) {
      case 'unico':
        return draft.dataUnica
          ? { tipo: 'unico', em: Timestamp.fromDate(new Date(draft.dataUnica)) }
          : null;
      case 'diario':
        return { tipo: 'diario', hora: draft.hora };
      case 'semanal':
        return { tipo: 'semanal', diaSemana: draft.diaSemana, hora: draft.hora };
      case 'mensal':
        return { tipo: 'mensal', diaMes: draft.diaMes, hora: draft.hora };
    }
  }

  function montaParams(): Record<string, unknown> | null {
    switch (tipo) {
      case 'cobrancaMensal':
        return draft.templateCaption.trim() ? { templateCaption: draft.templateCaption } : null;
      case 'lembreteMensalidade':
        return { diasAntes: draft.diasAntes, diasDepois: draft.diasDepois };
      case 'lembreteEvento': {
        const marcos = parseListaNums(draft.marcos);
        return marcos.length ? { marcos } : null;
      }
      case 'validadeRegistro': {
        const diasAviso = parseListaNums(draft.diasAviso);
        return { diasAviso: diasAviso.length ? diasAviso : [30, 7, 0, -3] };
      }
      case 'resumoSemanal':
        return { diasEventos: draft.diasEventos, diasRegistro: draft.diasRegistro };
      default:
        return null;
    }
  }

  function validar(): string | null {
    if (!montaRecorrencia()) return 'Defina a agenda (data/hora).';
    if (sistema) return null;
    if (!draft.titulo.trim()) return 'Informe o título.';
    if (!draft.template.trim()) return 'Informe o texto do aviso.';
    if (draft.destinoTipo === 'canal' && !draft.canalNome) return 'Escolha o canal.';
    if (draft.destinoTipo === 'jid' && !draft.jid.trim()) return 'Informe o JID.';
    if (draft.destinoTipo === 'segmento' && draft.segmento === 'convidadosEvento' && !draft.segEventoId)
      return 'Escolha o evento.';
    return null;
  }

  async function salvar() {
    const erro = validar();
    if (erro) {
      setMsg(erro);
      return;
    }
    const recorrencia = montaRecorrencia()!;
    if (aviso) {
      await updateDoc(doc(db, 'avisos', aviso.id), {
        ativo: draft.ativo,
        recorrencia,
        proximoEnvioEm: null, // dispatcher recalcula
        template: draft.template || null,
        params: montaParams(),
        destino: temDestino ? montaDestino() : null,
        ...(sistema ? {} : { titulo: draft.titulo.trim() }),
      });
    } else {
      await addDoc(collection(db, 'avisos'), {
        sistema: false,
        titulo: draft.titulo.trim(),
        tipo: 'texto',
        template: draft.template,
        destino: montaDestino(),
        params: null,
        ativo: draft.ativo,
        recorrencia,
        proximoEnvioEm: null,
        criadoEm: serverTimestamp(),
      });
    }
    await onSalvo();
  }

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const campoRecorrencia = (
    <div className="space-y-2">
      <label className="block text-sm text-slate-600">
        Recorrência
        <select
          className={inputCls}
          value={draft.recTipo}
          onChange={(e) => set({ recTipo: e.target.value as Draft['recTipo'] })}
        >
          <option value="unico">Uma vez</option>
          <option value="diario">Diária</option>
          <option value="semanal">Semanal</option>
          <option value="mensal">Mensal</option>
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
        {draft.recTipo === 'unico' && (
          <input
            type="datetime-local"
            className={inputCls}
            style={{ width: 220 }}
            value={draft.dataUnica}
            onChange={(e) => set({ dataUnica: e.target.value })}
          />
        )}
        {draft.recTipo === 'semanal' && (
          <select
            className={inputCls}
            style={{ width: 140 }}
            value={draft.diaSemana}
            onChange={(e) => set({ diaSemana: Number(e.target.value) })}
          >
            {DIAS_SEMANA.map((d, i) => (
              <option key={i} value={i}>
                {d}
              </option>
            ))}
          </select>
        )}
        {draft.recTipo === 'mensal' && (
          <>
            <span>dia</span>
            <input
              type="number"
              min={1}
              max={28}
              className={inputCls}
              style={{ width: 70 }}
              value={draft.diaMes}
              onChange={(e) => set({ diaMes: Number(e.target.value) })}
            />
          </>
        )}
        {draft.recTipo !== 'unico' && (
          <>
            <span>às</span>
            <input
              type="time"
              className={inputCls}
              style={{ width: 100 }}
              value={draft.hora}
              onChange={(e) => set({ hora: e.target.value })}
            />
          </>
        )}
      </div>
    </div>
  );

  const campoDestino = (
    <div className="space-y-2 rounded border border-slate-200 p-3">
      <label className="block text-sm text-slate-600">
        Destino
        <select
          className={inputCls}
          value={draft.destinoTipo}
          onChange={(e) => set({ destinoTipo: e.target.value as Draft['destinoTipo'] })}
        >
          <option value="grupoPais">Grupo de pais</option>
          <option value="grupoChefia">Grupo da chefia</option>
          <option value="canal">Canal broadcast</option>
          <option value="jid">JID direto</option>
          <option value="segmento">Segmento de pessoas</option>
        </select>
      </label>
      {draft.destinoTipo === 'canal' && (
        <select
          className={inputCls}
          value={draft.canalNome}
          onChange={(e) => set({ canalNome: e.target.value })}
        >
          <option value="">— escolher canal —</option>
          {canais.map((c) => (
            <option key={c.nome} value={c.nome}>
              {c.nome}
              {c.uso ? ` — ${c.uso}` : ''}
            </option>
          ))}
        </select>
      )}
      {draft.destinoTipo === 'jid' && (
        <input
          className={inputCls}
          placeholder="1203...@g.us ou ...@newsletter"
          value={draft.jid}
          onChange={(e) => set({ jid: e.target.value })}
        />
      )}
      {draft.destinoTipo === 'segmento' && (
        <>
          <select
            className={inputCls}
            value={draft.segmento}
            onChange={(e) => set({ segmento: e.target.value as SegmentoAviso })}
          >
            {(Object.keys(ROTULO_SEGMENTO) as SegmentoAviso[]).map((s) => (
              <option key={s} value={s}>
                {ROTULO_SEGMENTO[s]}
              </option>
            ))}
          </select>
          {draft.segmento === 'responsaveisRamo' && (
            <select
              className={inputCls}
              value={draft.segRamo}
              onChange={(e) => set({ segRamo: e.target.value })}
            >
              {RAMOS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          )}
          {draft.segmento === 'convidadosEvento' && (
            <select
              className={inputCls}
              value={draft.segEventoId}
              onChange={(e) => set({ segEventoId: e.target.value })}
            >
              <option value="">— escolher evento —</option>
              {eventos.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.dataInicio.toDate().toLocaleDateString('pt-BR')} — {ev.titulo}
                </option>
              ))}
            </select>
          )}
          <p className="text-xs text-slate-500">
            Segmentos enviam uma mensagem por pessoa (~3s entre envios).
          </p>
        </>
      )}
    </div>
  );

  const campoTemplate = (
    <>
      <label className="block text-sm text-slate-600">
        {TIPO_TEMPLATE_LABEL[tipo]}
        <textarea
          className={inputCls}
          rows={tipo === 'resumoSemanal' ? 8 : 4}
          value={draft.template}
          onChange={(e) => set({ template: e.target.value })}
        />
      </label>
      <p className="text-xs text-slate-500">
        Placeholders: {TIPO_PLACEHOLDERS[tipo]} — seção condicional: {'{{#campo}}…{{/campo}}'}
        {sistema ? ' — vazio volta ao texto padrão' : ''}
      </p>
      {draft.template.includes('{{') && (
        <div className="rounded bg-slate-50 p-2 text-xs text-slate-700">
          <div className="mb-1 font-medium text-slate-500">Preview (dados de exemplo):</div>
          <pre className="whitespace-pre-wrap">{renderTemplate(draft.template, CTX_EXEMPLO)}</pre>
        </div>
      )}
    </>
  );

  const campoParams = (() => {
    switch (tipo) {
      case 'cobrancaMensal':
        return (
          <div className="space-y-2 rounded border border-slate-200 p-3 text-sm text-slate-600">
            <label className="block">
              Caption da imagem QR (opcional)
              <input
                className={inputCls}
                placeholder="Mensalidade {{competencia}} — {{valor}}"
                value={draft.templateCaption}
                onChange={(e) => set({ templateCaption: e.target.value })}
              />
            </label>
            <p className="text-xs text-slate-500">
              O dia da cobrança é o "Dia da cobrança" em Configurações — a agenda aqui é diária e a
              rotina decide internamente.
            </p>
          </div>
        );
      case 'lembreteMensalidade':
        return (
          <div className="flex items-center gap-3 rounded border border-slate-200 p-3 text-sm text-slate-600">
            <label>
              Avisar
              <input
                type="number"
                min={0}
                className={inputCls}
                style={{ width: 70 }}
                value={draft.diasAntes}
                onChange={(e) => set({ diasAntes: Number(e.target.value) })}
              />
            </label>
            <span>dias antes e</span>
            <label>
              <input
                type="number"
                min={0}
                className={inputCls}
                style={{ width: 70 }}
                value={draft.diasDepois}
                onChange={(e) => set({ diasDepois: Number(e.target.value) })}
              />
            </label>
            <span>dias após o vencimento</span>
          </div>
        );
      case 'lembreteEvento':
        return (
          <label className="block rounded border border-slate-200 p-3 text-sm text-slate-600">
            Avisar quantos dias antes (separar por vírgula)
            <input
              className={inputCls}
              value={draft.marcos}
              onChange={(e) => set({ marcos: e.target.value })}
            />
          </label>
        );
      case 'validadeRegistro':
        return (
          <div className="space-y-2 rounded border border-slate-200 p-3 text-sm text-slate-600">
            <label className="block">
              Marcos de aviso em dias (negativo = vencido; separar por vírgula)
              <input
                className={inputCls}
                value={draft.diasAviso}
                onChange={(e) => set({ diasAviso: e.target.value })}
              />
            </label>
            <p className="text-xs text-slate-500">
              Os avisos vão automaticamente ao telefone de cada pessoa com registro nos marcos. A
              lista consolidada para a chefia sai na seção "Registros UEB" do resumo semanal.
            </p>
          </div>
        );
      case 'resumoSemanal':
        return (
          <div className="flex flex-wrap items-center gap-3 rounded border border-slate-200 p-3 text-sm text-slate-600">
            <label className="flex items-center gap-1">
              Eventos nos próximos
              <input
                type="number"
                min={1}
                className={inputCls}
                style={{ width: 70 }}
                value={draft.diasEventos}
                onChange={(e) => set({ diasEventos: Number(e.target.value) })}
              />
              dias
            </label>
            <label className="flex items-center gap-1">
              Registros UEB vencendo em até
              <input
                type="number"
                min={0}
                className={inputCls}
                style={{ width: 70 }}
                value={draft.diasRegistro}
                onChange={(e) => set({ diasRegistro: Number(e.target.value) })}
              />
              dias
            </label>
          </div>
        );
      default:
        return null;
    }
  })();

  return (
    <Modal
      titulo={sistema ? `Rotina — ${aviso?.titulo}` : aviso ? 'Editar aviso' : 'Novo aviso'}
      onClose={onFechar}
      wide={sistema}
    >
      <div className="space-y-3">
        {!sistema && (
          <label className="block text-sm text-slate-600">
            Título
            <input
              className={inputCls}
              value={draft.titulo}
              onChange={(e) => set({ titulo: e.target.value })}
            />
          </label>
        )}

        {sistema && (
          <p className="rounded bg-slate-50 p-2 text-xs text-slate-600">
            Rotina interna do sistema — texto, agenda, parâmetros e destino editáveis; não pode ser
            removida (apagar o doc recria com os defaults).
          </p>
        )}

        {campoTemplate}
        {temDestino && campoDestino}
        {campoParams}
        {campoRecorrencia}

        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={draft.ativo}
            onChange={(e) => set({ ativo: e.target.checked })}
          />
          Ativo
        </label>

        {msg && <div className="rounded bg-red-50 p-2 text-sm text-red-800">{msg}</div>}
        <div className="flex justify-end gap-2">
          <Btn variant="ghost" onClick={onFechar}>
            Cancelar
          </Btn>
          <Btn onClick={() => void salvar()}>Salvar</Btn>
        </div>
      </div>
    </Modal>
  );
}
