import {
  findInscritoByTelefone,
  findResponsavelByTelefone,
  Inscrito,
  Persona,
  Responsavel,
} from '../firestore';

export interface PersonaContext {
  persona: Persona;
  /** Preenche quando persona é responsavel ou chefia. */
  responsavel?: (Responsavel & { id: string }) | null;
  /** Preenche quando persona é jovem. */
  inscrito?: (Inscrito & { id: string }) | null;
  /** Nome de exibição vindo do WhatsApp (pushName) — útil para curiosos. */
  pushName?: string;
}

/**
 * Regra pura de precedência: chefia > responsavel > jovem > curioso.
 * Exportada separada do acesso ao banco para testes unitários.
 */
export function choosePersona(input: {
  responsavel: (Responsavel & { id: string }) | null;
  inscrito: (Inscrito & { id: string }) | null;
  atenderJovens: boolean;
}): Persona {
  if (input.responsavel?.isChefe) return 'chefia';
  if (input.responsavel) return 'responsavel';
  if (input.inscrito && input.atenderJovens) return 'jovem';
  return 'curioso';
}

/**
 * Resolve a persona pelo telefone do remetente consultando o Firestore.
 */
export async function resolvePersona(
  telefone: string,
  atenderJovens: boolean,
  pushName?: string,
): Promise<PersonaContext> {
  const responsavel = await findResponsavelByTelefone(telefone);
  const inscrito = responsavel ? null : await findInscritoByTelefone(telefone);
  const persona = choosePersona({ responsavel, inscrito, atenderJovens });
  return { persona, responsavel, inscrito, pushName };
}
