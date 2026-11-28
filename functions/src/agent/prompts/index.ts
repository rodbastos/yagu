import { AppConfig, Persona } from '../../firestore';
import { TIMEZONE } from '../../config';
import { promptChefia } from './chefia';
import { promptCurioso } from './curioso';
import { promptJovem } from './jovem';
import { promptResponsavel } from './responsavel';

const builders: Record<Persona, (ctx: PromptContext) => string> = {
  chefia: promptChefia,
  responsavel: promptResponsavel,
  jovem: promptJovem,
  curioso: promptCurioso,
};

export interface PromptContext {
  config: AppConfig;
  nomePessoa?: string;
  /** Linhas extras de contexto (ex.: inscritos do responsável). */
  extra?: string;
}

export function buildSystemPrompt(persona: Persona, ctx: PromptContext): string {
  const hoje = new Date().toLocaleDateString('pt-BR', {
    timeZone: TIMEZONE,
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return `${builders[persona](ctx)}\n\nData atual: ${hoje}.`;
}

export { promptChefia, promptCurioso, promptJovem, promptResponsavel };
