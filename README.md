# 🐆 Yagu

Assistente de WhatsApp com IA para **Grupos Escoteiros**, construído sobre Firebase (100% dentro do free tier).

O Yagu atende pais, chefia, jovens e curiosos no WhatsApp usando **Gemini** (via Firebase Genkit) com **personas distintas** — cada tipo de usuário recebe um system prompt e um conjunto de ferramentas diferente.

## O que ele faz

- 💬 **Atende no WhatsApp** (Evolution API) com 4 personas:
  - **Chefia** — comandos administrativos: cadastrar eventos, gerenciar convidados/convites (RSVP + cobrança), dar baixa, enviar e **agendar** avisos, cadastrar inscritos, buscar e cadastrar adultos, jovens e responsáveis. 
  - **Responsável** — consulta mensalidades, pede o Pix, vê eventos dos filhos, confirma/recusa presença em convites e paga a taxa do evento
  - **Jovem** — eventos e informações do grupo, sem dados financeiros (safeguarding)
  - **Curioso** — FAQ do grupo e captura de interesse para a chefia retornar
- 👥 **Resposta em grupos**: dentro de um grupo do WhatsApp, o Yagu só responde a mensagens que começam com `!` (ex.: `!eventos`) — e apenas quando quem envia é da **chefia**; o restante da conversa é ignorado
- 📣 **Canais broadcast configuráveis**: até 4 grupos/canais extras de WhatsApp (`@g.us` ou `@newsletter`) cadastrados no painel com nome + "quando usar" — a IA lê a descrição e escolhe o canal certo na hora de enviar o aviso
- ⏰ **Avisos agendados configuráveis**: uma coleção `avisos` + um dispatcher único (a cada 10 min) substituem crons fixas — cada aviso/rotina tem agenda (única, diária, semanal, mensal), texto com **template de placeholders** (`{{nome}}`, `{{evento.titulo}}`, seções `{{#campo}}…{{/campo}}`) e destino (grupos, canais, JID ou **segmentos**: todos os responsáveis, chefes, ramo, em atraso, convidados de evento). As rotinas de sistema (cobrança, lembretes, resumo, validade) são docs editáveis e os avisos customizados são criados na página **Avisos** do painel ou conversando com o bot (tools `listarAvisos`/`agendarAviso`/`editarAviso`)
- 🎙️ **Transcrição de áudio**: áudios recebidos são transcritos pelo Gemini no webhook e a transcrição vira o texto da mensagem respondida pelo agente
- 💰 **Cobrança mensal automática**: QR Code Pix gerado localmente (BR Code, sem gateway) + copia-e-cola, enviados no dia configurado com rate limiting (~3s/mensagem via Cloud Tasks). Responsáveis marcados como **isentos (bolsistas)** nunca são cobrados; inscrito sem responsável vinculado passa a **pagar a própria mensalidade** (autopagamento)
- 📸 **Baixa automática por comprovante**: o pai manda foto/PDF do comprovante Pix, o Gemini extrai valor/recebedor/E2E e dá baixa no Firestore
- 📅 **Calendário**: lembretes de eventos (T-7 e T-1, marcos configuráveis) e resumo semanal no grupo da chefia (com confirmados/pagos por evento)
- 🎟️ **RSVP + pagamento por evento**: a chefia convida inscritos/ramos na página de eventos, o assistente envia o convite e o Pix da taxa pelo WhatsApp; o responsável confirma ou recusa pelo chat e o comprovante dá baixa e confirma a presença automaticamente
- 🪪 **Validade do registro UEB**: rotina diária avisa responsável/chefe quando o registro está a 30 e 7 dias de vencer, vence hoje ou venceu há 3 dias, com resumo consolidado para a chefia
- 🖥️ **Painel admin web** (Firebase Hosting): edição inline e modal de inscritos/responsáveis, importação/exportação CSV com **dedup por registroUEB**, exclusão em cascata (inscrito inativo e responsáveis órfãos), controle de mensalidades, eventos com gestão de convidados (RSVP, pagamento, envio de convites), **avisos agendados** (rotinas do sistema e avisos customizados), interessados e configurações
- 🔍 **Auditoria do agente**: cada turno do `whatsappReplyFlow` grava system prompt, request completa, tool calls e resposta em `sessoes_chat/{telefone}/turnos`

## Arquitetura

```
WhatsApp Business (chip dedicado)
      │
Evolution API ──► evolutionWebhook (Cloud Function, 2ª gen)
   (VM e2-micro        │
   Docker+Postgres     ├─► personas.ts → system prompt por perfil
   +Redis)             ├─► Genkit + Gemini 3.8 Flash + tools por papel
                      ├─► Firestore (inscritos, responsáveis, mensalidades,
                      │              eventos, convites_evento, interessados,
                      │              sessões, config)
                      ├─► Cloud Scheduler → dispatcher de avisos
                      │              (coleção `avisos`: cobrança, lembretes,
                      │              resumo, validade, customizados)
                      └─► Cloud Tasks → fila de envio ~3s/mensagem
```

| Camada | Tecnologia |
|---|---|
| Canal WhatsApp | Evolution API v2 (Baileys) em VM e2-micro Always Free |
| Orquestração | Cloud Functions 2ª gen (Node 22, TypeScript) |
| Cérebro | Firebase Genkit + `@genkit-ai/google-genai` (Gemini via API key do AI Studio) |
| Banco | Cloud Firestore |
| Agendamentos | Cloud Scheduler — um `onSchedule` dispatcher sobre a coleção `avisos` |
| Fila/rate limit | Cloud Tasks (`onTaskDispatched`, 0.3 msg/s) |
| Pix | `pix-utils` (BR Code estático + txid) + `qrcode` — custo zero |
| Admin | React 19 + Vite + Tailwind 4 no Firebase Hosting |
| CI/CD | GitHub Actions (CI em PR, deploy em `main`) |

## Estrutura

```
functions/    Cloud Functions: webhook, agente, tools, pix, crons, callables admin
admin/        Painel web (React + Vite + Tailwind)
evolution/    docker-compose + script de setup da VM
scripts/      set-admin.ts (conceder claim admin) · inspect-firestore.mjs (inspecionar docs)
docs/         setup.md (provisionamento completo) · adopt.md (outros grupos)
.github/      Workflows CI/CD
```

## Quickstart

1. **Provisionamento completo**: siga [`docs/setup.md`](docs/setup.md) — Firebase, secrets, VM da Evolution, pareamento do WhatsApp Business, config inicial.
2. **Outro grupo quer usar?**: veja [`docs/adopt.md`](docs/adopt.md).

### Desenvolvimento local

```bash
cd functions && npm install && npm run build && npm test   # functions
cd admin && npm install && npm run dev                     # painel (precisa de .env)
firebase emulators:start                                   # emuladores
```

## Segurança e LGPD

- Nenhum segredo no código: `GEMINI_API_KEY`, tokens da Evolution e o secret do webhook ficam no **Secret Manager**; chave Pix e JIDs no doc `config/app` do Firestore (acesso só para admins).
- O painel exige login Google + custom claim `admin`.
- **Dados de menores**: o cadastro do telefone do jovem (persona `jovem`) deve ter consentimento dos responsáveis; é possível desligar com `config.app.atenderJovens = false`. O bot nunca expõe dados financeiros ou de terceiros a jovens.

## Licença

MIT — veja [LICENSE](LICENSE).
