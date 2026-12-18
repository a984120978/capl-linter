import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { resolveIncludes } from '../src/includeResolver';

// When a .cin is open with unsaved edits, the including .can must see the LIVE text, not
// the stale on-disk version. resolveIncludes accepts a `fileReader` so the extension can
// pass in the open editor's text; this test locks that behavior in.
describe('resolveIncludes fileReader (live .cin text)', () => {
    const fixtures = path.join(__dirname, '..', 'test', 'fixtures');

    it('uses fileReader text instead of disk when provided', async () => {
        const tmp = path.join(fixtures, 'tmp_live.cin');
        fs.writeFileSync(tmp, 'variables { int onDiskOnly; }\n', 'utf-8');
        try {
            const canSrc = 'includes\n{\n    #include "tmp_live.cin"\n}\n';
            const tbl = buildSymbolTable(tokenize(canSrc));
            // fileReader simulates an unsaved edit with a DIFFERENT symbol
            await resolveIncludes(tbl, fixtures, {
                fileReader: async () => 'variables { int liveOnly; }\n'
            });
            assert.ok(tbl.includedSymbols.has('liveOnly'), 'live (fileReader) symbol must be seen');
            assert.ok(!tbl.includedSymbols.has('onDiskOnly'), 'disk symbol must NOT be seen when fileReader supplies text');
        } finally {
            fs.unlinkSync(tmp);
        }
    });

    it('falls back to disk when fileReader returns null', async () => {
        const tmp = path.join(fixtures, 'tmp_disk.cin');
        fs.writeFileSync(tmp, 'variables { int onDiskOnly; }\n', 'utf-8');
        try {
            const canSrc = 'includes\n{\n    #include "tmp_disk.cin"\n}\n';
            const tbl = buildSymbolTable(tokenize(canSrc));
            await resolveIncludes(tbl, fixtures, { fileReader: async () => null });
            assert.ok(tbl.includedSymbols.has('onDiskOnly'), 'disk symbol must be seen when fileReader returns null');
        } finally {
            fs.unlinkSync(tmp);
        }
    });
});
