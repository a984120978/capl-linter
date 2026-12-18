import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { analyzeScope } from '../src/analyzers/scope';

// Regression guard: `message <id> <var>` declared inside a function/event body
// (NOT in the variables{} block) must be captured as a local — otherwise
// analyzeScope raises SCP-001 "undeclared variable" on its usage.
// Root cause: the local-decl matcher required `type <identifier>` directly,
// but `message 0x100 m` has an ID token (0x100) between the type and the var name.
describe('message local declaration in function/event body (no SCP-001 false positive)', () => {
    it('message 0x100 m in on-start body is captured and not flagged SCP-001', () => {
        const src = `
on start
{
    message 0x100 m;
    m.dlc = 8;
    output(m);
}
`;
        const toks = tokenize(src);
        const table = buildSymbolTable(toks);
        assert.ok(table.allNames.has('m'), 'message local var m must be in allNames');
        // SCP-001 must NOT flag m
        const diags = analyzeScope(toks, table).filter(d => d.rule === 'SCP-001' && d.message.includes("'m'"));
        assert.strictEqual(diags.length, 0, 'm must not be flagged SCP-001');
    });

    it('message EngineData m (symbolic id) in a function body is captured', () => {
        const src = `
void f()
{
    message EngineData m;
    output(m);
}
`;
        const toks = tokenize(src);
        const table = buildSymbolTable(toks);
        assert.ok(table.allNames.has('m'), 'message local var m (symbolic id) must be in allNames');
    });
});
