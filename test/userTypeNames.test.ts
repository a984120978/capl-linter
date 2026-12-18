import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { analyzeScope } from '../src/analyzers/scope';
import { analyzeUnused } from '../src/analyzers/unused';

// User-defined struct/enum names must be recognized as types when used to declare
// variables (`DoorInfo gDoors[4];`) or as parameter types (`int f(DoorId which)`).
// Previously only the `struct`/`enum` keywords and built-in types were recognized, so a
// struct-typed variable was never captured (SCP-001 on every use) and the struct/enum type
// name was falsely reported as unused (UNU-004/UNU-005).
describe('user-defined struct/enum names are recognized as types', () => {
    const src = `
variables
{
    enum DoorId { FrontLeft, FrontRight };
    struct DoorInfo { byte id; byte locked; };
    DoorInfo gDoors[2];
}
int lockDoor(DoorId which, int force)
{
    gDoors[which].locked = 1;
    return force;
}
on start { lockDoor(FrontLeft, 0); }
`;

    it('captures a struct-typed variable and resolves its uses (no SCP-001)', () => {
        const toks = tokenize(src);
        const t = buildSymbolTable(toks);
        assert.ok(t.globals.some(g => g.name === 'gDoors'), 'DoorInfo gDoors[2] must be captured');
        assert.strictEqual(t.globals.find(g => g.name === 'gDoors')?.type, 'DoorInfo');

        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && /gDoors|which/.test(d.message));
        assert.strictEqual(scp.length, 0, `unexpected SCP-001: ${scp.map(d => d.message).join('; ')}`);
    });

    it('does not flag a struct/enum as unused when used only as a type', () => {
        const t = buildSymbolTable(tokenize(src));
        const unu = analyzeUnused(t).filter(d => (d.rule === 'UNU-004' || d.rule === 'UNU-005') &&
            /DoorInfo|DoorId/.test(d.message));
        assert.strictEqual(unu.length, 0, `DoorInfo/DoorId should not be flagged unused: ${unu.map(d => d.message).join('; ')}`);
    });
});
