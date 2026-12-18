import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';

// Extra CAPL types borrowed from the official Vector grammar:
// intrinsic classes, sysvar types, db object types, short/hex/raw.
// All must be recognized as TYPES so their variable declarations are captured
// (otherwise SCP-001 false positives on File f; dbMsg m; sysvarInt v; short s;).
describe('extra CAPL types (intrinsic/sysvar/db/short) are captured', () => {
    it('File/dbMsg/sysvarInt/short/raw/TcpSocket vars land in globals', () => {
        const src = `
variables
{
    File f;
    dbMsg m;
    sysvarInt v;
    short s;
    raw r;
    TcpSocket sock;
}
`;
        const t = buildSymbolTable(tokenize(src));
        const names = t.globals.map(g => g.name);
        for (const n of ['f', 'm', 'v', 's', 'r', 'sock']) {
            assert.ok(names.includes(n), `${n} must be captured as a variable`);
        }
        assert.strictEqual(t.globals.find(g => g.name === 'f')?.type, 'File');
        assert.strictEqual(t.globals.find(g => g.name === 'm')?.type, 'dbMsg');
        assert.strictEqual(t.globals.find(g => g.name === 's')?.type, 'short');
    });
});
