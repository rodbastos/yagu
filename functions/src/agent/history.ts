import { ChatMessage, db, Timestamp } from '../firestore';

const MAX_HISTORY = 10;

/**
 * `sessaoId` é o telefone do remetente em DMs ou o Jid do grupo em grupos —
 * a sessão de grupo é compartilhada entre os chefes que falam com o bot nele.
 */
export async function loadHistory(sessaoId: string): Promise<ChatMessage[]> {
  const snap = await db
    .collection('sessoes_chat')
    .doc(sessaoId)
    .collection('mensagens')
    .orderBy('timestamp', 'desc')
    .limit(MAX_HISTORY)
    .get();
  return snap.docs.reverse().map((d) => d.data() as ChatMessage);
}

async function appendMessages(
  sessaoId: string,
  entries: { role: 'user' | 'model'; text: string; autor?: string }[],
): Promise<void> {
  const msgs = db.collection('sessoes_chat').doc(sessaoId).collection('mensagens');
  const batch = db.batch();
  const base = Date.now();
  entries.forEach((e, i) =>
    batch.set(msgs.doc(), {
      role: e.role,
      text: e.text,
      timestamp: Timestamp.fromMillis(base + i),
      ...(e.autor ? { autor: e.autor } : {}),
    }),
  );
  // Mantém apenas as últimas MAX_HISTORY mensagens.
  const old = await msgs.orderBy('timestamp', 'desc').offset(MAX_HISTORY).get();
  old.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

export function appendHistory(
  sessaoId: string,
  userText: string,
  modelText: string,
  autor?: string,
): Promise<void> {
  return appendMessages(sessaoId, [
    { role: 'user', text: userText, autor },
    { role: 'model', text: modelText },
  ]);
}

/**
 * Registra um envio proativo (cobrança, lembrete, convite, resposta fixa) no
 * histórico do destinatário — o modelo precisa saber que a mensagem já foi
 * enviada para não repeti-la nem agir como se ela não existisse.
 */
export function appendSent(sessaoId: string, text: string): Promise<void> {
  return appendMessages(sessaoId, [{ role: 'model', text }]);
}
