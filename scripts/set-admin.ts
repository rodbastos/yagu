/**
 * set-admin.ts — concede o custom claim `admin: true` a um usuário do Firebase Auth.
 *
 * Uso:
 *   GOOGLE_APPLICATION_CREDENTIALS=caminho/para/service-account.json \
 *   npx tsx scripts/set-admin.ts usuario@email.com
 *
 * Ou com Application Default Credentials (gcloud auth application-default login):
 *   GOOGLE_CLOUD_PROJECT=yagu-106 npx tsx scripts/set-admin.ts usuario@email.com
 */
import { cert, initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { readFileSync } from 'node:fs';

const email = process.argv[2];
if (!email) {
  console.error('Uso: npx tsx scripts/set-admin.ts <email>');
  process.exit(1);
}

if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  const key = JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
  initializeApp({ credential: cert(key) });
} else {
  initializeApp({ credential: applicationDefault(), projectId: process.env.GOOGLE_CLOUD_PROJECT });
}

const user = await getAuth().getUserByEmail(email);
await getAuth().setCustomUserClaims(user.uid, { ...(user.customClaims ?? {}), admin: true });
console.log(`✔ Claim admin=true concedido a ${email} (uid ${user.uid}).`);
console.log('  O usuário precisa sair e entrar de novo no painel para o token atualizar.');
