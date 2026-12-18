import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable, DeclKind } from '../src/symbolTable';

describe('struct members', () => {
    it('captures struct members as children', () => {
        const src = `
struct VehicleState {
    int speed;
    int rpm;
    byte braking;
};
`;
        const t = buildSymbolTable(tokenize(src));
        const s = t.structs.find(x => x.name === 'VehicleState');
        assert.ok(s, 'VehicleState struct should exist');
        const members = s!.children ?? [];
        assert.strictEqual(members.length, 3, 'expected 3 members');
        assert.deepStrictEqual(members.map(m => m.name), ['speed', 'rpm', 'braking']);
        assert.strictEqual(members[0].kind, DeclKind.member);
        assert.strictEqual(members[0].type, 'int');
        assert.strictEqual(members[2].type, 'byte');
    });

    it('captures struct members defined inside the variables section', () => {
        const src = `
variables {
    struct Point {
        int x;
        int y;
    };
    struct Point p;
}
`;
        const t = buildSymbolTable(tokenize(src));
        const s = t.structs.find(x => x.name === 'Point');
        assert.ok(s, 'Point struct should exist');
        const members = s!.children ?? [];
        assert.strictEqual(members.length, 2);
        assert.deepStrictEqual(members.map(m => m.name), ['x', 'y']);
    });
});
