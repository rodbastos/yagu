# AGENTS.md — comandos e convenções do repo

## Build / lint / test

```bash
# functions
cd functions
npm run build        # tsc → lib/
npm run typecheck    # tsc -p tsconfig.dev.json (src + tests, sem emit)
npm run lint         # eslint flat config
npm test             # vitest (testes unitários puros em tests/)

# admin
cd admin
npm run dev          # vite dev server (precisa de .env — ver .env.example)
npm run build        # tsc -b && vite build → dist/
```

## Convenções

- **functions**: TypeScript strict, saída CommonJS (package sem `"type"`, tsconfig `nodenext`). Região fixa `southamerica-east1` (`src/config.ts` REGION) — a fila Cloud Tasks usa path absoluto com essa região; se mudar, mudar em `sendWhatsapp.ts` e no `getFunctions()` do admin.
- **Personas**: `src/agent/personas.ts` decide chefia/responsavel/jovem/curioso; `src/agent/prompts/` tem um system prompt por persona; `src/agent/tools.ts` faz o gate de tools por persona — nunca expor tools de escrita fora da chefia.
- **Secrets**: só via `defineSecret` em `src/config.ts` — nunca hardcodar. Configs não-sensíveis do grupo no doc `config/app` (Firestore).
- **Idempotência**: mensalidade tem docId `{responsavelId}_{competencia}` (criada com `.create()`); convite de evento tem docId `{eventoId}_{inscritoId|chefeId}` (também `.create()`); webhook deduplica por `processed_messages/{key.id}` com TTL.
- **Cobrança manual**: callable `criarMensalidade` (admin, página Mensalidades) aceita competência/valor/vencimento/descrição livres — serve para consolidar meses e inscritos numa cobrança só. `mensalidade.descricao` é anexada pelo código ao texto do lembrete e da cobrança Pix (não depende de placeholder no template, pois docs de aviso antigos guardam template próprio). `excluirMensalidade` apaga só PENDENTE/ATRASADO — paga exige estorno.
- **Convites de evento**: `src/payments/convites.ts` concentra a lógica (escolha do pagador, envio de convite+Pix, baixa por comprovante). Pagamento PAGO marca `rsvp=CONFIRMADO` automaticamente; evento sem `valor` cria convite com `pagamento=NAO_EXIGIDO`. Isentos de mensalidade **são convidados normalmente** — a dispensa da taxa é caso a caso (`pagamento=ISENTO`, via tool `dispensarPagamentoEvento` ou botão "Dispensar" no admin). Chefes entram como convidados via `chefeId` (sem `inscritoId`; o próprio chefe é o pagador) — `adicionarChefes`, tool `convidarParticipantesEvento` (`incluirChefes`, default true) e callable `convidarInscritosEvento` (`chefeIds`). Remoção: admin apaga o doc; o bot (`removerConvidadosEvento`) apaga se não pago, senão marca `rsvp=RECUSADO` e avisa a chefia para estorno.
- **Avisos agendados**: NÃO existe mais `onSchedule` por rotina — tudo passa pelo dispatcher `src/cron/avisosAgendados.ts` (a cada 30 min), que dispara docs da coleção `avisos` com `proximoEnvioEm <= now` (claim em transação, recalcula `proximoEnvioEm` via `avisos/agenda.ts#proximoEnvio`). Rotinas de sistema são docs com slug fixo (`avisos/seed.ts` — `.create()` idempotente; o seed só roda quando falta algum slug) com `sistema: true` e `tipo` → gerador em `avisos/rotinas.ts`. Templates `{{chave}}` + seções `{{#campo}}…{{/campo}}` (`avisos/template.ts`); cada gerador define seu ctx e defaults `TEMPLATE_*` — doc sem template cai no default. `destino` resolvido por `avisos/destinatarios.ts` (grupos/canais/JID ou segmento de pessoas); rotinas com roteamento interno por destinatário (cobrança, mensalidade) não usam `destino`. Avisos customizados são `tipo: 'texto'`. Gerenciados na página Avisos do admin e via tools de chefia `listarAvisos`/`agendarAviso`/`editarAviso`; ao salvar/reativar grava-se `proximoEnvioEm: null` e o dispatcher recalcula. Granularidade mínima: 30 min (intervalo do sweep).
- **Envio em massa**: sempre via `enqueueWhatsapp` — nunca chamar `sendText`/`sendImage` direto em loops (rate limit da fila: 0.3 msg/s).
- **Canais broadcast**: `config/app.canaisBroadcast` (máx. 4, `{ nome, jid, uso }`) — cadastrados no admin; a tool `enviarAviso` expõe `destino="canal"` com enum dinâmico dos nomes e o campo `uso` na descrição para o LLM escolher.
- **Testes**: unitários puros, sem emulator — lógica pura fica separada do I/O (ver `normalize.ts`, `personas.ts#choosePersona`, `receipt.ts#matchComprovante`, `pix.ts`).

## Gotchas conhecidos

- `firebase-admin@14` tem `@google-cloud/firestore` como dep **opcional** — está como dep direta no package.json para os tipos resolvendo; não remover.
- `@genkit-ai/google-genai` em ESM tem bug de directory-import em functions (genkit#3477) — por isso emitimos CommonJS.
- `tsconfig.json` (build) exclui `tests/`; `tsconfig.dev.json` inclui para typecheck/testes.
- Engines: functions roda em Node **22** (firebase-admin 14 exige ≥22).
- `mediaKind`: `hasMedia` só cobre `image`/`document` (fluxo de comprovante). `audio` é transcrito via Gemini no webhook (`transcreverAudio`) e a transcrição vira o `text` do `whatsappReplyFlow`; `other` (vídeo/figurinha) é descartado no normalize.
- Mídia chega embutida no webhook: a instância tem `webhookBase64=true` (`data.message.base64` → `NormalizedMessage.mediaBase64`). A store de mensagens da Evolution está vazia, então `getBase64FromMediaMessage` (lookup por key) só serve de fallback. Para mudar o webhook via `/webhook/set`, o campo é `webhook.base64` — `webhookBase64` é ignorado pela API (evolution-api#1629).
- Deploy de functions pode falhar com "User code failed to load. Timeout after 10000" (discovery local do firebase-tools é só 10s): rodar com `FUNCTIONS_DISCOVERY_TIMEOUT=60 firebase deploy --only functions`. Ao remover functions do código, o deploy aborta em modo não-interativo — deletar antes com `firebase functions:delete <nome> --region southamerica-east1 --force`.
