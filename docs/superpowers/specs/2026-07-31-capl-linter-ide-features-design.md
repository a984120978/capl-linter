# capl-linter IDE Features — Design Spec

- **Date:** 2026-07-31
- **Project:** `capl-linter` VSCode extension (existing: CAPL static analysis, 65 rules)
- **Scope:** Add three IDE/language-service features — **Go to Definition**, **Completion**, **Hover** — with **cross-`#include`** symbol resolution.
- **Architecture:** Approach C — a shared `SymbolIndex` service backing three thin VSCode providers.

---

## 1. Goal & Success Criteria

Bring `capl-linter` from "diagnostics only" to a usable language-service experience for CAPL (`.can`/`.cin`):

- **S-1** F12 / Ctrl+Click on a user symbol jumps to its declaration, including when the declaration lives in a `#include`d `.cin` file (VSCode opens that file at the right line/col).
- **S-2** Typing offers completions for globals, user functions, events, built-in functions, types, and keywords; `var.member` after a struct/enum-typed variable completes struct members / enum values.
- **S-3** Hovering an identifier shows its kind, type/signature, and source location (`file:line`); built-in functions show a one-line description.
- **S-4** The three features share one cached multi-file symbol index; no per-keystroke re-parse of the include chain.
- **S-5** Existing 65-rule diagnostics and the `test-runner.ts` CLI regression still pass unchanged (providers are additive).

Non-goals (Phase 1):
- `.dbc`/`.arxml` symbolic database resolution (`EngineData`, `$VehicleSpeed`) — remains a known limitation; not in this spec.
- Signature/parameter *hints* after `(` — fast-follow after Phase 1.
- Extension Host (vscode-test) integration tests — fast-follow; Phase 1 is unit-tested only.

---

## 2. Architecture: `SymbolIndex`

New module `src/symbolIndex.ts` — a class that owns a per-file cache and serves all three providers. It has **no VSCode dependency in its pure-logic core**; it works on text + file paths and returns plain `DefLoc` objects that providers map to `vscode.Location` / `CompletionItem` / `Hover`. This keeps the core unit-testable without VSCode.

### 2.1 Cache model

```
FileEntry {
  mtimeMs: number;
  text: string;
  tokens: Token[];
  symbolTable: SymbolTable;     // from buildSymbolTable()
  includes: { raw: string; resolved?: string };  // resolved = absolute path or undefined (unresolved)
}

SymbolIndex {
  cache: Map<absPath, FileEntry>;
  // reverse map: which files #include a given file -> invalidate dependents on edit
  includers: Map<absPath, Set<absPath>>;
}
```

### 2.2 Key change from today

`includeResolver` currently only collects *names* into `includedSymbols` (name -> absolute source path). To jump to a *precise* line/col, `SymbolIndex` must **fully parse each included `.cin`** and cache its `SymbolTable`. So the index parses the current file + every reachable include, caches each by `path+mtime`, and a name lookup returns `{file, line, col, kind, type}` — reusing `buildSymbolTable` and `lexer` as-is.

### 2.3 Operations

| Method | Behavior |
|--------|----------|
| `ensureParsed(uri)` | Parse the doc + follow its `#include` chain (respecting `includeMaxDepth` and search paths from settings); fully parse each included file; populate cache + `includers` reverse map. |
| `invalidate(uri)` | Drop the edited file's cache entry and, via `includers`, every file that (transitively) includes it. |
| `refreshIfStale(uri)` | On query, if `mtime` changed on disk for a cached included file, re-parse lazily. |
| `findDefinition(name, fromUri): DefLoc[]` | Search current file's globals/functions/events/structs/enums/enumValues + all `#include`d files' symbols. Return `{file, line, col, kind, type}` per match. |
| `completionsAt(uri, pos): RawCompletion[]` | Context-aware candidates (see §4). |
| `hoverAt(uri, pos): RawHover \| null` | Returns the symbol's display fields (see §5). |

### 2.4 Lifecycle wiring (`extension.ts`)

- Instantiate **one** `SymbolIndex` at activation (on `onLanguage:capl`).
- `onDidChangeTextDocument` -> `index.invalidate(uri)`.
- `onDidSaveTextDocument` -> `index.invalidate(uri)` (so mtime reparse picks up).
- Register the three providers with `vscode.languages.register*Provider({ scheme:'file', language:'capl' }, provider)`, each constructed with the shared `index`.
- Existing diagnostics path stays as-is (it already builds its own per-file `SymbolTable`). A follow-up may have the linter consume the index too; out of scope here.

### 2.5 Settings additions (`package.json`)

| Setting | Default | Description |
|---------|---------|-------------|
| `capl-linter.ideFeatures.enabled` | `true` | Master switch for definition/completion/hover providers |
| `capl-linter.ideFeatures.builtinHints` | `true` | Show built-in function descriptions in hover/completion |

