import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { analyzeScope } from '../src/analyzers/scope';

// Two real-world declaration forms that previously broke symbol capture -> SCP-001 false
// positives on real CANoe code (SimDiagECU.can / capl.can):
//   1. Array/struct initializers with commas: `byte buf[4092]={0x11, 78, ...};`
//      The skip-to-terminator stopped at the first comma inside `{...}`, derailing every
//      later declaration in the block.
//   2. const without an explicit type: `const cAccessModePhysical=1;` -- `const` is a
//      keyword, not a type, so the declaration was never parsed.
describe('array initializers and const declarations are captured', () => {
    it('a brace initializer with commas does not break subsequent declarations', () => {
        const src = `
variables
{
    byte buf[4]={1, 2, 3, 4};
    int gAfter;
    message CAN2.0x100 mAfter;
}
on message * { gAfter = 1; output(mAfter); }
`;
        const toks = tokenize(src);
        const t = buildSymbolTable(toks);
        const names = t.globals.map(g => g.name);
        assert.ok(names.includes('buf'), 'buf (array w/ initializer) must be captured');
        assert.ok(names.includes('gAfter'), 'declaration after the array must still be captured');
        assert.ok(names.includes('mAfter'), 'message declaration after the array must still be captured');

        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && /gAfter|mAfter/.test(d.message));
        assert.strictEqual(scp.length, 0, `unexpected SCP-001: ${scp.map(d => d.message).join('; ')}`);
    });

    it('captures `const name = value;` (no explicit type)', () => {
        const src = `
variables
{
    const cAccessModePhysical = 1;
    const cLimit = 100;
}
on message * { write("%d", cAccessModePhysical + cLimit); }
`;
        const toks = tokenize(src);
        const t = buildSymbolTable(toks);
        assert.ok(t.allNames.has('cAccessModePhysical'), 'const cAccessModePhysical must be captured');
        assert.ok(t.allNames.has('cLimit'), 'const cLimit must be captured');
        assert.strictEqual(t.globals.find(g => g.name === 'cAccessModePhysical')?.type, 'const');

        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && /cAccessModePhysical|cLimit/.test(d.message));
        assert.strictEqual(scp.length, 0, `unexpected SCP-001: ${scp.map(d => d.message).join('; ')}`);
    });

    it('captures `const type name = value;`', () => {
        const src = `
variables
{
    const int cMax = 255;
}
on start { write("%d", cMax); }
`;
        const t = buildSymbolTable(tokenize(src));
        assert.ok(t.allNames.has('cMax'), 'const int cMax must be captured');
        assert.strictEqual(t.globals.find(g => g.name === 'cMax')?.type, 'const int');
    });
});
