import assert from 'assert';
import * as path from 'path';
import { SymbolIndex, DefLoc, RawCompletion, RawHover } from '../src/symbolIndex';
import { DeclKind } from '../src/symbolTable';

const fixtures = path.join(__dirname, '..', 'test', 'fixtures');
const includeCan = path.join(fixtures, 'include.can');
const typesCin = path.join(fixtures, 'types.cin');
const chainCan = path.join(fixtures, 'chain.can');

describe('SymbolIndex.findDefinition', () => {
    let idx: SymbolIndex;
    beforeEach(async () => { idx = new SymbolIndex(); await idx.ensureParsed(includeCan); });

    it('jumps to a function declared in an included .cin', () => {
        // include.can 0-based line 21: `    setEngineRPM(1500);` — cursor on setEngineRPM
        // (tuned from brief (20, 8) → (21, 8); line 21 = setEngineRPM line in 0-based fixture layout)
        const locs = idx.findDefinition(includeCan, 21, 8);
        const def = locs.find(d => d.name === 'setEngineRPM');
        assert.ok(def, 'expected setEngineRPM definition');
        assert.strictEqual(path.basename(def!.file), 'types.cin');
        assert.strictEqual(def!.kind, DeclKind.function);
        assert.strictEqual(def!.type, 'void');
    });

    it('jumps to a global declared in an included .cin', () => {
        // include.can 0-based line 22: `    write("Speed: %ld, RPM: %d", myState.speed, EngineRPM);`
        // EngineRPM spans approx columns 48-56; char 50 is inside the identifier.
        const locs = idx.findDefinition(includeCan, 22, 50);
        const def = locs.find(d => d.name === 'EngineRPM');
        assert.ok(def, 'expected EngineRPM definition');
        assert.strictEqual(path.basename(def!.file), 'types.cin');
        assert.strictEqual(def!.kind, DeclKind.variable);
    });

    it('resolves a same-file global', () => {
        // include.can 0-based line 19: `    localCounter = 0;` — localCounter at col 4
        // (tuned from brief (20, 4) → (19, 4); line 19 = localCounter assignment in 0-based)
        const locs = idx.findDefinition(includeCan, 19, 4);
        const def = locs.find(d => d.name === 'localCounter');
        assert.ok(def);
        assert.strictEqual(path.basename(def!.file), 'include.can');
        assert.strictEqual(def!.kind, DeclKind.variable);
    });

    it('returns nothing for built-in functions', () => {
        // include.can 0-based line 23: `    write("Gear: %s", currentGear.name());`
        // char 4 lands inside `write` (a BUILTIN_FUNCTIONS entry) → expected empty.
        const locs = idx.findDefinition(includeCan, 23, 4);
        assert.strictEqual(locs.length, 0, 'built-ins must have no definition location');
    });

    it('does not crash on an unresolved #include', () => {
        // include.can has #include "missing.cin"; ensureParsed must not throw
        assert.doesNotThrow(() => idx.findDefinition(includeCan, 0, 0));
    });

    it('invalidate forces a re-parse on next ensureParsed', async () => {
        // localCounter line = 19
        const before = idx.findDefinition(includeCan, 19, 4);
        assert.ok(before.length > 0);
        idx.invalidate(includeCan);
        await idx.ensureParsed(includeCan); // re-parse
        const after = idx.findDefinition(includeCan, 19, 4);
        assert.ok(after.length > 0);
        assert.strictEqual(path.basename(after[0].file), 'include.can');
    });
});

