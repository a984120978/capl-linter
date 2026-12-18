import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { analyzeUnused } from '../src/analyzers/unused';

// MainTest() is the CAPL Test Module entry point (called implicitly by CANoe).
// It must NOT be flagged UNU-002, but ordinary unused functions still must be.
describe('MainTest (CAPL Test Module entry) not flagged UNU-002', () => {
    it('MainTest defined but not called -> no UNU-002', () => {
        const src = `
void MainTest()
{
    write("entry");
}
`;
        const t = buildSymbolTable(tokenize(src));
        const diags = analyzeUnused(t).filter(d => d.rule === 'UNU-002');
        assert.strictEqual(diags.length, 0, 'MainTest must not be flagged UNU-002');
    });

    it('an ordinary unused function is still flagged (detection not disabled)', () => {
        const src = `
void foo()
{
    write("x");
}
`;
        const t = buildSymbolTable(tokenize(src));
        const diags = analyzeUnused(t).filter(d => d.rule === 'UNU-002');
        assert.strictEqual(diags.length, 1, 'foo must still be flagged UNU-002');
        assert.ok(diags[0].message.includes('foo'));
    });
});
