import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

interface Snippet {
    prefix: string;
    body: string[];
    description: string;
    scope?: string;
}

describe('snippets', () => {
    // Resolve from cwd (not __dirname): this file type-strips cleanly and loads
    // as ESM under Node's native TS support, where __dirname is undefined.
    const snippetsPath = path.join(process.cwd(), 'snippets', 'capl.json');
    const snippets = JSON.parse(fs.readFileSync(snippetsPath, 'utf-8')) as Record<string, Snippet>;
    // The leading "//" key is a JSON-comment, not a snippet.
    delete (snippets as any)['//'];

    const entries = Object.entries(snippets);

    it('snippet set is non-empty', () => {
        assert.ok(entries.length > 0, 'no snippets defined');
    });

    it('every snippet has a non-empty prefix, body, and description', () => {
        const bad: string[] = [];
        for (const [key, s] of entries) {
            if (typeof s.prefix !== 'string' || s.prefix.trim() === '') bad.push(`${key}.prefix`);
            if (!Array.isArray(s.body) || s.body.length === 0) bad.push(`${key}.body`);
            if (typeof s.description !== 'string' || s.description.trim() === '') bad.push(`${key}.description`);
        }
        assert.deepStrictEqual(bad, [], `invalid snippets: ${bad.join(', ')}`);
    });

    it('every snippet is scoped to source.capl', () => {
        const bad = entries
            .filter(([, s]) => s.scope !== 'source.capl')
            .map(([key]) => `${key}.scope`);
        assert.deepStrictEqual(bad, [], `wrong/missing scope: ${bad.join(', ')}`);
    });

    it('no duplicate trigger prefixes', () => {
        const seen = new Set<string>();
        const dups: string[] = [];
        for (const [, s] of entries) {
            if (seen.has(s.prefix)) dups.push(s.prefix);
            seen.add(s.prefix);
        }
        assert.deepStrictEqual(dups, [], `duplicate prefixes: ${dups.join(', ')}`);
    });
});
