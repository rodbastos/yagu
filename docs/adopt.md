# Rode o Yagu no seu Grupo Escoteiro

O Yagu é open source (MIT). Cada grupo sobe a **própria instância** — não há multi-tenancy; seus dados ficam no seu projeto Firebase. Tudo que identifica o grupo é configuração, não código.

## O que você precisa

1. **Projeto Firebase próprio** (plano Blaze — uso real dentro do free tier)
2. **Número de WhatsApp dedicado** (chip pré-pago + WhatsApp Business)
3. API key gratuita do Gemini (AI Studio)
4. ~1–2 horas seguindo [`docs/setup.md`](setup.md)

## Onde configurar o que é seu

| O quê | Onde |
|---|---|
| Nome do grupo, chave Pix, recebedor, cidade | Painel admin → Configurações (`config/app`) |
| Valor da mensalidade, dia de cobrança e vencimento | idem |
| JIDs dos grupos de WhatsApp (chefia, pais) | idem |
| Texto institucional / FAQ dos curiosos | idem (`infoGrupo`) |
| Atendimento a jovens ligado/desligado | idem (`atenderJovens`) |
| Secrets (Gemini, Evolution, webhook) | `firebase functions:secrets:set` |
| Ramos aceitos | `Ramos` em `admin/src/types.ts` e `functions/src/firestore.ts` |
| Tom/prompts do agente | `functions/src/agent/prompts/` |

## Checklist de adoção

- [ ] Fork/clone do repo
- [ ] Criar projeto Firebase + Blaze + app Web
- [ ] `.firebaserc` → seu project id
- [ ] Seguir `docs/setup.md` (APIs, secrets, VM e2-micro, pareamento, webhook)
- [ ] Configurar `config/app` pelo painel
- [ ] Importar base via CSV (painel → Inscritos → Importar)
- [ ] Testar as 4 personas

## Custos esperados

- GCP/Firebase: R$ 0 dentro do free tier (functions, Firestore, VM e2-micro, Gemini AI Studio)
- Chip pré-pago: conforme a operadora (manter ativo para o WhatsApp não expirar)