(Existing `includeSearchPaths`, `includeMaxDepth`, `resolveIncludes` are reused as-is.)

---

## 3. Definition Provider (`providers/definitionProvider.ts`)

- **Trigger:** F12 / Ctrl+Click / context menu → Go to Definition.
- **Flow:**
  1. Resolve the identifier token under the cursor from the index's token stream for the active doc.
  2. `index.findDefinition(name, uri)` across current file + `#include`d files.
  3. Map each `DefLoc` to `vscode.Location` (`Uri.file(file)`, new `Position(line, col)`).
- **Built-in functions:** `findDefinition` returns no location for them (no source) → VSCode shows "No definition found"; their info surfaces via hover.
- **Shadowing / multiple matches:** return all `Location`s; VSCode offers a picker.
- **Member access (after `.`):** definition on a struct member / enum value resolves to the member's declaration site inside its struct/enum decl.
- **Empty result:** return `null` (so VSCode's "no definition" behavior applies; never fabricate a location).

---

## 4. Completion Provider (`providers/completionProvider.ts`)

- **Trigger chars:** `.` and `(` (plus VSCode's default word-trigger while typing).
- **Context resolver** inspects the token stream before the cursor to pick a branch:

  | Context | Candidates |
  |---------|------------|
  | `ident.` where `ident` is a **struct-typed** variable | that struct's `children` (members: name + type) |
  | `ident.` where `ident` is an **enum-typed** variable | that enum's values |
  | `func(` | (Phase 1) complete the function name only; parameter *hints* are a fast-follow |
  | Top-level / general typing | globals, user functions, events, **built-in functions**, types (`byte/word/int/long/dword/qword/char/float/double/int64`), keywords |

- **Member resolution:** uses `symbolTable`'s `type` field on the variable to locate the matching `struct`/`enum` decl (matching by `name`), then lists `children`. If the type cannot be resolved (e.g. return value of a built-in, or complex expression), return **no completions** rather than guessing — avoids false suggestions.
- **Built-ins:** from `BUILTIN_FUNCTIONS` (see §6 builtins table); surfaced as `CompletionItemKind.Function` with detail `(built-in)`.
- **No filtering by prefix:** VSCode does fuzzy matching against the typed prefix; we provide the candidate list and let VSCode filter.

---

## 5. Hover Provider (`providers/hoverProvider.ts`)

- **Trigger:** mouse hover over an identifier.
- **Content per kind** (MarkdownString):

  | Symbol | Hover text |
  |--------|------------|
  | Variable | `(var) name : type` + `at file:line` |
  | Function | `(function) name(params) : returnType` + `at file:line` |
  | Event | `(event) on name` + `at file:line` |
  | Struct | `(struct) name` + `N members` + `at file:line` |
  | Enum | `(enum) name` + `N values` + `at file:line` |
  | Enum value | `(enum value) name = N` + `of <enum>` |
  | Built-in function | `(built-in) name(...)` + one-line description from `builtins.ts` |

- **Cross-file:** hover over a symbol declared in an included `.cin` resolves and shows `at <included-file>:line` via the same `findDefinition` lookup.
- **No symbol found:** return `null` (silent — no false tooltip).
- **Built-in doc table:** new `src/builtins.ts` keyed by function name -> one-line description. Covers **all** ~81 entries currently in `BUILTIN_FUNCTIONS` in one pass (see §6).

---

## 6. `builtins.ts` — Built-in Function Documentation

A single source of truth: `Record<string, string>` mapping each built-in function name to a concise one-line description. **Must cover every entry currently in `BUILTIN_FUNCTIONS` (~81 functions, no exceptions).** The binding coverage requirement is asserted by unit test §8-#10. These names fall into the following categories (list is illustrative, not a minimum subset):

- I/O & timing: `setTimer`, `cancelTimer`, `timeThisTimer`, `getTimeNow`, `getTimeNowNS`, `timeNow`, `timeNowNS`
- Math: `abs`, `pow`, `sqrt`, `sin`, `cos`, `tan`
- String/mem: `strlen`, `strcpy`, `strncpy`, `strcmp`, `strnicmp`, `snprintf`, `memcpy`, `memcpy_h2n`, `memcpy_n2h`, `memcmp`
- Logging: `write`, `output`, `runError`
- Test Feature Set: `testWait`, `testStartParallel`, `testStart`, `testStep`, `testStepPass`, `testStepFail`, `testStepPending`, `testGroupBegin`, `testGroupEnd`, `testCaseStart`, `testCaseEnd`, `testCaseTitle`, `testCaseComment`, `setTestCaseResult`, `testAddValue`
- DB lookups: `lookupMessage`, `lookupNode`, `lookupPdu`, `lookupSignal`, `lookupFrFrame`, `lookupFrPDU`, `lookupServiceSignal`, `elCount`
- Sysvars: `sysGetVariableLong`, `sysSetVariableLong`, `sysGetVariableFloat`, `sysSetVariableFloat`, `sysGetVariableString`, `sysSetVariableString`, `sysGetVariableLongLong`, `sysSetVariableLongLong`, `sysGetVariableLongArray`, `sysSetVariableLongArray`, `sysGetVariableFloatArray`, `sysSetVariableFloatArray`, `sysGetVariableData`, `sysSetVariableData`, `sysGetVariableTimeNS`, `sysGetSystemVariableTimeNS`
- Signal/IL: `getValue`, `setValue`, `setSignal`, `getSignal`, `ilControlStart`, `ilControlStop`
- Diag: `diagSendRequest`, `diagSendRequestNoResponse`, `diagGetLastResponse`, `diagGetLastRequest`
- FlexRay: `frSetConfiguration`, `frGetConfiguration`
- Misc: `lock`, `unlock`, `stop`, `break_`, `mostInit`, `mostShutdown`

`BUILTIN_FUNCTIONS` (in `symbolTable.ts`) remains the membership set; `builtins.ts` adds the *descriptions*. If a built-in is in the set but missing a description, hover still works (shows signature without prose); a unit test asserts every `BUILTIN_FUNCTIONS` entry has a doc entry.

---

## 7. File structure

**New files:**
```
src/
  symbolIndex.ts            # SymbolIndex class + cache + reverse-include map + pure-logic queries
  builtins.ts               # BUILTIN_FUNCTIONS name -> one-line description (covers all ~80)
  providers/
    definitionProvider.ts   # DefinitionProvider (thin: index -> vscode.Location[])
    completionProvider.ts   # CompletionProvider (thin + member resolver helper)
    hoverProvider.ts         # HoverProvider (thin)
test/
  fixtures/
    main_with_include.can   # #includes "defs.cin"; references symbols declared there
    defs.cin                # declares globals, a struct, an enum, functions used by main
  symbolIndex.test.ts        # unit tests for SymbolIndex (no VSCode)
```

**Modified files:**
- `src/extension.ts` — instantiate `SymbolIndex`; wire invalidation on change/save; register the three providers (gated by `ideFeatures.enabled`); keep diagnostics path untouched.
- `package.json` — bump `version` `1.0.0` -> `1.1.0`; add the two `ideFeatures.*` settings; update README feature list + "Known Limitations".
- `README.md` — document the three features, settings, and remaining limitation (`.dbc`/`.arxml` still unresolved).

---

## 8. Testing strategy (Phase 1: unit only)

**Unit (no VSCode) — `test/symbolIndex.test.ts`** over `main_with_include.can` + `defs.cin`:

1. `findDefinition('SomeGlobal')` -> `defs.cin` at the declared line/col.
2. `findDefinition('SomeFunc')` -> `defs.cin`.
3. `findDefinition('LocalVar')` -> current file (local scope).
4. `findDefinition('write')` (built-in) -> empty (no location).
5. `completionsAt` after `structVar.` -> the struct's member names with types.
6. `completionsAt` after `enumVar.` -> the enum's values.
7. `completionsAt` top-level -> contains globals + built-ins + types.
8. `hoverAt('SomeFunc')` -> function signature + `at defs.cin:N`.
9. `hoverAt('write')` -> `(built-in) write(...)` + description from `builtins.ts`.
10. `builtins.ts` coverage test: every name in `BUILTIN_FUNCTIONS` has a `builtins` entry.
11. Cache invalidation: edit text -> `invalidate` -> next query re-parses; reverse-dependency invalidation drops includers.
12. Unresolved include: a `#include "missing.cin"` does not crash; its names simply aren't found.

**Regression:** existing `test-runner.ts` CLI over `test/fixtures/test.can` (25 expected diagnostics) must still pass unchanged.

**Fast-follow (not Phase 1):** Extension Host integration via `@vscode/vscode-test` — open `main_with_include.can`, F12 on a `defs.cin` symbol, assert `Location.uri` points to `defs.cin`.

---

## 9. Design-for-isolation notes

- `SymbolIndex` pure-logic core (parsing, caching, `findDefinition`/`completionsAt`/`hoverAt`) has **no `vscode` import** — returns plain `DefLoc`/`RawCompletion`/`RawHover` shapes. This is the seam that is unit-tested.
- Providers depend only on the index + `vscode` APIs; they are thin mappers (≤ ~50 lines each expected).
- `builtins.ts` is a pure data module — independently testable for coverage.

---

## 10. Open items / risks

- **Member type resolution** is best-effort (only literal-initializer-typed variables). Complex expressions (`getSignal().member`) return no completions by design — acceptable for v1.
- **Large include chains:** `includeMaxDepth` (default 10) bounds recursion; cached by mtime so steady-state cost is low.
- **Encoding:** existing code reads files with the project's existing approach; CAPL files may be GBK on Windows — reuse whatever `includeResolver` already does (do not introduce a new reader path). Verify during implementation.
