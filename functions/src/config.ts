import { defineSecret, defineString } from 'firebase-functions/params';

/** Região de deploy de todas as functions e da fila de tasks. */
export const REGION = 'southamerica-east1';

/** Timezone usado em todos os agendamentos e na formatação de datas. */
export const TIMEZONE = 'America/Sao_Paulo';

// --- Secrets (Google Cloud Secret Manager) ---
// Criar com: firebase functions:secrets:set NOME
export const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
export const EVOLUTION_API_KEY = defineSecret('EVOLUTION_API_KEY');
export const EVOLUTION_BASE_URL = defineSecret('EVOLUTION_BASE_URL');
export const WEBHOOK_SECRET = defineSecret('WEBHOOK_SECRET');

// --- Parâmetros não-sensíveis (firebase functions:params ou .env.<project>) ---
export const EVOLUTION_INSTANCE = defineString('EVOLUTION_INSTANCE', {
  default: 'yagu',
  description: 'Nome da instância na Evolution API',
});

export const SECRETS = [GEMINI_API_KEY, EVOLUTION_API_KEY, EVOLUTION_BASE_URL, WEBHOOK_SECRET];
