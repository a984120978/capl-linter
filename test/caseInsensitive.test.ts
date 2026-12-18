import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { analyzeScope } from '../src/analyzers/scope';

// CAPL is case-insensitive for keywords/types/events/directives (on/On/ON, message/Message,
// #INCLUDE, etc.). Real-world code mixes cases freely. The lexer must recognize all casings
// and normalize the token value to lowercase so downstream comparisons work unchanged.
describe('case-insensitive keywords/types/events (CAPL is case-insensitive)', () => {
    it('recognizes On/Message/Variables in any case and normalizes to lowercase', () => {
        const src = `
VARIABLES
{
    Message CAN2.0x91 yawMsg;
    INT counter;
}
On Timer send_0x91_timer
{
    yawMsg.byte(0) = 1;
    counter = 0;
}
`;
        const toks = tokenize(src);
        const t = buildSymbolTable(toks);

        // Globals captured regardless of keyword casing
        const names = t.globals.map(g => g.name);
        assert.ok(names.includes('yawMsg'), 'Message CAN2.0x91 yawMsg must be captured (uppercase Message)');
        assert.ok(names.includes('counter'), 'INT counter must be captured (uppercase INT)');

        // Type value normalized to lowercase so downstream `=== 'message'` still matches
        assert.strictEqual(t.globals.find(g => g.name === 'yawMsg')?.type, 'message CAN2.0x91');
        assert.strictEqual(t.globals.find(g => g.name === 'counter')?.type, 'int');

        // The On Timer handler was recognized as an event (not treated as a stray identifier)
        assert.ok(t.events.length >= 1, `expected an event handler, got ${t.events.length}`);

        // End-to-end: no SCP-001 false positives on yawMsg/counter
        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && /'yawMsg'|'counter'/.test(d.message));
        assert.strictEqual(scp.length, 0, `unexpected SCP-001: ${scp.map(d => d.message).join('; ')}`);
    });

    it('recognizes #INCLUDE directive case-insensitively', () => {
        const toks = tokenize('#INCLUDE "types.cin"\n');
        const dir = toks.find(t => t.type === ('directive' as any) || t.value === 'include');
        assert.ok(dir, 'expected a directive token');
        assert.strictEqual(dir.value, 'include', '#INCLUDE must normalize to lowercase "include"');
    });
});
