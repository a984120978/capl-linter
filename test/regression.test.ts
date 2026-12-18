import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { resolveIncludes } from '../src/includeResolver';
import { analyzeSyntax } from '../src/analyzers/syntax';
import { analyzeTypes } from '../src/analyzers/type';
import { analyzeUnused } from '../src/analyzers/unused';
import { analyzeScope } from '../src/analyzers/scope';
import { analyzeControlFlow } from '../src/analyzers/controlFlow';
import { analyzeCAPL } from '../src/analyzers/capl';

async function runAll(filePath: string) {
    const source = fs.readFileSync(filePath, 'utf-8');
    const tokens = tokenize(source);
    const table = buildSymbolTable(tokens);
    await resolveIncludes(table, path.dirname(filePath));
    return [
        ...analyzeSyntax(tokens, source),
        ...analyzeTypes(tokens, table),
        ...analyzeUnused(table),
        ...analyzeScope(tokens, table),
        ...analyzeControlFlow(tokens, table, source),
        ...analyzeCAPL(tokens, table)
    ];
}

describe('diagnostic regression', () => {
    it('test.can = 5 errors / 26 warnings / 2 info (timer/message vars now captured)', async () => {
        const diags = await runAll(path.join(__dirname, '..', 'test', 'fixtures', 'test.can'));
        const e = diags.filter(d => d.severity === 'error').length;
        const w = diags.filter(d => d.severity === 'warning').length;
        const i = diags.filter(d => d.severity === 'info').length;
        assert.strictEqual(e, 5, `errors: ${e}`);
        assert.strictEqual(w, 26, `warnings: ${w}`);
        assert.strictEqual(i, 2, `info: ${i}`);
        assert.strictEqual(diags.length, 33, `total: ${diags.length}`);
    });

    it('include.can = 0/1/0/1', async () => {
        const diags = await runAll(path.join(__dirname, '..', 'test', 'fixtures', 'include.can'));
        assert.strictEqual(diags.filter(d => d.severity === 'error').length, 0);
        assert.strictEqual(diags.filter(d => d.severity === 'warning').length, 1);
        assert.strictEqual(diags.filter(d => d.severity === 'info').length, 0);
        assert.strictEqual(diags.length, 1);
    });
});
