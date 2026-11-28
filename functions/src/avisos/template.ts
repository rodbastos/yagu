function lookup(ctx: Record<string, unknown>, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), ctx);
}

const SECTION_RE = /\{\{#\s*([\w.]+)\s*\}\}([\s\S]*?)\{\{\/\s*\1\s*\}\}/;

/**
 * Renderiza um template com placeholders `{{chave}}` / `{{objeto.campo}}`
 * (dot-path) e seções condicionais `{{#chave}}...{{/chave}}` — o conteúdo da
 * seção só entra se o valor for truthy (útil para linhas opcionais, ex.:
 * `{{#evento.local}}\nLocal: {{evento.local}}{{/evento.local}}`).
 * Chave ausente ou null renderiza vazio. Seções aninhadas com o mesmo nome
 * não são suportadas.
 */
export function renderTemplate(template: string, ctx: Record<string, unknown>): string {
  let out = template;
  let m: RegExpExecArray | null;
  while ((m = SECTION_RE.exec(out))) {
    const inner = lookup(ctx, m[1]) ? renderTemplate(m[2], ctx) : '';
    out = out.slice(0, m.index) + inner + out.slice(m.index + m[0].length);
  }
  return out.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_match, path: string) => {
    const valor = lookup(ctx, path);
    return valor == null ? '' : String(valor);
  });
}
