import { AppConfig, Persona } from '../../firestore';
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
  return builders[persona](ctx);
}

export { promptChefia, promptCurioso, promptJovem, promptResponsavel };
