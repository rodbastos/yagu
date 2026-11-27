# Setup completo — do zero ao bot respondendo

Guia passo a passo de provisionamento. Tempo estimado: 1–2 horas.

## Pré-requisitos

- Conta Google com acesso ao projeto Firebase **`yagu-106`** (plano **Blaze** — obrigatório para Cloud Functions 2ª gen; o uso real fica dentro do free tier)
- Node 22+ e `firebase-tools` (`npm i -g firebase-tools`), `gcloud` CLI, `gh` CLI
- Chip pré-pago com **WhatsApp Business** instalado — número dedicado ao bot
- API key do Gemini: https://aistudio.google.com/apikey (free tier)

## 1. Habilitar APIs no GCP

```bash
gcloud config set project yagu-106
gcloud services enable \
  cloudfunctions.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  cloudtasks.googleapis.com cloudscheduler.googleapis.com secretmanager.googleapis.com \
  firestore.googleapis.com firebase.googleapis.com run.googleapis.com eventarc.googleapis.com
```

## 2. Secrets no Secret Manager

```bash
firebase functions:secrets:set GEMINI_API_KEY        # cole a key do AI Studio
firebase functions:secrets:set EVOLUTION_API_KEY   # mesma do AUTHENTICATION_API_KEY do .env da Evolution
firebase functions:secrets:set EVOLUTION_BASE_URL  # ex.: http://IP_DA_VM:8080 (preencher depois do passo 5)
firebase functions:secrets:set WEBHOOK_SECRET      # token aleatório — vai na URL do webhook
```

> `EVOLUTION_BASE_URL` e `WEBHOOK_SECRET` podem ser criados com valor temporário e atualizados depois:
> `firebase functions:secrets:set` aceita novo valor a qualquer momento.

## 3. Criar a VM (Always Free)

Regiões elegíveis ao Always Free: `us-west1`, `us-central1`, `us-east1`.

```bash
gcloud compute instances create evolution-api \
  --zone=us-west1-b --machine-type=e2-micro \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=30GB --boot-disk-type=pd-standard \
  --tags=evolution-api

gcloud compute firewall-rules create allow-evolution \
  --allow=tcp:8080 --target-tags=evolution-api
```

## 4. Subir a Evolution API na VM

```bash
gcloud compute scp --zone=us-west1-b -r evolution/ evolution-api:~/
gcloud compute ssh --zone=us-west1-b evolution-api --command="cd ~/evolution && bash setup-vm.sh"
gcloud compute ssh --zone=us-west1-b evolution-api
# dentro da VM:
cd ~/evolution && cp .env.example .env && nano .env
#   - POSTGRES_PASSWORD: senha forte
#   - AUTHENTICATION_API_KEY: o MESMO valor do secret EVOLUTION_API_KEY
#   - SERVER_URL: http://IP_EXTERNO_DA_VM:8080  (ver com `gcloud compute instances list`)
sudo docker compose up -d
```

## 5. Deploy das functions + hosting

```bash
firebase login
firebase deploy --only functions,firestore,hosting
```

Ao final, anote a URL do webhook:
`https://southamerica-east1-yagu-106.cloudfunctions.net/evolutionWebhook?secret=SEU_WEBHOOK_SECRET`

## 6. Criar a instância e parear o WhatsApp Business

```bash
# Na sua máquina (EVO=http://IP_DA_VM:8080, KEY=AUTHENTICATION_API_KEY):
curl -X POST $EVO/instance/create -H "apikey: $KEY" -H "Content-Type: application/json" -d '{
  "instanceName": "yagu",
  "integration": "WHATSAPP-BAILEYS",
  "qrcode": true
}'

# Pegar o QR e escanear com o WhatsApp Business do chip dedicado:
curl "$EVO/instance/connect/yagu" -H "apikey: $KEY"
# retorna base64 do QR — escaneie em WhatsApp Business → Aparelhos conectados
```

## 7. Registrar o webhook

```bash
curl -X POST "$EVO/webhook/set/yagu" -H "apikey: $KEY" -H "Content-Type: application/json" -d '{
  "webhook": {
    "url": "https://southamerica-east1-yagu-106.cloudfunctions.net/evolutionWebhook?secret=SEU_WEBHOOK_SECRET",
    "byEvents": false,
    "base64": false,
    "events": ["MESSAGES_UPSERT"]
  }
}'
```

## 8. Configurar o grupo no painel admin

1. Console Firebase → Authentication → provedor **Google** → ativar.
2. Criar usuário (fazer login no painel uma vez para criar a conta), depois:
   ```bash
   cd scripts && npm install
   GOOGLE_CLOUD_PROJECT=yagu-106 gcloud auth application-default login
   npx tsx set-admin.ts seu@email.com
   ```
3. Entrar no painel → **Configurações** e preencher:
   - nome do grupo, **chave Pix** da Caixa, nome/cidade do recebedor
   - `grupoChefiaJid` / `grupoPaisJid` (ver nota abaixo) e, se quiser, até 4 canais broadcast extras (`canaisBroadcast`) com nome + "quando usar" — a IA escolhe o canal na tool `enviarAviso`
   - valor/dia de cobrança/vencimento, `atenderJovens`, info institucional
4. Cadastrar responsáveis com `isChefe` marcado para os chefes.

### Descobrir o JID dos grupos

Adicione o número do bot aos grupos (chefia/pais). Envie uma mensagem qualquer no grupo e veja nos logs (`firebase functions:log`) o `remoteJid` (`...@g.us`) no payload MESSAGES_UPSERT.

## 9. CI/CD no GitHub

Secrets do repositório (Settings → Secrets → Actions):

| Secret | Conteúdo |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT_JSON` | JSON de uma service account com papéis *Firebase Admin* + *Cloud Functions Admin* (crie `github-actions@yagu-106` em IAM) |
| `VITE_FIREBASE_*` | Config do app web (Console → Configurações → App Web) |

Variable: `FIREBASE_PROJECT_ID` = `yagu-106`.

## 10. Teste de ponta a ponta

- [ ] Enviar "oi" de um número **não cadastrado** → resposta da persona curioso
- [ ] Enviar "quero inscrever meu filho" → aparece em Interessados + notificação no grupo da chefia
- [ ] Cadastrar responsável + inscrito → enviar "qual minha mensalidade?" → persona responsável
- [ ] No grupo da chefia, `!resumo` com telefone de chefe → comandos administrativos
- [ ] `firebase functions:log` para acompanhar