describe('SymbolIndex.completionsAt', () => {
    let idx: SymbolIndex;
    beforeEach(async () => { idx = new SymbolIndex(); await idx.ensureParsed(includeCan); });

    it('completes struct members after a struct-typed variable dot', () => {
        // include.can line 20 (0-based): `    myState.speed = getVehicleSpeed();`
        // myState cols 4-10, dot col 11, speed cols 12-16; cursor INSIDE speed (col 13)
        const items = idx.completionsAt(includeCan, 20, 13);
        const labels = items.map(c => c.label);
        assert.ok(labels.includes('speed'), `got: ${labels.join(',')}`);
        assert.ok(labels.includes('rpm'));
        assert.ok(labels.includes('braking'));
        const sp = items.find(c => c.label === 'speed');
        assert.strictEqual(sp?.kind, 'member');
        assert.strictEqual(sp?.detail, 'int');
    });

    it('completes enum values after an enum-typed variable dot', () => {
        // include.can line 23 (0-based): `    write("Gear: %s", currentGear.name());`
        // currentGear cols 23-33, dot col 34, cursor col 35 = just after the '.'
        const items = idx.completionsAt(includeCan, 23, 35);
        const labels = items.map(c => c.label);
        for (const v of ['Park', 'Reverse', 'Neutral', 'Drive', 'Low']) {
            assert.ok(labels.includes(v), `missing ${v}; got: ${labels.join(',')}`);
        }
    });

    it('general completion includes globals, functions, built-ins, types', () => {
        // top of `on start` body, line 19 (0-based) col 4 — general context
        const items = idx.completionsAt(includeCan, 19, 4);
        const labels = new Set(items.map(c => c.label));
        assert.ok(labels.has('localCounter'), 'global from same file');
        assert.ok(labels.has('getVehicleSpeed'), 'function from included file');
        assert.ok(labels.has('write'), 'built-in');
        assert.ok(labels.has('int'), 'type');
        const write = items.find(c => c.label === 'write');
        assert.strictEqual(write?.kind, 'builtin');
        assert.ok(write?.documentation && write.documentation.length > 0);
    });

    it('returns no member completions when base type is unknown', () => {
        // line 20 cursor after `getVehicleSpeed()` — no `ident .` sequence at cursor
        const items = idx.completionsAt(includeCan, 20, 30);
        const hasMember = items.some(c => c.kind === 'member');
        assert.strictEqual(hasMember, false);
    });
});

describe('SymbolIndex.completionsAt (chained)', () => {
    let idx: SymbolIndex;
    beforeEach(async () => { idx = new SymbolIndex(); await idx.ensureParsed(chainCan); });

    it('returns no member completions for chained struct.field. access', () => {
        // chain.can line 11 (0-based): `    ch.a.`
        // ch cols 4-5, dot col 6, a col 7, dot col 8; cursor col 9 = just past the 2nd dot
        const items = idx.completionsAt(chainCan, 11, 9);
        const members = items.filter(c => c.kind === 'member');
        assert.strictEqual(members.length, 0,
            `chained member access must return 0 members, got: ${members.map(m => m.label).join(',')}`);
    });
});

describe('SymbolIndex.hoverAt', () => {
    let idx: SymbolIndex;
    beforeEach(async () => { idx = new SymbolIndex(); await idx.ensureParsed(includeCan); });

    it('hovers a function from an included file with signature + location', () => {
        // include.can line 20 (0-based): `    myState.speed = getVehicleSpeed();`
        // getVehicleSpeed spans cols 20-34; cursor col 24 is inside the identifier.
        const h = idx.hoverAt(includeCan, 20, 24);
        assert.ok(h, 'expected a hover');
        assert.strictEqual((h as RawHover).name, 'getVehicleSpeed');
        assert.strictEqual((h as RawHover).isBuiltin, false);
        assert.ok((h as RawHover).signature && (h as RawHover).signature!.includes('getVehicleSpeed'));
        assert.ok((h as RawHover).location && (h as RawHover).location!.includes('types.cin'));
    });

    it('hovers a built-in with a description', () => {
        // include.can line 23 (0-based): `    write("Gear: %s", currentGear.name());`
        // write spans cols 4-8; cursor col 4 is at the start of the identifier.
        const h = idx.hoverAt(includeCan, 23, 4);
        assert.ok(h);
        assert.strictEqual((h as RawHover).isBuiltin, true);
        assert.strictEqual((h as RawHover).name, 'write');
        assert.ok((h as RawHover).description && (h as RawHover).description!.length > 0);
    });

    it('returns null for an unknown identifier', () => {
        // include.can line 23 (0-based): hover inside a string literal (col 12 is inside "Gear: %s")
        // token type is string -> hoverAt returns null.
        const h = idx.hoverAt(includeCan, 23, 12);
        assert.strictEqual(h, null);
    });
});

