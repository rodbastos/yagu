import { genkit } from 'genkit';
import { googleAI } from '@genkit-ai/google-genai';

/**
 * Instância única do Genkit.
 * A GEMINI_API_KEY (Secret Manager) é lida automaticamente pelo plugin
 * via variável de ambiente injetada nas functions que declaram o secret.
 */
export const ai = genkit({
  plugins: [googleAI()],
});

export const geminiFlash = googleAI.model('gemini-2.5-flash');
