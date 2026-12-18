import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { analyzeScope } from '../src/analyzers/scope';

// Regression guard: msTimer/timer/message are TYPES, not keywords.
// Previously the lexer classified them as TokenType.keyword (CAPL_KEYWORDS had them,
// checked before CAPL_TYPES), so buildSymbolTable's isType() skipped their variable
// declarations -> those vars never landed in the symbol table -> analyzeScope raised
// SCP-001 "undeclared variable" false positives (e.g. msTimer tWakeUpReply; in SimDut.can).
describe('timer/message variable declarations are captured (no SCP-001 false positive)', () => {
    it('msTimer/timer/message vars land in globals with correct type', () => {
        const src = `
variables
{
    msTimer t1;
    timer t2;
    message 0x100 m1;
    int n;
}
`;
        const t = buildSymbolTable(tokenize(src));
        const names = t.globals.map(g => g.name);
        assert.ok(names.includes('t1'), 'msTimer t1 must be captured');
        assert.ok(names.includes('t2'), 'timer t2 must be captured');
        assert.ok(names.includes('m1'), 'message m1 must be captured');
        assert.ok(names.includes('n'), 'int n must be captured');
        assert.strictEqual(t.globals.find(g => g.name === 't1')?.type, 'msTimer');
        assert.strictEqual(t.globals.find(g => g.name === 't2')?.type, 'timer');
        assert.ok(t.globals.find(g => g.name === 'm1')?.type?.startsWith('message'), 'm1 type should start with message');
    });

    it('message Channel.ID vars are captured (message CAN2.0x760 d0 - no SCP-001 false positive)', () => {
        // Real-world form from CANoe projects: `message <channel>.<id> <var>`.
        // Previously the lexer split CAN2.0x760 into ident/float/ident and parseType
        // only consumed one specifier token, so d0 was never declared -> SCP-001.
        const src = `
variables
{
    message CAN2.0x760 d0;
    message CAN1.EngineData d1;
    message 0x100 m1;
}
on message *
{
    d0.byte(0) = 1;
    d1.byte(0) = 1;
    m1.byte(0) = 1;
}
`;
        const toks = tokenize(src);
        const t = buildSymbolTable(toks);
        const names = t.globals.map(g => g.name);
        assert.ok(names.includes('d0'), 'message CAN2.0x760 d0 must be captured');
        assert.ok(names.includes('d1'), 'message CAN1.EngineData d1 must be captured');
        assert.ok(names.includes('m1'), 'message 0x100 m1 must still be captured');
        assert.strictEqual(t.globals.find(g => g.name === 'd0')?.type, 'message CAN2.0x760');
        assert.strictEqual(t.globals.find(g => g.name === 'd1')?.type, 'message CAN1.EngineData');

        // End-to-end: the scope analyzer must NOT flag d0/d1 as undeclared.
        const scp001 = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && /'d[01]'/.test(d.message));
        assert.strictEqual(scp001.length, 0, `d0/d1 should not be flagged SCP-001: ${scp001.map(d => d.message).join('; ')}`);
    });
});
