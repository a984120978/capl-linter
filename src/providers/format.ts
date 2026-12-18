import { RawHover, RawCompletion } from '../symbolIndex';

/** Render a RawHover as a markdown string body for the VSCode Hover. */
export function formatHoverBody(h: RawHover): string {
    const lines: string[] = [];
    const sig = h.signature ? `\`${h.signature}\`` : `\`${h.name}\``;
    lines.push(`(${h.kind}) ${sig}`);
    if (h.description) { lines.push(''); lines.push(h.description); }
    if (h.location) { lines.push(''); lines.push(`_at ${h.location}_`); }
    return lines.join('\n');
}

/** Short detail string for a CompletionItem. */
export function completionDetail(c: RawCompletion): string {
    if (c.kind === 'builtin') { return '(built-in)'; }
    return c.detail ?? c.kind;
}
