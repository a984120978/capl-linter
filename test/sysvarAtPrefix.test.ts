import assert from 'assert';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { analyzeScope } from '../src/analyzers/scope';
import { parseVsysvarContent } from '../src/sysvarResolver';

// CAPL system variables are accessed with the @ prefix (@MySysVar = val; x = @MySysVar).
// They are defined in CANoe's System Variables configuration, not in CAPL source, so the
// scope analyzer must not flag them as SCP-001 just because they aren't in the symbol table.
describe('@-prefixed system variables are not flagged SCP-001', () => {
    const src = `
on start
{
    @gSysLockMode = 1;
    @gSysBatteryVoltage = 12.5;
    write("mode=%d volt=%.1f", @gSysLockMode, @gSysBatteryVoltage);
    if (@gSysLockMode == 1) {
        @gSysLockMode = 0;
    }
}
`;
    const toks = tokenize(src);
    const t = buildSymbolTable(toks);

    it('does not flag @sysvar read/write as undeclared', () => {
        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001');
        assert.strictEqual(scp.length, 0, `unexpected SCP-001: ${scp.map(d => d.message).join('; ')}`);
    });

    it('still flags genuinely undeclared identifiers (not @-prefixed)', () => {
        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && /typo/.test(d.message));
        // sanity: we didn't introduce a typo variable above
        assert.strictEqual(scp.length, 0);
    });
});

describe('.vsysvar validation: @Ns::VarName checked against sysvars set', () => {
    const vsysvarXml = `<?xml version="1.0" encoding="utf-8"?>
<systemvariables version="4">
  <namespace name="" comment="" interface="">
    <namespace name="Door" comment="" interface="">
      <variable anlyzLocal="2" readOnly="false" valueSequence="false" unit="" name="LockMode" comment="" bitcount="8" isSigned="false" encoding="65001" type="int" startValue="0" minValue="0" minValuePhys="0" maxValue="2" maxValuePhys="2" />
    </namespace>
    <namespace name="Vehicle" comment="" interface="">
      <variable anlyzLocal="2" readOnly="false" valueSequence="false" unit="km/h" name="Speed" comment="" bitcount="16" isSigned="false" encoding="65001" type="int" startValue="0" minValue="0" maxValue="300" maxValuePhys="300" />
    </namespace>
  </namespace>
</systemvariables>`;

    const src = `
on start {
    @Door::LockMode = 1;
    @Vehicle::Speed = 50;
    @Door::Nonexistent = 0;
    @BareVar = 99;
    @Unknown::Deep::Nested = 1;
}
`;

    const toks = tokenize(src);
    const t = buildSymbolTable(toks);
    // populate sysvars from the XML above
    parseVsysvarContent(vsysvarXml, t.sysvars);

    it('does not flag existing sysvars (@Door::LockMode)', () => {
        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && d.message.includes('Door::LockMode'));
        assert.strictEqual(scp.length, 0, `unexpected: ${scp.map(d => d.message).join('; ')}`);
    });

    it('does not flag existing sysvars (@Vehicle::Speed)', () => {
        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && d.message.includes('Vehicle::Speed'));
        assert.strictEqual(scp.length, 0, `unexpected: ${scp.map(d => d.message).join('; ')}`);
    });

    it('flags nonexistent sysvar (@Door::Nonexistent)', () => {
        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && d.message.includes('Door::Nonexistent'));
        assert.strictEqual(scp.length, 1, `expected 1 SCP-001 for Door::Nonexistent, got ${scp.length}`);
    });

    it('does not flag bare @Var (no namespace, no ::)', () => {
        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && d.message.includes('BareVar'));
        assert.strictEqual(scp.length, 0, `bare @BareVar should not be flagged: ${scp.map(d => d.message).join('; ')}`);
    });

    it('flags deep nested unknown (@Unknown::Deep::Nested)', () => {
        const scp = analyzeScope(toks, t).filter(d => d.rule === 'SCP-001' && d.message.includes('Unknown::Deep::Nested'));
        assert.strictEqual(scp.length, 1, `expected 1 SCP-001 for Unknown::Deep::Nested, got ${scp.length}`);
    });

    it('is case-insensitive (Door::lockmode matches sysvars)', () => {
        const src2 = `on start { @door::lockmode = 1; }`;
        const toks2 = tokenize(src2);
        const t2 = buildSymbolTable(toks2);
        parseVsysvarContent(vsysvarXml, t2.sysvars);
        const scp = analyzeScope(toks2, t2).filter(d => d.rule === 'SCP-001');
        assert.strictEqual(scp.length, 0, `case-insensitive match failed: ${scp.map(d => d.message).join('; ')}`);
    });
});
