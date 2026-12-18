import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { analyzeUnused } from '../src/analyzers/unused';

// A function called from within an event handler (on start / on timer / on message) must
// be marked as used. Previously the event-handler body usage tracker marked
// globals/enumValues/structs but NOT functions, so functions called only from event
// handlers were falsely reported as unused (UNU-002).
describe('function called from event handler is marked used (no UNU-002 false positive)', () => {
    it('marks a function called from on timer as used', () => {
        const src = `
void helper() { write("hi"); }
on timer t1 { helper(); }
`;
        const t = buildSymbolTable(tokenize(src));
        const helper = t.functions.find(f => f.name === 'helper');
        assert.ok(helper, 'helper must be detected');
        assert.ok((helper!.used ?? 0) > 0, 'helper called from on timer must be marked used');

        const unu = analyzeUnused(t).filter(d => d.rule === 'UNU-002' && /helper/.test(d.message));
        assert.strictEqual(unu.length, 0, `helper should not be flagged UNU-002: ${unu.map(d => d.message).join('; ')}`);
    });

    it('still flags a function that is genuinely never called', () => {
        const src = `
void deadFn() { write("never"); }
on timer t1 { write("tick"); }
`;
        const t = buildSymbolTable(tokenize(src));
        const unu = analyzeUnused(t).filter(d => d.rule === 'UNU-002' && /deadFn/.test(d.message));
        assert.strictEqual(unu.length, 1, 'deadFn should be flagged UNU-002');
    });
});
