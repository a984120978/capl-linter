import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { analyzeScope } from '../src/analyzers/scope';

// CAPL allows function definitions without an explicit return type:
//   clearDTC() { ... }   // defaults to void/int
// Previously the function detector required `<type> funcname (` and missed the typeless
// form, so the function was never registered and its body was never parsed for locals ->
// local variables (e.g. a `message` decl inside) raised SCP-001 false positives.
describe('typeless function definitions', () => {
    it('detects funcname() { ... } without a return type and captures its locals', () => {
        const src = `
clearDTC()
{
    message CAN2.0x754 clearMsg;
    clearMsg.byte(0) = 4;
    output(clearMsg);
}
on timer send_clear_dtc_timer
{
    clearDTC();
}
`;
        const toks = tokenize(src);
        const t = buildSymbolTable(toks);

        // The typeless function is registered...
        assert.ok(t.functions.some(f => f.name === 'clearDTC'), 'clearDTC must be detected as a function');
        assert.strictEqual(t.functions.find(f => f.name === 'clearDTC')?.type, 'void');

        // ...so its local message variable is captured...
        assert.ok(t.allNames.has('clearMsg'), 'local clearMsg must be in allNames');

        // ...and not flagged as undeclared.
        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && /'clearMsg'|'clearDTC'/.test(d.message));
        assert.strictEqual(scp.length, 0, `unexpected SCP-001: ${scp.map(d => d.message).join('; ')}`);
    });

    it('does not mistake a function call for a definition', () => {
        // `bar();` has no '{' after the close paren -> not a definition.
        const src = `
void foo() { bar(); }
`;
        const toks = tokenize(src);
        const t = buildSymbolTable(toks);
        const fns = t.functions.map(f => f.name);
        assert.ok(fns.includes('foo'), 'foo must be detected');
        assert.ok(!fns.includes('bar'), 'bar is a call, not a definition');
    });
});
