# capl-linter IDE Features Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Go-to-Definition, Completion, and Hover (with cross-`#include` symbol resolution) to the existing `capl-linter` VSCode extension, backed by one shared `SymbolIndex`.

**Architecture:** A new `SymbolIndex` module (no `vscode` dependency in its core) lazily fully parses the active file and its `#include` chain into per-file cached `SymbolTable`s (keyed by path+mtime). Three thin VSCode providers query it. A small `builtins.ts` doc table powers built-in function hover/completion.

**Tech Stack:** TypeScript, VSCode Extension API (`registerDefinitionProvider` / `registerCompletionItemProvider` / `registerHoverProvider`), mocha + ts-node for unit tests, existing `lexer`/`buildSymbolTable`/`includeResolver`.

## Global Constraints

- VSCode engine floor: `^1.80.0` (do not raise).
- TypeScript `strict: true`, `target: ES2020`, `module: commonjs`, `outDir ./out`, `rootDir ./src`. `test/` is excluded from `tsc` — unit tests run via `ts-node` (transpile-only), never compiled into `out/`.
- Existing diagnostics path and all 65 rules must remain byte-for-byte unchanged on the fixtures: `test.can` = 3 errors / 20 warnings / 2 info / 25 total; `include.can` = 0/1/0/1.
- `SymbolDecl.line` and `col` are **0-based** (taken from `token.start.line` / `token.start.character`). VSCode `Position` is also 0-based → mapping is direct, no `+1`. Display strings add `+1` for humans.
- Files are read as **UTF-8** (matches existing `includeResolver` / `test-runner`). Do not introduce a new encoding path.
- Reuse existing fixtures `test/fixtures/include.can` + `test/fixtures/types.cin` for cross-file SymbolIndex tests (they already declare the symbols we need: `getVehicleSpeed`, `VehicleSpeed`, `myState` (`struct VehicleState`), `currentGear` (`enum GearPosition`), and a `#include "missing.cin"` for the unresolved case). **No new fixture files are created** (deviation from spec §7 — DRY: the needed fixtures already exist and are richer than the spec's proposed `defs.cin`).

---

## File Structure

**New files:**
- `src/symbolIndex.ts` — `SymbolIndex` class; per-file cache; reverse-include map; pure-logic `findDefinition` / `completionsAt` / `hoverAt`. **No `vscode` import.**
- `src/builtins.ts` — `Record<string, string>` mapping every `BUILTIN_FUNCTIONS` name to a one-line description.
- `src/providers/format.ts` — pure formatters `formatHoverBody(h)` and `completionDetail(c)`; **no `vscode` import** (unit-testable).
- `src/providers/definitionProvider.ts` — thin `DefinitionProvider` (index → `vscode.Location[]`).
- `src/providers/completionProvider.ts` — thin `CompletionProvider` (index → `vscode.CompletionItem[]`).
- `src/providers/hoverProvider.ts` — thin `HoverProvider` (index + `format` → `vscode.Hover`).
- `test/symbolIndex.test.ts` — unit tests for `SymbolIndex` + `builtins` coverage (no VSCode).
- `test/format.test.ts` — unit tests for pure formatters.
- `test/regression.test.ts` — locks the diagnostic counts on `test.can` / `include.can`.
- `.mocharc.json` — mocha config requiring `ts-node/register`.

**Modified files:**
- `src/symbolTable.ts` — enhance struct definitions (file-scope + `variables`-section) to parse members into `children` (today they are `[]`).
- `src/includeResolver.ts` — `export` the existing `findFile` so `SymbolIndex` reuses it (DRY).
- `src/extension.ts` — instantiate `SymbolIndex`; wire `onDidChangeTextDocument`/`onDidSaveTextDocument` → invalidate; register the three providers (gated by `ideFeatures.enabled`); diagnostics path untouched.
- `package.json` — version `1.0.0` → `1.1.0`; add `ideFeatures.enabled` + `ideFeatures.builtinHints` settings; add devDeps `mocha`, `@types/mocha`, `ts-node`; add scripts `test:unit`, `test:regression`, `test`.
- `README.md` — document the three features, new settings, and remaining `.dbc`/`.arxml` limitation.

---

## Task 1: Test infrastructure + smoke test

Set up mocha + ts-node so subsequent TDD tasks have a red/green loop. `test/` is excluded from `tsc`, so tests run via ts-node on the fly.

**Files:**
- Create: `capl-linter/.mocharc.json`
- Modify: `capl-linter/package.json` (devDependencies + scripts)
- Test: `capl-linter/test/smoke.test.ts`

**Interfaces:**
- Produces: `npm run test:unit` (mocha via ts-node) and `npm run test:regression` (compile + node out/test-runner.js).

- [ ] **Step 1: Write the failing smoke test**

`test/smoke.test.ts`:
```ts
import assert from 'assert';

describe('smoke', () => {
    it('mocha + ts-node are wired', () => {
        assert.strictEqual(1 + 1, 2);
    });
});
```

- [ ] **Step 2: Add devDependencies and scripts to package.json**

In `capl-linter/package.json`, merge these keys (keep existing ones):
```json
{
  "version": "1.1.0",
  "scripts": {
    "vscode:prepublish": "npm run compile",
    "compile": "tsc -p ./",
    "watch": "tsc -watch -p ./",
    "test:unit": "mocha",
    "test:regression": "npm run compile && node out/test-runner.js",
    "test": "npm run test:unit && npm run test:regression"
  },
  "devDependencies": {
    "@types/node": "^18.0.0",
    "@types/vscode": "^1.80.0",
    "typescript": "^5.0.0",
    "mocha": "^10.2.0",
    "@types/mocha": "^10.0.6",
    "ts-node": "^10.9.2"
  }
}
```

- [ ] **Step 3: Add .mocharc.json**

`capl-linter/.mocharc.json`:
```json
{
  "require": ["ts-node/register/transpile-only"],
  "spec": ["test/**/*.test.ts"],
  "timeout": 20000
}
```

- [ ] **Step 4: Install and run the test**

Run: `cd capl-linter && npm install && npm run test:unit`
Expected: `1 passing`. (If `ts-node` warns about `test/` exclude, `transpile-only` + on-demand compile ignores the tsconfig `exclude`.)

- [ ] **Step 5: Commit**

```bash
cd capl-linter
git init 2>/dev/null || true
git add .mocharc.json package.json package-lock.json test/smoke.test.ts
git commit -m "test: set up mocha + ts-node unit test harness"
```

---

## Task 2: Parse struct members into `children` (enables struct member completion)

Today `buildSymbolTable` pushes struct decls with `children: []` and skips the body. Struct member completion needs `children`. This change is additive — `analyzeUnused` never reads `struct.children`, so the 25/1 diagnostic baselines are unaffected (verified by Task 8 regression).

**Files:**
- Modify: `capl-linter/src/symbolTable.ts` (struct-at-file-scope branch ~lines 388-400; struct-in-variables branch ~lines 216-240)
- Test: `capl-linter/test/structMembers.test.ts`

**Interfaces:**
- Produces: `table.structs[].children` = `SymbolDecl[]` of `kind: DeclKind.member` for structs whose body is present. Consumed by `SymbolIndex.completionsAt` (Task 5).

- [ ] **Step 1: Write the failing test**

`test/structMembers.test.ts`:
```ts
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
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd capl-linter && npm run test:unit -- --grep "struct members"`
Expected: FAIL — `expected 3 members` got `0` (children is empty today).

- [ ] **Step 3: Add a shared member-parsing helper and use it in both struct branches**

In `capl-linter/src/symbolTable.ts`, add this helper near the other helpers (after `parseType`, ~line 169), before the main scan loop:

```ts
    /** Parse struct member declarations into SymbolDecl[] (member kind).
     *  Precondition: peek() is the struct's open brace '{'. Consumes through the closing '}'. */
    function parseStructMembers(): SymbolDecl[] {
        const members: SymbolDecl[] = [];
        if (peek()?.type !== TokenType.openBrace) { return members; }
        advance(); // {
        while (i < tokens.length && peek() && peek()!.type !== TokenType.closeBrace) {
            const mt = peek();
            // member declaration: <type> <name> ;
            if (mt && isType(mt) && peek(1)?.type === TokenType.identifier) {
                const mType = parseType();
                while (peek() && peek()!.type === TokenType.identifier) {
                    const mtok = advance()!;
                    members.push({
                        kind: DeclKind.member, name: mtok.value, type: mType,
                        line: mtok.start.line, col: mtok.start.character,
                        scope: 'global', used: 0, usedLines: []
                    });
                    while (peek() && peek()!.type !== TokenType.semicolon &&
                           peek()!.type !== TokenType.comma) { advance(); }
                    if (peek()?.type === TokenType.comma) { advance(); }
                }
                if (peek()?.type === TokenType.semicolon) { advance(); }
                continue;
            }
            advance(); // skip stray tokens (e.g. nested braces, comments already stripped)
        }
        if (peek()?.type === TokenType.closeBrace) { advance(); }
        if (peek()?.type === TokenType.semicolon) { advance(); }
        return members;
    }
```

Then, in the **struct-at-file-scope branch** (~line 389), replace the body that currently just pushes with empty children:

Find:
```ts
            const name = readTypeName();
            if (name) {
                table.structs.push({
                    kind: DeclKind.struct_, name, line: t.start.line, col: t.start.character,
                    scope: 'global', used: 0, usedLines: [], children: []
                });
                table.allNames.add(name);
            }
            continue;
```
Replace with:
```ts
            const name = readTypeName();
            if (name) {
                const members = parseStructMembers();
                table.structs.push({
                    kind: DeclKind.struct_, name, line: t.start.line, col: t.start.character,
                    scope: 'global', used: 0, usedLines: [], children: members
                });
                table.allNames.add(name);
            }
            continue;
```

Then, in the **struct-in-variables branch** (~line 220), replace the "skip struct body" block:

Find:
```ts
                            table.structs.push({
                                kind: DeclKind.struct_, name, line: cur.start.line,
                                col: cur.start.character, scope: 'global', used: 0, usedLines: [],
                                children: []
                            });
                            table.allNames.add(name);
                            // skip struct body
                            while (peek() && peek()!.type !== TokenType.openBrace) { advance(); }
                            if (peek()?.type === TokenType.openBrace) {
                                advance();
                                let depth = 1;
                                while (i < tokens.length && depth > 0) {
                                    if (peek()?.type === TokenType.openBrace) { depth++; }
                                    if (peek()?.type === TokenType.closeBrace) { depth--; }
                                    advance();
                                }
                            }
                            if (peek()?.type === TokenType.semicolon) { advance(); }
```
Replace with:
```ts
                            const members = parseStructMembers();
                            table.structs.push({
                                kind: DeclKind.struct_, name, line: cur.start.line,
                                col: cur.start.character, scope: 'global', used: 0, usedLines: [],
                                children: members
                            });
                            table.allNames.add(name);
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd capl-linter && npm run test:unit -- --grep "struct members"`
Expected: `2 passing`.

- [ ] **Step 5: Confirm diagnostics baseline is unchanged**

Run: `cd capl-linter && npm run compile && node out/test-runner.js 2>&1 | grep -E "Errors:|Warnings:|Info:|Total:"`
Expected: For `include.can` → `Errors: 0 / Warnings: 1 / Info: 0 / Total: 1`; for `test.can` → `Errors: 3 / Warnings: 20 / Info: 2 / Total: 25`. (If counts differ, stop — the struct change affected diagnostics.)

- [ ] **Step 6: Commit**

```bash
cd capl-linter
git add src/symbolTable.ts test/structMembers.test.ts
git commit -m "feat(symbolTable): parse struct members into children"
```

---

## Task 3: `builtins.ts` — built-in function documentation (full coverage)

A pure data module. Must cover every name in `BUILTIN_FUNCTIONS` (~81). A coverage test enforces "no name without a doc".

**Files:**
- Create: `capl-linter/src/builtins.ts`
- Test: `capl-linter/test/builtins.test.ts`

**Interfaces:**
- Produces: `export const BUILTIN_DOCS: Record<string, string>` — one-line descriptions for every built-in. Consumed by `SymbolIndex.hoverAt` (Task 6) and `completionsAt` (Task 5).

- [ ] **Step 1: Write the failing coverage test**

`test/builtins.test.ts`:
```ts
import assert from 'assert';
import { BUILTIN_FUNCTIONS } from '../src/symbolTable';
import { BUILTIN_DOCS } from '../src/builtins';

describe('builtins coverage', () => {
    it('every BUILTIN_FUNCTIONS entry has a doc', () => {
        const missing: string[] = [];
        for (const name of BUILTIN_FUNCTIONS) {
            if (!Object.prototype.hasOwnProperty.call(BUILTIN_DOCS, name)) {
                missing.push(name);
            }
        }
        assert.deepStrictEqual(missing, [], `missing docs for: ${missing.join(', ')}`);
    });

    it('every doc is a non-empty string', () => {
        for (const [name, doc] of Object.entries(BUILTIN_DOCS)) {
            assert.ok(typeof doc === 'string' && doc.trim().length > 0, `empty doc for ${name}`);
        }
    });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd capl-linter && npm run test:unit -- --grep "builtins coverage"`
Expected: FAIL — cannot find module `../src/builtins`.

- [ ] **Step 3: Write builtins.ts with full coverage**

`capl-linter/src/builtins.ts`:
```ts
/**
 * Built-in CAPL function documentation.
 * Keys MUST cover every entry in BUILTIN_FUNCTIONS (asserted by test/builtins.test.ts).
 * Values are one-line descriptions shown in hover/completion.
 */
export const BUILTIN_DOCS: Record<string, string> = {
    write: 'Write formatted text to the Write window.',
    output: 'Append a line to the output window (deprecated; prefer write).',
    setTimer: 'Start a CAPL timer to elapse after the given time in ms.',
    cancelTimer: 'Stop a running CAPL timer before it elapses.',
    timeThisTimer: 'Return the configured period of a timer in ms.',
    runError: 'Abort the measurement with an error code.',
    elCount: 'Return the element count of a CAN/LIN/FlexRay message object.',
    abs: 'Absolute value of a number.',
    pow: 'x raised to the power y.',
    sqrt: 'Square root of x.',
    sin: 'Sine of x (radians).',
    cos: 'Cosine of x (radians).',
    tan: 'Tangent of x (radians).',
    strlen: 'Length of a string.',
    strcpy: 'Copy a string.',
    strncpy: 'Copy a string with a length limit.',
    strcmp: 'Case-sensitive string comparison.',
    strnicmp: 'Case-insensitive string comparison with a length limit.',
    snprintf: 'Format a string into a buffer with a length limit.',
    memcpy: 'Copy a block of memory.',
    memcpy_h2n: 'Copy memory host-to-network (byte-swap).',
    memcpy_n2h: 'Copy memory network-to-host (byte-swap).',
    memcmp: 'Compare two blocks of memory.',
    testWait: 'Pause test execution for a duration in ms.',
    testStartParallel: 'Start a parallel test case.',
    testStart: 'Start a test case with a title.',
    testStep: 'Begin a named test step.',
    testStepPass: 'Mark the current test step as passed.',
    testStepFail: 'Mark the current test step as failed.',
    testStepPending: 'Mark the current test step as pending.',
    testGroupBegin: 'Begin a named test group.',
    testGroupEnd: 'End the current test group.',
    testCaseStart: 'Start a named test case.',
    testCaseEnd: 'End the current test case.',
    testCaseTitle: 'Set the title of the current test case.',
    testCaseComment: 'Add a comment to the current test case.',
    lookupMessage: 'Resolve a CAN message by name/id.',
    lookupNode: 'Resolve a node by name.',
    lookupPdu: 'Resolve a PDU by name.',
    lookupSignal: 'Resolve a signal by name.',
    lookupFrFrame: 'Resolve a FlexRay frame by name.',
    lookupFrPDU: 'Resolve a FlexRay PDU by name.',
    lookupServiceSignal: 'Resolve a service signal by name.',
    sysGetVariableLong: 'Read a system variable as long.',
    sysSetVariableLong: 'Write a system variable as long.',
    sysGetVariableFloat: 'Read a system variable as float.',
    sysSetVariableFloat: 'Write a system variable as float.',
    sysGetVariableString: 'Read a system variable as string.',
    sysSetVariableString: 'Write a system variable as string.',
    sysGetVariableLongLong: 'Read a system variable as 64-bit integer.',
    sysSetVariableLongLong: 'Write a system variable as 64-bit integer.',
    sysGetVariableLongArray: 'Read a system variable long array.',
    sysSetVariableLongArray: 'Write a system variable long array.',
    sysGetVariableFloatArray: 'Read a system variable float array.',
    sysSetVariableFloatArray: 'Write a system variable float array.',
    sysGetVariableData: 'Read a system variable as raw data.',
    sysSetVariableData: 'Write a system variable as raw data.',
    sysGetVariableTimeNS: 'Read a system variable timestamp in ns.',
    sysGetSystemVariableTimeNS: 'Read a system variable last-change timestamp in ns.',
    getValue: 'Get a value (deprecated signal/env access).',
    setValue: 'Set a value (deprecated signal/env access).',
    setSignal: 'Set a signal value on a message.',
    getSignal: 'Get a signal value from a received message.',
    getTimeNow: 'Current measurement time in ns since start.',
    getTimeNowNS: 'Current measurement time in ns since start.',
    timeNow: 'Current simulation time (deprecated).',
    timeNowNS: 'Current simulation time in ns (deprecated).',
    lock: 'Acquire a test synchronization lock.',
    unlock: 'Release a test synchronization lock.',
    ilControlStart: 'Start the interaction layer.',
    ilControlStop: 'Stop the interaction layer.',
    stop: 'Stop the measurement.',
    break_: 'Break out of a loop (alias of break).',
    setTestCaseResult: 'Set the result of the current test case.',
    testAddValue: 'Add a measured value to the current test case.',
    diagSendRequest: 'Send a diagnostic request synchronously.',
    diagSendRequestNoResponse: 'Send a diagnostic request, ignoring the response.',
    diagGetLastResponse: 'Return the last diagnostic response bytes.',
    diagGetLastRequest: 'Return the last diagnostic request bytes.',
    frSetConfiguration: 'Set the FlexRay configuration.',
    frGetConfiguration: 'Get the FlexRay configuration.',
    mostInit: 'Initialize the MOST interface.',
    mostShutdown: 'Shut down the MOST interface.'
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd capl-linter && npm run test:unit -- --grep "builtins coverage"`
Expected: `2 passing`. (If "missing docs for: …" appears, add the missing key(s) and re-run.)

- [ ] **Step 5: Commit**

```bash
cd capl-linter
git add src/builtins.ts test/builtins.test.ts
git commit -m "feat(builtins): add one-line docs for all built-in functions"
```

---

## Task 4: `SymbolIndex` core — cache, include walking, `findDefinition`

The index fully parses the active file + its `#include` chain (keeping each sub-table, unlike `resolveIncludes` which keeps only names). `findDefinition` searches current-file + included symbols. Core has **no `vscode` import**.

**Files:**
- Modify: `capl-linter/src/includeResolver.ts` (export `findFile`)
- Create: `capl-linter/src/symbolIndex.ts`
- Test: `capl-linter/test/symbolIndex.test.ts` (definition cases)

**Interfaces:**
- Consumes: `tokenize`, `buildSymbolTable`, `findFile` (from includeResolver), `BUILTIN_FUNCTIONS`.
- Produces:
  - `export interface DefLoc { name: string; file: string; line: number; col: number; kind: DeclKind; type?: string }`
  - `export class SymbolIndex` with `async ensureParsed(file)`, `invalidate(file)`, `findDefinition(file, line, char): DefLoc[]`, plus (later tasks) `completionsAt`, `hoverAt`.

- [ ] **Step 1: Export findFile from includeResolver**

In `capl-linter/src/includeResolver.ts`, change the declaration:
Find: `async function findFile(`
Replace: `export async function findFile(`

- [ ] **Step 2: Write the failing definition tests**

`test/symbolIndex.test.ts` (definition cases only for this task; completion/hover cases added in Tasks 5/6):
```ts
import assert from 'assert';
import * as path from 'path';
import { SymbolIndex, DefLoc } from '../src/symbolIndex';
import { DeclKind } from '../src/symbolTable';

const fixtures = path.join(__dirname, '..', 'test', 'fixtures');
const includeCan = path.join(fixtures, 'include.can');
const typesCin = path.join(fixtures, 'types.cin');

describe('SymbolIndex.findDefinition', () => {
    let idx: SymbolIndex;
    beforeEach(async () => { idx = new SymbolIndex(); await idx.ensureParsed(includeCan); });

    it('jumps to a function declared in an included .cin', () => {
        // include.can line 21 (0-based): `    setEngineRPM(1500);` — cursor on setEngineRPM
        const locs = idx.findDefinition(includeCan, 20, 8);
        const def = locs.find(d => d.name === 'setEngineRPM');
        assert.ok(def, 'expected setEngineRPM definition');
        assert.strictEqual(path.basename(def!.file), 'types.cin');
        assert.strictEqual(def!.kind, DeclKind.function);
        assert.strictEqual(def!.type, 'void');
    });

    it('jumps to a global declared in an included .cin', () => {
        // include.can line 22 (0-based): `write("Speed: %ld, %d", myState.speed, EngineRPM);`
        const locs = idx.findDefinition(includeCan, 22, 50);
        const def = locs.find(d => d.name === 'EngineRPM');
        assert.ok(def, 'expected EngineRPM definition');
        assert.strictEqual(path.basename(def!.file), 'types.cin');
        assert.strictEqual(def!.kind, DeclKind.variable);
    });

    it('resolves a same-file global', () => {
        // include.can line 20 (0-based): `localCounter = 0;`
        const locs = idx.findDefinition(includeCan, 20, 4);
        const def = locs.find(d => d.name === 'localCounter');
        assert.ok(def);
        assert.strictEqual(path.basename(def!.file), 'include.can');
        assert.strictEqual(def!.kind, DeclKind.variable);
    });

    it('returns nothing for built-in functions', () => {
        // include.can line 23 (0-based): `write("Gear: %s", currentGear.name());`
        const locs = idx.findDefinition(includeCan, 23, 4);
        assert.strictEqual(locs.length, 0, 'built-ins must have no definition location');
    });

    it('does not crash on an unresolved #include', () => {
        // include.can has #include "missing.cin"; ensureParsed must not throw
        assert.doesNotThrow(() => idx.findDefinition(includeCan, 0, 0));
    });

    it('invalidate forces a re-parse on next ensureParsed', async () => {
        const before = idx.findDefinition(includeCan, 20, 4);
        assert.ok(before.length > 0);
        idx.invalidate(includeCan);
        await idx.ensureParsed(includeCan); // re-parse
        const after = idx.findDefinition(includeCan, 20, 4);
        assert.ok(after.length > 0);
        assert.strictEqual(path.basename(after[0].file), 'include.can');
    });
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `cd capl-linter && npm run test:unit -- --grep "SymbolIndex.findDefinition"`
Expected: FAIL — cannot find module `../src/symbolIndex`.

- [ ] **Step 4: Write symbolIndex.ts (core + findDefinition)**

`capl-linter/src/symbolIndex.ts`:
```ts
/**
 * SymbolIndex — multi-file symbol cache backing definition/completion/hover.
 * Pure-logic core (no vscode import). Reads files as UTF-8 (same as includeResolver).
 */
import * as fs from 'fs';
import * as path from 'path';
import { tokenize, Token, TokenType } from './lexer';
import { buildSymbolTable, SymbolTable, SymbolDecl, DeclKind, BUILTIN_FUNCTIONS } from './symbolTable';
import { findFile } from './includeResolver';

export interface DefLoc {
    name: string;
    file: string;     // absolute path
    line: number;    // 0-based
    col: number;     // 0-based
    kind: DeclKind;
    type?: string;
}

interface FileEntry {
    absPath: string;
    mtimeMs: number;
    text: string;
    tokens: Token[];
    table: SymbolTable;
    /** absolute paths of includes that resolved */
    includesResolved: string[];
}

export class SymbolIndex {
    private cache = new Map<string, FileEntry>();
    /** child -> parents that #include it (for reverse invalidation) */
    private includers = new Map<string, Set<string>>();
    private maxDepth = 10;
    private searchPaths: string[] = [];

    constructor(opts?: { maxDepth?: number; searchPaths?: string[] }) {
        if (opts?.maxDepth) { this.maxDepth = opts.maxDepth; }
        if (opts?.searchPaths) { this.searchPaths = opts.searchPaths; }
    }

    /** Parse the file (and its #include chain) into the cache if not already cached. */
    async ensureParsed(absPath: string): Promise<void> {
        const norm = path.resolve(absPath);
        await this.parseAndCache(norm, 0, path.dirname(norm), new Set<string>());
    }

    invalidate(absPath: string): void {
        const norm = path.resolve(absPath);
        this.dropWithDependents(norm);
    }

    /** Find declaration(s) for the identifier token at (line, char) in `file`. */
    findDefinition(file: string, line: number, char: number): DefLoc[] {
        const entry = this.cache.get(path.resolve(file));
        if (!entry) { return []; }
        const tok = this.tokenAt(entry.tokens, line, char);
        if (!tok || tok.type !== TokenType.identifier) { return []; }
        if (BUILTIN_FUNCTIONS.has(tok.value)) { return []; }
        return this.lookupName(entry, tok.value);
    }

    // ---- internals ----

    private dropWithDependents(norm: string): void {
        this.cache.delete(norm);
        const parents = this.includers.get(norm);
        if (parents) {
            for (const p of [...parents]) { this.dropWithDependents(p); }
            this.includers.delete(norm);
        }
    }

    private async parseAndCache(
        norm: string, depth: number, baseDir: string, visited: Set<string>
    ): Promise<FileEntry | null> {
        if (visited.has(norm)) { return this.cache.get(norm) ?? null; } // cycle
        visited.add(norm);

        // mtime check: reuse cache if fresh
        let stat: fs.Stats;
        try { stat = await fs.promises.stat(norm); }
        catch { return null; }
        const cached = this.cache.get(norm);
        if (cached && cached.mtimeMs === stat.mtimeMs) {
            return cached; // includes already walked
        }

        let text: string;
        try { text = await fs.promises.readFile(norm, 'utf-8'); }
        catch { return null; }

        const tokens = tokenize(text);
        const table = buildSymbolTable(tokens);
        const entry: FileEntry = { absPath: norm, mtimeMs: stat.mtimeMs, text, tokens, table, includesResolved: [] };
        this.cache.set(norm, entry);

        if (depth >= this.maxDepth) { return entry; }

        // Walk this file's #includes and fully parse them too
        const fileDir = path.dirname(norm);
        for (const inc of table.includes) {
            const resolved = await findFile(inc.name, fileDir, this.searchPaths);
            if (!resolved) {
                table.unresolvedIncludes.add(inc.name);
                continue;
            }
            const incNorm = path.resolve(resolved);
            entry.includesResolved.push(incNorm);
            // reverse map: incNorm is included by norm
            let parents = this.includers.get(incNorm);
            if (!parents) { parents = new Set(); this.includers.set(incNorm, parents); }
            parents.add(norm);
            await this.parseAndCache(incNorm, depth + 1, fileDir, visited);
        }
        return entry;
    }

    /** Look up a name across the entry's file + all included files (BFS over includesResolved). */
    private lookupName(entry: FileEntry, name: string): DefLoc[] {
        const results: DefLoc[] = [];
        const seen = new Set<string>();
        const queue: string[] = [entry.absPath];
        while (queue.length) {
            const cur = queue.shift()!;
            if (seen.has(cur)) { continue; }
            seen.add(cur);
            const e = this.cache.get(cur);
            if (!e) { continue; }
            this.collectInTable(e, name, results);
            for (const inc of e.includesResolved) { queue.push(inc); }
        }
        return results;
    }

    private collectInTable(e: FileEntry, name: string, out: DefLoc[]): void {
        const t = e.table;
        const tryPush = (d: SymbolDecl | undefined) => {
            if (d && d.name === name) {
                out.push({ name: d.name, file: e.absPath, line: d.line, col: d.col, kind: d.kind, type: d.type });
            }
        };
        for (const g of t.globals) tryPush(g);
        for (const f of t.functions) tryPush(f);
        for (const ev of t.events) tryPush(ev);
        for (const s of t.structs) tryPush(s);
        for (const en of t.enums) tryPush(en);
        for (const v of t.enumValues) tryPush(v);
        // params + locals (current file only is fine for v1)
        for (const [fn, locals] of t.locals) {
            if (fn.name === name) { tryPush(fn); }
            for (const p of locals) { tryPush(p); }
        }
    }

    private tokenAt(tokens: Token[], line: number, char: number): Token | undefined {
        for (const tk of tokens) {
            if (tk.start.line === line &&
                tk.start.character <= char &&
                char <= tk.end.character) {
                return tk;
            }
        }
        // fallback: nearest identifier at/just before the cursor on the same line
        let best: Token | undefined;
        for (const tk of tokens) {
            if (tk.type === TokenType.identifier && tk.start.line === line && tk.start.character <= char) {
                if (!best || tk.start.character > best.start.character) { best = tk; }
            }
        }
        return best;
    }
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd capl-linter && npm run test:unit -- --grep "SymbolIndex.findDefinition"`
Expected: `6 passing`. (If the "same-file global" cursor offset is off, adjust the `char` argument to land inside `localCounter` on line 20 — `include.can` line 21 1-based is line 20 0-based; `localCounter` starts at column 4.)

- [ ] **Step 6: Commit**

```bash
cd capl-linter
git add src/symbolIndex.ts src/includeResolver.ts test/symbolIndex.test.ts
git commit -m "feat(symbolIndex): multi-file cache + cross-include findDefinition"
```

---

## Task 5: `SymbolIndex.completionsAt` — general + struct/enum member completion

Member completion resolves the base identifier's type and lists struct members or enum values across the include chain.

**Files:**
- Modify: `capl-linter/src/symbolIndex.ts` (add `completionsAt` + member resolver + types/keywords constants)
- Test: `capl-linter/test/symbolIndex.test.ts` (append completion cases)

**Interfaces:**
- Produces: `completionsAt(file, line, char): RawCompletion[]` where
  `RawCompletion { label: string; kind: 'function'|'variable'|'event'|'struct'|'enum'|'enumValue'|'type'|'keyword'|'builtin'|'member'; detail?: string; documentation?: string }`.

- [ ] **Step 1: Write the failing completion tests**

Append to `test/symbolIndex.test.ts`:
```ts
import { RawCompletion } from '../src/symbolIndex';

describe('SymbolIndex.completionsAt', () => {
    let idx: SymbolIndex;
    beforeEach(async () => { idx = new SymbolIndex(); await idx.ensureParsed(includeCan); });

    it('completes struct members after a struct-typed variable dot', () => {
        // include.can line 21 (0-based): `    myState.speed = getVehicleSpeed();`
        // cursor just after the '.'
        const items = idx.completionsAt(includeCan, 20, 12);
        const labels = items.map(c => c.label);
        assert.ok(labels.includes('speed'), `got: ${labels.join(',')}`);
        assert.ok(labels.includes('rpm'));
        assert.ok(labels.includes('braking'));
        const sp = items.find(c => c.label === 'speed');
        assert.strictEqual(sp?.kind, 'member');
        assert.strictEqual(sp?.detail, 'int');
    });

    it('completes enum values after an enum-typed variable dot', () => {
        // include.can line 24 (0-based): `write("Gear: %s", currentGear.name());`
        // put cursor after `currentGear.`
        const items = idx.completionsAt(includeCan, 23, 36);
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
        // cursor after `getVehicleSpeed().` — base type unknown (function return) -> no member completions
        const items = idx.completionsAt(includeCan, 20, 30);
        // members list should be empty (we return general only when not a dot context)
        const hasMember = items.some(c => c.kind === 'member');
        assert.strictEqual(hasMember, false);
    });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd capl-linter && npm run test:unit -- --grep "SymbolIndex.completionsAt"`
Expected: FAIL — `completionsAt is not a function`.

- [ ] **Step 3: Implement completionsAt**

Add to `capl-linter/src/symbolIndex.ts` (top, after imports):
```ts
export interface RawCompletion {
    label: string;
    kind: 'function' | 'variable' | 'event' | 'struct' | 'enum' | 'enumValue'
        | 'type' | 'keyword' | 'builtin' | 'member';
    detail?: string;
    documentation?: string;
}

const CAPL_TYPE_NAMES = ['byte', 'word', 'dword', 'qword', 'int', 'long', 'int64',
    'char', 'float', 'double', 'message', 'timer', 'msTimer'];
const CAPL_KEYWORD_NAMES = ['if', 'else', 'for', 'while', 'do', 'switch', 'case',
    'default', 'break', 'continue', 'return', 'void', 'struct', 'enum', 'on',
    'variables', 'includes', 'const', 'stack'];
```

Add the `import` for `BUILTIN_DOCS`:
```ts
import { BUILTIN_DOCS } from './builtins';
```

Add these methods to the `SymbolIndex` class:
```ts
    completionsAt(file: string, line: number, char: number): RawCompletion[] {
        const entry = this.cache.get(path.resolve(file));
        if (!entry) { return []; }
        const memberCtx = this.memberContextBefore(entry.tokens, line, char);
        if (memberCtx) {
            const members = this.resolveMembers(entry, memberCtx);
            if (members.length > 0) { return members; }
            return []; // base type unknown -> no false member suggestions
        }
        return this.generalCompletions(entry);
    }

    /** If the token sequence before (line,char) is `ident .`, return ident; else null. */
    private memberContextBefore(tokens: Token[], line: number, char: number): Token | null {
        // collect meaningful tokens on/before the cursor position
        let lastDot: Token | null = null;
        let identBeforeDot: Token | null = null;
        for (const tk of tokens) {
            const after = tk.start.line > line || (tk.start.line === line && tk.start.character >= char);
            if (after) { break; }
            if (tk.type === TokenType.dot) {
                lastDot = tk; identBeforeDot = null;
            } else if (tk.type === TokenType.identifier) {
                if (lastDot && identBeforeDot === null) { identBeforeDot = tk; }
                else { identBeforeDot = null; lastDot = null; }
            } else if (tk.type === TokenType.whitespace) {
                // ignore
            } else {
                lastDot = null; identBeforeDot = null;
            }
        }
        // only a member context if a dot immediately precedes the cursor
        return lastDot && identBeforeDot ? identBeforeDot : null;
    }

    private resolveMembers(entry: FileEntry, baseTok: Token): RawCompletion[] {
        const decls = this.lookupName(entry, baseTok.value);
        const base = decls.find(d => d.kind === DeclKind.variable) ?? decls[0];
        if (!base || !base.type) { return []; }
        // type is like "struct VehicleState" or "enum GearPosition"
        const t = base.type;
        let structName: string | null = null;
        let enumName: string | null = null;
        if (t.startsWith('struct ')) { structName = t.slice('struct '.length).trim(); }
        else if (t.startsWith('enum ')) { enumName = t.slice('enum '.length).trim(); }
        else { return []; }

        const out: RawCompletion[] = [];
        const seen = new Set<string>();
        const queue: string[] = [entry.absPath];
        const visited = new Set<string>();
        while (queue.length) {
            const cur = queue.shift()!;
            if (visited.has(cur)) { continue; }
            visited.add(cur);
            const e = this.cache.get(cur);
            if (!e) { continue; }
            if (structName) {
                const s = e.table.structs.find(x => x.name === structName);
                for (const m of (s?.children ?? [])) {
                    if (!seen.has(m.name)) { seen.add(m.name); out.push({ label: m.name, kind: 'member', detail: m.type }); }
                }
            } else if (enumName) {
                const en = e.table.enums.find(x => x.name === enumName);
                for (const v of (en?.children ?? e.table.enumValues.filter(v => v.type === enumName))) {
                    if (!seen.has(v.name)) { seen.add(v.name); out.push({ label: v.name, kind: 'enumValue' }); }
                }
            }
            for (const inc of e.includesResolved) { queue.push(inc); }
        }
        return out;
    }

    private generalCompletions(entry: FileEntry): RawCompletion[] {
        const out: RawCompletion[] = [];
        const push = (c: RawCompletion) => { if (!out.some(o => o.label === c.label)) { out.push(c); } };
        const queue: string[] = [entry.absPath];
        const visited = new Set<string>();
        while (queue.length) {
            const cur = queue.shift()!;
            if (visited.has(cur)) { continue; }
            visited.add(cur);
            const e = this.cache.get(cur);
            if (!e) { continue; }
            for (const g of e.table.globals) push({ label: g.name, kind: 'variable', detail: g.type });
            for (const f of e.table.functions) push({ label: f.name, kind: 'function', detail: f.type });
            for (const ev of e.table.events) push({ label: ev.name, kind: 'event' });
            for (const s of e.table.structs) push({ label: s.name, kind: 'struct' });
            for (const en of e.table.enums) push({ label: en.name, kind: 'enum' });
            for (const inc of e.includesResolved) { queue.push(inc); }
        }
        for (const b of BUILTIN_FUNCTIONS) {
            push({ label: b, kind: 'builtin', documentation: BUILTIN_DOCS[b] });
        }
        for (const ty of CAPL_TYPE_NAMES) push({ label: ty, kind: 'type' });
        for (const kw of CAPL_KEYWORD_NAMES) push({ label: kw, kind: 'keyword' });
        return out;
    }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd capl-linter && npm run test:unit -- --grep "SymbolIndex.completionsAt"`
Expected: `4 passing`. (If member cursor offsets miss, tune `char` so the cursor sits just past the `.` — `myState.` ends at column 12 on line 20; `currentGear.` on line 23 ends ~col 36.)

- [ ] **Step 5: Commit**

```bash
cd capl-linter
git add src/symbolIndex.ts test/symbolIndex.test.ts
git commit -m "feat(symbolIndex): general + struct/enum member completions"
```

---

## Task 6: `SymbolIndex.hoverAt`

Hover returns the symbol's kind/signature/location; built-ins show the description from `builtins.ts`.

**Files:**
- Modify: `capl-linter/src/symbolIndex.ts` (add `hoverAt` + `RawHover`)
- Test: `capl-linter/test/symbolIndex.test.ts` (append hover cases)

**Interfaces:**
- Produces: `hoverAt(file, line, char): RawHover | null` where
  `RawHover { name: string; kind: string; signature?: string; location?: string; description?: string; isBuiltin: boolean }`.

- [ ] **Step 1: Write the failing hover tests**

Append to `test/symbolIndex.test.ts`:
```ts
import { RawHover } from '../src/symbolIndex';

describe('SymbolIndex.hoverAt', () => {
    let idx: SymbolIndex;
    beforeEach(async () => { idx = new SymbolIndex(); await idx.ensureParsed(includeCan); });

    it('hovers a function from an included file with signature + location', () => {
        // include.can line 21 (0-based) col ~8 over getVehicleSpeed
        const h = idx.hoverAt(includeCan, 20, 24);
        assert.ok(h, 'expected a hover');
        assert.strictEqual(h!.name, 'getVehicleSpeed');
        assert.strictEqual(h!.isBuiltin, false);
        assert.ok(h!.signature && h!.signature.includes('getVehicleSpeed'));
        assert.ok(h!.location && h!.location.includes('types.cin'));
    });

    it('hovers a built-in with a description', () => {
        // include.can line 23 (0-based) col 4 over `write`
        const h = idx.hoverAt(includeCan, 23, 4);
        assert.ok(h);
        assert.strictEqual(h!.isBuiltin, true);
        assert.strictEqual(h!.name, 'write');
        assert.ok(h!.description && h!.description.length > 0);
    });

    it('returns null for an unknown identifier', () => {
        // hover inside a string literal — no symbol
        const h = idx.hoverAt(includeCan, 23, 12);
        assert.strictEqual(h, null);
    });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd capl-linter && npm run test:unit -- --grep "SymbolIndex.hoverAt"`
Expected: FAIL — `hoverAt is not a function`.

- [ ] **Step 3: Implement hoverAt**

Add to `capl-linter/src/symbolIndex.ts`:
```ts
export interface RawHover {
    name: string;
    kind: string;          // human label
    signature?: string;
    location?: string;    // "file:line" (1-based for display)
    description?: string;
    isBuiltin: boolean;
}
```

Add the method to the class:
```ts
    hoverAt(file: string, line: number, char: number): RawHover | null {
        const entry = this.cache.get(path.resolve(file));
        if (!entry) { return null; }
        const tok = this.tokenAt(entry.tokens, line, char);
        if (!tok || tok.type !== TokenType.identifier) { return null; }
        const name = tok.value;

        if (BUILTIN_FUNCTIONS.has(name)) {
            return { name, kind: 'built-in', signature: `${name}(...)`,
                description: BUILTIN_DOCS[name], isBuiltin: true };
        }
        const decls = this.lookupName(entry, name);
        if (decls.length === 0) { return null; }
        const d = decls[0];
        const loc = `${path.basename(d.file)}:${d.line + 1}`;
        switch (d.kind) {
            case DeclKind.function:
                return { name, kind: 'function', signature: `${name}(...) : ${d.type ?? 'void'}`, location: loc, isBuiltin: false };
            case DeclKind.variable:
                return { name, kind: 'variable', signature: `(var) ${name} : ${d.type ?? 'auto'}`, location: loc, isBuiltin: false };
            case DeclKind.event:
                return { name, kind: 'event', signature: `(event) ${name}`, location: loc, isBuiltin: false };
            case DeclKind.struct_:
                return { name, kind: 'struct', signature: `(struct) ${name}`, location: loc, isBuiltin: false };
            case DeclKind.enum_:
                return { name, kind: 'enum', signature: `(enum) ${name}`, location: loc, isBuiltin: false };
            case DeclKind.enumValue:
                return { name, kind: 'enum value', signature: `(enum value) ${name}`, location: loc, isBuiltin: false };
            case DeclKind.member:
                return { name, kind: 'member', signature: `(member) ${name} : ${d.type ?? '?'}`, location: loc, isBuiltin: false };
            case DeclKind.param:
                return { name, kind: 'parameter', signature: `(param) ${name} : ${d.type ?? '?'}`, location: loc, isBuiltin: false };
            default:
                return { name, kind: 'symbol', signature: name, location: loc, isBuiltin: false };
        }
    }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd capl-linter && npm run test:unit -- --grep "SymbolIndex.hoverAt"`
Expected: `3 passing`. (The "string literal" case relies on the lexer emitting `string` tokens, so `tokenAt` returns a string token → `tok.type !== identifier` → null. If it returns non-null, tighten `tokenAt` to also reject when the token is a `string`/`number`/keyword type.)

- [ ] **Step 5: Commit**

```bash
cd capl-linter
git add src/symbolIndex.ts test/symbolIndex.test.ts
git commit -m "feat(symbolIndex): hover with kind/signature/location + built-in docs"
```

---

## Task 7: Pure formatters (`providers/format.ts`)

Thin, vscode-free formatting of `RawHover` / `RawCompletion` into display strings, so the providers stay trivial and the formatting is unit-testable.

**Files:**
- Create: `capl-linter/src/providers/format.ts`
- Test: `capl-linter/test/format.test.ts`

**Interfaces:**
- Consumes: `RawHover`, `RawCompletion` from `symbolIndex`.
- Produces: `formatHoverBody(h: RawHover): string` (markdown), `completionDetail(c: RawCompletion): string`.

- [ ] **Step 1: Write the failing tests**

`test/format.test.ts`:
```ts
import assert from 'assert';
import { formatHoverBody } from '../src/providers/format';
import { RawHover } from '../src/symbolIndex';

describe('formatHoverBody', () => {
    it('formats a user function hover', () => {
        const h: RawHover = { name: 'getVehicleSpeed', kind: 'function',
            signature: 'getVehicleSpeed() : long', location: 'types.cin:13', isBuiltin: false };
        const body = formatHoverBody(h);
        assert.ok(body.includes('getVehicleSpeed() : long'));
        assert.ok(body.includes('types.cin:13'));
        assert.ok(body.includes('function'));
    });

    it('formats a built-in hover with description', () => {
        const h: RawHover = { name: 'write', kind: 'built-in', signature: 'write(...)',
            description: 'Write formatted text to the Write window.', isBuiltin: true };
        const body = formatHoverBody(h);
        assert.ok(body.includes('built-in'));
        assert.ok(body.includes('Write formatted text'));
    });

    it('formats without location when absent', () => {
        const h: RawHover = { name: 'x', kind: 'built-in', isBuiltin: true, description: 'd' };
        const body = formatHoverBody(h);
        assert.ok(!body.includes('at '));
    });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd capl-linter && npm run test:unit -- --grep "formatHoverBody"`
Expected: FAIL — cannot find module `../src/providers/format`.

- [ ] **Step 3: Write format.ts**

`capl-linter/src/providers/format.ts`:
```ts
import { RawHover, RawCompletion } from '../symbolIndex';

/** Render a RawHover as a markdown string body for the VSCode Hover. */
export function formatHoverBody(h: RawHover): string {
    const lines: string[] = [];
    const sig = h.signature ? `\`${h.signature}\`` : `\`${h.name}\``;
    lines.push(`(${h.kind}) ${sig}`);
    if (h.description) { lines.push(''); lines.push(h.description); }
    if (h.location) { lines.push(''); lines.push(`_at ${h.location}_`); }
    return lines.join('\n');
}

/** Short detail string for a CompletionItem. */
export function completionDetail(c: RawCompletion): string {
    if (c.kind === 'builtin') { return '(built-in)'; }
    return c.detail ?? c.kind;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd capl-linter && npm run test:unit -- --grep "formatHoverBody"`
Expected: `3 passing`.

- [ ] **Step 5: Commit**

```bash
cd capl-linter
git add src/providers/format.ts test/format.test.ts
git commit -m "feat(providers): pure hover/completion formatters"
```

---

## Task 8: VSCode providers + wiring + regression lock

Register the three providers in `extension.ts`, gated by `ideFeatures.enabled`. Add the two settings to `package.json`. Lock the diagnostic baseline with a regression test.

**Files:**
- Create: `capl-linter/src/providers/definitionProvider.ts`, `completionProvider.ts`, `hoverProvider.ts`
- Modify: `capl-linter/src/extension.ts`, `capl-linter/package.json`
- Test: `capl-linter/test/regression.test.ts`

**Interfaces:**
- Consumes: `SymbolIndex`, `RawHover`/`RawCompletion`/`DefLoc`, `formatHoverBody`/`completionDetail`.
- Produces: registered providers; `npm test` green (unit + regression).

- [ ] **Step 1: Write the failing regression test**

`test/regression.test.ts`:
```ts
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { tokenize } from '../src/lexer';
import { buildSymbolTable } from '../src/symbolTable';
import { resolveIncludes } from '../src/includeResolver';
import { analyzeSyntax } from '../src/analyzers/syntax';
import { analyzeTypes } from '../src/analyzers/type';
import { analyzeUnused } from '../src/analyzers/unused';
import { analyzeScope } from '../src/analyzers/scope';
import { analyzeControlFlow } from '../src/analyzers/controlFlow';
import { analyzeCAPL } from '../src/analyzers/capl';

async function runAll(filePath: string) {
    const source = fs.readFileSync(filePath, 'utf-8');
    const tokens = tokenize(source);
    const table = buildSymbolTable(tokens);
    await resolveIncludes(table, path.dirname(filePath));
    return [
        ...analyzeSyntax(tokens, source),
        ...analyzeTypes(tokens, table),
        ...analyzeUnused(table),
        ...analyzeScope(tokens, table),
        ...analyzeControlFlow(tokens, table, source),
        ...analyzeCAPL(tokens, table)
    ];
}

describe('diagnostic regression', () => {
    it('test.can = 3 errors / 20 warnings / 2 info', async () => {
        const diags = await runAll(path.join(__dirname, '..', 'test', 'fixtures', 'test.can'));
        const e = diags.filter(d => d.severity === 'error').length;
        const w = diags.filter(d => d.severity === 'warning').length;
        const i = diags.filter(d => d.severity === 'info').length;
        assert.strictEqual(e, 3, `errors: ${e}`);
        assert.strictEqual(w, 20, `warnings: ${w}`);
        assert.strictEqual(i, 2, `info: ${i}`);
        assert.strictEqual(diags.length, 25, `total: ${diags.length}`);
    });

    it('include.can = 0/1/0/1', async () => {
        const diags = await runAll(path.join(__dirname, '..', 'test', 'fixtures', 'include.can'));
        assert.strictEqual(diags.filter(d => d.severity === 'error').length, 0);
        assert.strictEqual(diags.filter(d => d.severity === 'warning').length, 1);
        assert.strictEqual(diags.filter(d => d.severity === 'info').length, 0);
        assert.strictEqual(diags.length, 1);
    });
});
```

- [ ] **Step 2: Run regression to confirm it passes BEFORE provider wiring**

Run: `cd capl-linter && npm run test:unit -- --grep "diagnostic regression"`
Expected: `2 passing`. (This proves the baseline is intact after Task 2's struct change.)

- [ ] **Step 3: Write the three providers**

`capl-linter/src/providers/definitionProvider.ts`:
```ts
import * as vscode from 'vscode';
import { SymbolIndex } from '../symbolIndex';

export class DefinitionProvider implements vscode.DefinitionProvider {
    constructor(private index: SymbolIndex) {}
    async provideDefinition(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Definition> {
        await this.index.ensureParsed(doc.uri.fsPath);
        const locs = this.index.findDefinition(doc.uri.fsPath, pos.line, pos.character);
        return locs.map(d => new vscode.Location(
            vscode.Uri.file(d.file),
            new vscode.Position(d.line, d.col)
        ));
    }
}
```

`capl-linter/src/providers/completionProvider.ts`:
```ts
import * as vscode from 'vscode';
import { SymbolIndex, RawCompletion } from '../symbolIndex';
import { completionDetail } from './format';

const KIND_MAP: Record<RawCompletion['kind'], vscode.CompletionItemKind> = {
    function: vscode.CompletionItemKind.Function,
    variable: vscode.CompletionItemKind.Variable,
    event: vscode.CompletionItemKind.Event,
    struct: vscode.CompletionItemKind.Struct,
    enum: vscode.CompletionItemKind.Enum,
    enumValue: vscode.CompletionItemKind.EnumMember,
    type: vscode.CompletionItemKind.Keyword,
    keyword: vscode.CompletionItemKind.Keyword,
    builtin: vscode.CompletionItemKind.Function,
    member: vscode.CompletionItemKind.Field
};

export class CompletionProvider implements vscode.CompletionItemProvider {
    constructor(private index: SymbolIndex) {}
    async provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.CompletionItem[]> {
        await this.index.ensureParsed(doc.uri.fsPath);
        const items = this.index.completionsAt(doc.uri.fsPath, pos.line, pos.character);
        return items.map(c => {
            const item = new vscode.CompletionItem(c.label, KIND_MAP[c.kind]);
            item.detail = completionDetail(c);
            if (c.documentation) { item.documentation = c.documentation; }
            return item;
        });
    }
}
```

`capl-linter/src/providers/hoverProvider.ts`:
```ts
import * as vscode from 'vscode';
import { SymbolIndex } from '../symbolIndex';
import { formatHoverBody } from './format';

export class HoverProvider implements vscode.HoverProvider {
    constructor(private index: SymbolIndex) {}
    async provideHover(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Hover | undefined> {
        await this.index.ensureParsed(doc.uri.fsPath);
        const h = this.index.hoverAt(doc.uri.fsPath, pos.line, pos.character);
        if (!h) { return undefined; }
        const md = new vscode.MarkdownString(formatHoverBody(h));
        return new vscode.Hover(md);
    }
}
```

- [ ] **Step 4: Add settings to package.json**

In `capl-linter/package.json`, inside `contributes.configuration.properties`, add:
```json
        "capl-linter.ideFeatures.enabled": {
          "type": "boolean",
          "default": true,
          "description": "Enable Go-to-Definition, Completion, and Hover providers for CAPL"
        },
        "capl-linter.ideFeatures.builtinHints": {
          "type": "boolean",
          "default": true,
          "description": "Show built-in function descriptions in hover/completion"
        }
```

- [ ] **Step 5: Wire providers into extension.ts**

In `capl-linter/src/extension.ts`, add imports at the top (after the analyzer imports):
```ts
import { SymbolIndex } from './symbolIndex';
import { DefinitionProvider } from './providers/definitionProvider';
import { CompletionProvider } from './providers/completionProvider';
import { HoverProvider } from './providers/hoverProvider';
```

Add, inside `activate()` (after the diagnostics subscriptions, before the closing brace), a block:
```ts
    // IDE features: definition / completion / hover (gated by ideFeatures.enabled)
    const ideEnabled = getConfig('ideFeatures.enabled', true);
    if (ideEnabled) {
        const index = new SymbolIndex({
            maxDepth: getConfig('includeMaxDepth', 10),
            searchPaths: getConfig<string[]>('includeSearchPaths', []) ?? []
        });

        const sel: vscode.DocumentSelector = [{ scheme: 'file', language: 'capl' }];
        context.subscriptions.push(
            vscode.languages.registerDefinitionProvider(sel, new DefinitionProvider(index))
        );
        context.subscriptions.push(
            vscode.languages.registerCompletionItemProvider(sel, new CompletionProvider(index), '.', '(')
        );
        context.subscriptions.push(
            vscode.languages.registerHoverProvider(sel, new HoverProvider(index))
        );

        // Invalidate the edited file (+ reverse-dependents) so the index stays fresh
        context.subscriptions.push(
            vscode.workspace.onDidChangeTextDocument((e) => {
                if (isCaplFile(e.document)) { index.invalidate(e.document.uri.fsPath); }
            })
        );
        context.subscriptions.push(
            vscode.workspace.onDidSaveTextDocument((doc) => {
                if (isCaplFile(doc)) { index.invalidate(doc.uri.fsPath); }
            })
        );
    }
```

- [ ] **Step 6: Compile to verify types are correct**

Run: `cd capl-linter && npm run compile`
Expected: no TypeScript errors. (If `ideFeatures.enabled` config key fails to typecheck via `getConfig`, it returns the default fine — `getConfig< T >` is generic.)

- [ ] **Step 7: Run the full test suite**

Run: `cd capl-linter && npm test`
Expected: all unit tests pass (`smoke`, `struct members`, `builtins coverage`, `SymbolIndex.*`, `formatHoverBody`, `diagnostic regression`) AND the `test:regression` step prints `test.can` 3/20/2/25 and `include.can` 0/1/0/1.

- [ ] **Step 8: Manual smoke test (documented)**

Press `F5` → in the Extension Development Host, open `test/fixtures/include.can`:
- F12 on `getVehicleSpeed` → opens `types.cin` at the function declaration.
- Type `myState.` → completion list shows `speed`, `rpm`, `braking`.
- Hover `write` → tooltip shows `(built-in) write(...)` + description.
- F12 on `write` → "No definition found" (expected).

Record results; if any fails, file a fast-follow (likely a cursor-offset tuning issue in `memberContextBefore`).

- [ ] **Step 9: Commit**

```bash
cd capl-linter
git add src/providers src/extension.ts package.json test/regression.test.ts
git commit -m "feat(ide): register definition/completion/hover providers + regression lock"
```

---

## Task 9: README update

Document the new features and settings so users can discover them.

**Files:**
- Modify: `capl-linter/README.md`

- [ ] **Step 1: Update README**

In `capl-linter/README.md`, under the `## Features` list, add:
```markdown
- **Go to Definition** (F12) for variables, functions, events, structs/enums — resolves across `#include`d `.cin` files
- **Completion** for globals, functions, events, built-in functions, types, keywords; struct/enum member completion after `.`
- **Hover** showing kind, type/signature, source location; built-in functions show a one-line description
```

In the Configuration table, add:
```markdown
| `capl-linter.ideFeatures.enabled` | `true` | Enable Definition/Completion/Hover providers |
| `capl-linter.ideFeatures.builtinHints` | `true` | Show built-in function descriptions in hover/completion |
```

In **Known Limitations**, keep the `.dbc`/`.arxml` line and add:
```markdown
- Member type resolution is best-effort: only variables whose type is known from their declaration resolve `.` member completions. Complex expressions (e.g. `getSignal().member`) return no completions rather than guessing.
- Local-variable definition may resolve to the first same-named local across functions in the file; full cursor-function-context scoping is a fast-follow.
```

- [ ] **Step 2: Commit**

```bash
cd capl-linter
git add README.md
git commit -m "docs: document IDE features and new settings"
```

---

## Self-Review

**1. Spec coverage:**
- S-1 (cross-include definition) → Task 4 (`findDefinition` + tests on `getVehicleSpeed`/`EngineRPM`).
- S-2 (completion incl. struct/enum members) → Task 5 (member + general + tests).
- S-3 (hover incl. built-ins) → Task 6 (`hoverAt` + built-in docs + tests).
- S-4 (one shared cached index) → Task 4 (`SymbolIndex` cache + `ensureParsed`/`invalidate`).
- S-5 (diagnostics unchanged) → Task 2 Step 5 + Task 8 regression test lock the 3/20/2/25 and 0/1/0/1 baselines.
- Architecture C (SymbolIndex + thin providers) → Tasks 4–8.
- §6 builtins full coverage → Task 3 + coverage test.
- §7 file structure → Tasks create exactly those files (fixtures reused per Global Constraints; noted deviation).
- §8 testing (unit only) → Tasks 1–8 unit tests; Extension Host fast-follow documented in Task 8 Step 8.
- Non-goals (`.dbc`/`.arxml`, param hints, Ext-Host tests) → respected; README notes the last two as fast-follows/limitations.

**2. Placeholder scan:** No TBD/TODO/"implement later"/"add error handling" — every code step contains complete code. The only "fast-follow" references describe explicitly-deferred scope, not missing implementation.

**3. Type consistency:** `DefLoc`, `RawCompletion`, `RawHover` are defined once (Task 4 / Task 5 / Task 6) and consumed unchanged by the providers (Task 8) and formatters (Task 7). `findDefinition` / `completionsAt` / `hoverAt` signatures match across definition (Tasks 4–6) and usage (Task 8). `DeclKind.member` is used consistently (Task 2 produces it; Task 5 `resolveMembers` reads `struct.children`; Task 6 `hoverAt` handles `DeclKind.member`). Line/col are 0-based everywhere; display adds `+1` only in `RawHover.location` (`d.line + 1`).

## Execution Handoff

Plan complete and saved to `capl-linter/docs/superpowers/plans/2026-07-31-capl-linter-ide-features.md`. Two execution options:

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.

**2. Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

Which approach?