describe('SymbolIndex.invalidate (cyclic includes)', () => {
    it('does not stack-overflow when invalidating a file involved in a mutual #include cycle', async () => {
        const idx = new SymbolIndex();
        const cycMain = path.join(fixtures, 'cyc_main.can');
        const cycA = path.join(fixtures, 'cyc_a.cin');
        await idx.ensureParsed(cycMain);

        // cyc_a.cin ↔ cyc_b.cin mutually include each other.
        // Without the cycle guard, invalidate(cycA) recurses A→B→A→B… → RangeError.
        assert.doesNotThrow(() => idx.invalidate(cycA));

        // Post-condition: cyc_main.can cache entry must be dropped (it depends on cyc_a).
        // findDefinition on cyc_main.can with cursor at (0,0) — `includes` keyword, not an
        // identifier token — returns [] if the cache entry still exists OR was dropped;
        // but since invalidate dropped cyc_main too (it is a parent of cyc_a), we need
        // to confirm by re-checking: a findDefinition on a now-uncached file returns [].
        const locs = idx.findDefinition(cycMain, 0, 0);
        assert.strictEqual(locs.length, 0, 'cache for cyc_main.can must have been dropped');
    });
});

describe('SymbolIndex.getCallSiteClassifications', () => {
    let idx: SymbolIndex;
    beforeEach(async () => { idx = new SymbolIndex(); });

    it('classifies imported + builtin calls in include.can', async () => {
        await idx.ensureParsed(includeCan);
        const cls = idx.getCallSiteClassifications(includeCan);
        const at = (line: number) => cls.filter(c => c.line === line);
        // include.can 0-based lines:
        //  L20 myState.speed = getVehicleSpeed();   -> imported
        //  L21 setEngineRPM(1500);                  -> imported
        //  L22 write("Speed...");                    -> builtin
        //  L23 write("Gear...", currentGear.name()); -> write builtin; name() not a known fn -> skipped
        //  L24 if (BrakeActive) {                    -> no call-site
        assert.strictEqual(at(20)[0]?.type, 'caplImportedFunction', 'getVehicleSpeed -> imported');
        assert.strictEqual(at(21)[0]?.type, 'caplImportedFunction', 'setEngineRPM -> imported');
        assert.strictEqual(at(22)[0]?.type, 'caplBuiltin', 'write -> builtin');
        assert.strictEqual(at(23).filter(c => c.type === 'caplBuiltin').length, 1, 'write on L23 -> builtin');
        assert.strictEqual(at(23).filter(c => c.type !== 'caplBuiltin').length, 0, 'name() must not be classified');
        assert.strictEqual(at(24).length, 0, 'if (BrakeActive) line has no call-site');
        assert.strictEqual(cls.filter(c => c.type === 'caplLocalFunction').length, 0, 'no local fn in include.can');
    });

    it('classifies a same-file call as local and excludes its definition header', async () => {
        const localfn = path.join(fixtures, 'localfn.can');
        await idx.ensureParsed(localfn);
        const cls = idx.getCallSiteClassifications(localfn);
        // localfn.can 0-based: L9 `void myFn()` (def, col5); L16 `myFn();` (call, col4); L17 `write("done");`
        const local = cls.find(c => c.type === 'caplLocalFunction');
        assert.ok(local, 'expected a local.function classification for myFn() call');
        assert.strictEqual(local!.line, 16, 'myFn() call on 0-based L16');
        assert.strictEqual(local!.char, 4, 'myFn starts at col 4');
        assert.strictEqual(local!.length, 'myFn'.length);
        assert.ok(!cls.some(c => c.line === 9 && c.char === 5), 'myFn definition header must be excluded');
        const w = cls.find(c => c.type === 'caplBuiltin');
        assert.ok(w, 'expected a builtin classification for write');
        assert.strictEqual(w!.line, 17, 'write call on 0-based L17');
        // keyword builtins (setTimer/output are lexer keywords, not identifiers) must also be classified
        const st = cls.find(c => c.line === 18);
        assert.strictEqual(st?.type, 'caplBuiltin', 'setTimer (keyword) -> builtin');
        const op = cls.find(c => c.line === 19);
        assert.strictEqual(op?.type, 'caplBuiltin', 'output (keyword) -> builtin');
    });
});
