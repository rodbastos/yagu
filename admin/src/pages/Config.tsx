import { useEffect, useState } from 'react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { AppConfig, CanalBroadcast } from '../types';
import { Btn, inputCls, PageTitle } from '../components/ui';

const MAX_CANAIS = 4;

const vazio: AppConfig = {
  nomeGrupo: '',
  chavePix: '',
  nomeRecebedor: '',
  cidadeRecebedor: '',
  valorMensalidadePadrao: 0,
  diaCobranca: 5,
  diaVencimento: 10,
  grupoChefiaJid: '',
  grupoPaisJid: '',
  atenderJovens: true,
  infoGrupo: '',
};

export function Config() {
  const [cfg, setCfg] = useState<AppConfig>(vazio);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    getDoc(doc(db, 'config', 'app')).then((s) => {
      if (s.exists()) setCfg({ ...vazio, ...(s.data() as AppConfig) });
    });
  }, []);

  async function salvar() {
    const canaisBroadcast = (cfg.canaisBroadcast ?? []).filter(
      (c) => c.nome.trim() && c.jid.trim(),
    );
    await setDoc(doc(db, 'config', 'app'), { ...cfg, canaisBroadcast });
    setCfg({ ...cfg, canaisBroadcast });
    setMsg('Configurações salvas.');
  }

  function setCanal(i: number, patch: Partial<CanalBroadcast>) {
    const canaisBroadcast = [...(cfg.canaisBroadcast ?? [])];
    canaisBroadcast[i] = { ...canaisBroadcast[i], ...patch };
    setCfg({ ...cfg, canaisBroadcast });
  }

  const campo = (
    label: string,
    key: keyof AppConfig,
    props: Record<string, unknown> = {},
    hint?: string,
  ) => (
    <label className="block text-sm text-slate-600">
      {label}
      <input
        className={inputCls}
        value={String(cfg[key] ?? '')}
        onChange={(e) =>
          setCfg({
            ...cfg,
            [key]: props.type === 'number' ? Number(e.target.value) : e.target.value,
          })
        }
        {...props}
      />
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );

  return (
    <div>
      <PageTitle>Configurações do grupo</PageTitle>
      <div className="max-w-2xl space-y-3 rounded-lg bg-white p-5 shadow-sm">
        {campo('Nome do grupo', 'nomeGrupo')}
        {campo(
          'Chave Pix (conta do grupo)',
          'chavePix',
          {},
          'CPF/CNPJ somente números (ex.: 03298699000106), telefone com DDI (ex.: +5512998887777), e-mail ou chave aleatória — sem pontos, barra ou traço.',
        )}
        {campo('Nome do recebedor (como aparece no Pix)', 'nomeRecebedor')}
        {campo('Cidade do recebedor', 'cidadeRecebedor')}
        <div className="grid grid-cols-3 gap-3">
          {campo('Mensalidade padrão R$', 'valorMensalidadePadrao', { type: 'number', step: '0.01' })}
          {campo('Dia da cobrança', 'diaCobranca', { type: 'number', min: 1, max: 28 })}
          {campo('Dia do vencimento', 'diaVencimento', { type: 'number', min: 1, max: 28 })}
        </div>
        {campo('JID do grupo da chefia (ex.: 1203...@g.us)', 'grupoChefiaJid')}
        {campo('JID do grupo de pais (avisos broadcast)', 'grupoPaisJid')}
        <div className="border-t border-slate-200 pt-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium text-slate-700">
              Canais broadcast extras (até {MAX_CANAIS})
            </span>
            {(cfg.canaisBroadcast?.length ?? 0) < MAX_CANAIS && (
              <Btn
                variant="ghost"
                onClick={() =>
                  setCfg({
                    ...cfg,
                    canaisBroadcast: [
                      ...(cfg.canaisBroadcast ?? []),
                      { nome: '', jid: '', uso: '' },
                    ],
                  })
                }
              >
                + Adicionar
              </Btn>
            )}
          </div>
          {(cfg.canaisBroadcast ?? []).map((canal, i) => (
            <div key={i} className="mb-2 space-y-2 rounded border border-slate-200 p-2">
              <div className="flex gap-2">
                <input
                  className={inputCls}
                  placeholder="Nome (ex.: Pais do Lobinho)"
                  value={canal.nome}
                  onChange={(e) => setCanal(i, { nome: e.target.value })}
                />
                <input
                  className={inputCls}
                  placeholder="JID (1203...@g.us ou ...@newsletter)"
                  value={canal.jid}
                  onChange={(e) => setCanal(i, { jid: e.target.value.trim() })}
                />
                <Btn
                  variant="ghost"
                  onClick={() =>
                    setCfg({
                      ...cfg,
                      canaisBroadcast: (cfg.canaisBroadcast ?? []).filter(
                        (_, j) => j !== i,
                      ),
                    })
                  }
                >
                  Remover
                </Btn>
              </div>
              <input
                className={inputCls}
                placeholder="Quando usar — a IA lê isso para escolher o canal (ex.: avisos só da ala Lobinho)"
                value={canal.uso ?? ''}
                onChange={(e) => setCanal(i, { uso: e.target.value })}
              />
            </div>
          ))}
          <p className="text-xs text-slate-500">
            Nome e "quando usar" são apresentados à IA na hora de escolher o destino do aviso.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={cfg.atenderJovens}
            onChange={(e) => setCfg({ ...cfg, atenderJovens: e.target.checked })}
          />
          Bot responde a jovens inscritos (persona restrita, sem dados financeiros)
        </label>
        <label className="block text-sm text-slate-600">
          Informações institucionais (horários, endereço, como ingressar — usado no prompt dos curiosos)
          <textarea
            className={inputCls}
            rows={5}
            value={cfg.infoGrupo ?? ''}
            onChange={(e) => setCfg({ ...cfg, infoGrupo: e.target.value })}
          />
        </label>
        <Btn onClick={salvar}>Salvar</Btn>
        {msg && <div className="rounded bg-emerald-50 p-2 text-sm text-emerald-800">{msg}</div>}
      </div>
      <p className="mt-3 max-w-2xl text-xs text-slate-500">
        Para descobrir o JID de um grupo, veja os logs do webhook (evento MESSAGES_UPSERT do grupo)
        ou a listagem de grupos na Evolution API.
      </p>
    </div>
  );
}
