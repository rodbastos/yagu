import { z } from 'genkit';
import { ai, geminiFlash } from '../agent/genkit';
import { db, Mensalidade, Timestamp } from '../firestore';

/**
 * Resultado da leitura multimodal de um comprovante (foto ou PDF).
 */
export const ComprovanteSchema = z.object({
  isComprovante: z
    .boolean()
    .describe('true se a imagem/documento é um comprovante de pagamento Pix/transferência'),
  valor: z.number().optional().describe('Valor pago em reais, ex.: 85.00'),
  dataPagamento: z.string().optional().describe('Data do pagamento em ISO AAAA-MM-DD'),
  recebedor: z.string().optional().describe('Nome do recebedor/favorecido'),
  e2eId: z.string().optional().describe('ID da transação Pix (end-to-end ID, começa com "E")'),
});

export type ComprovanteExtraido = z.infer<typeof ComprovanteSchema>;

/**
 * Envia a imagem/PDF ao Gemini e extrai os dados do comprovante.
 */
export async function analisarComprovante(
  base64: string,
  mimeType: string,
): Promise<ComprovanteExtraido> {
  const response = await ai.generate({
    model: geminiFlash,
    prompt: [
      {
        text: 'Analise este documento. Se for um comprovante de pagamento (Pix, transferência, TED), extraia valor, data, nome do recebedor e o ID da transação (E2E/end-to-end). Se não for comprovante, responda isComprovante=false.',
      },
      { media: { contentType: mimeType, url: `data:${mimeType};base64,${base64}` } },
    ],
    output: { schema: ComprovanteSchema },
  });
  return (
    response.output ?? {
      isComprovante: false,
    }
  );
}

/**
 * Decide, de forma pura e determinística, se o comprovante extraído
 * dá baixa em alguma mensalidade pendente do responsável.
 * Retorna a mensalidade correspondente ou null.
 */
export function matchComprovante(
  extraido: ComprovanteExtraido,
  pendentes: (Mensalidade & { id: string })[],
): (Mensalidade & { id: string }) | null {
  if (!extraido.isComprovante || extraido.valor == null || extraido.valor <= 0) {
    return null;
  }
  // Prioriza valor igual; em empate, a mais antiga.
  const candidatas = pendentes
    .filter((m) => Math.abs(m.valor - extraido.valor!) < 0.01)
    .sort((a, b) => a.competencia.localeCompare(b.competencia));
  return candidatas[0] ?? null;
}

export async function mensalidadesEmAberto(
  responsavelId: string,
): Promise<(Mensalidade & { id: string })[]> {
  const snap = await db
    .collection('mensalidades')
    .where('responsavelId', '==', responsavelId)
    .where('status', 'in', ['PENDENTE', 'ATRASADO'])
    .get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Mensalidade) }));
}

/**
 * Dá baixa na mensalidade correspondente ao comprovante.
 * Retorna o doc baixado ou null quando não há match — nesse caso o fluxo
 * deve avisar a chefia para conferência manual.
 */
export async function darBaixaPorComprovante(
  responsavelId: string,
  extraido: ComprovanteExtraido,
): Promise<(Mensalidade & { id: string }) | null> {
  const pendentes = await mensalidadesEmAberto(responsavelId);
  const match = matchComprovante(extraido, pendentes);
  if (!match) return null;
  await db.collection('mensalidades').doc(match.id).update({
    status: 'PAGO',
    pagoEm: Timestamp.now(),
    comprovanteE2E: extraido.e2eId ?? null,
  });
  return { ...match, status: 'PAGO' };
}
