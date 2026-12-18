# Function-Call Coloring by Origin — Design Spec (mini)

- **Date:** 2026-07-31
- **Project:** `capl-linter` VSCode extension
- **Branch:** `feat/func-call-colors` (off `aa1af7b` on `main`)
- **Goal:** In `.can`/`.cin` files, color **function call-site identifiers** by their origin:
  - **built-in functions** → purple `#C586C0`
  - **functions defined in the current file** → blue `#569CD6`
  - **functions imported via `#include`** → orange `#CE9178`

## Decisions (confirmed with user)

- **Fixed hex, not theme-bound.** Colors are fixed values (VSCode Dark+ palette; deep-color-theme-optimized — light themes may look dim; accepted tradeoff).
- **Call sites only.** Function *definition* sites (`void foo(...) {...}` header) are NOT colored; only call sites (`foo(...)` where `foo` is a known function and the position is not its definition).
- **Functions only.** Variables/events/structs are not in scope (YAGNI).

## Approach: Semantic Tokens

Reuse the existing `SymbolIndex` (already classifies identifiers as builtin / same-file / external via `lookupName` + `BUILTIN_FUNCTIONS`).

### New pure-logic method: `SymbolIndex.getCallSiteClassifications(file): { line, char, length, type }[]`

- No `vscode` import (unit-testable).
- Walk `entry.tokens`; for each `identifier` token followed by `(` (skipping whitespace) = a call candidate:
  - **Exclude definition sites**: if the token's `line`/`col` matches a `table.functions[].line/col`, skip (it's the definition header).
  - Classify:
    - `BUILTIN_FUNCTIONS.has(name)` → type `capl.builtin`
    - else `lookupName(name)` → first `DefLoc` with `kind === DeclKind.function`:
      - if `DefLoc.file === entry.absPath` → `capl.local.function`
      - else → `capl.imported.function`
    - if no function `DefLoc` found → skip (not a known function call).

### New provider: `src/providers/semanticColorProvider.ts`

`SemanticColorProvider implements vscode.DocumentSemanticTokensProvider`, constructed with the shared `index`.
- `legend = new vscode.SemanticTokensLegend(['capl.builtin','capl.local.function','capl.imported.function'])`
- `provideDocumentSemanticTokens(doc)` (async): `await index.ensureParsed(doc.uri.fsPath)`; call `index.getCallSiteClassifications(doc.uri.fsPath)`; map each `{line,char,length,type}` to a semantic token (delta-encoded). Return `new vscode.SemanticTokens(uint32[], legend)`.

### Wiring (`extension.ts`)

Inside the existing `ideFeatures.enabled` block, after the other providers:
`vscode.languages.registerDocumentSemanticTokensProvider(sel, new SemanticColorProvider(index), legend)` — reuse the already-constructed `index`.

### `package.json`

Add to `contributes`:
```json
"semanticTokenColors": {
  "caplBuiltin": "#C586C0",
  "*.capl.local.function": "#569CD6",
  "*.capl.imported.function": "#CE9178"
}
```
No `activationEvents` change (`onLanguage:capl` already present).

## Testing

Unit test (no vscode) for `getCallSiteClassifications`:
- On `include.can`: `getVehicleSpeed()` → `capl.imported.function`; `setEngineRPM()` → `capl.imported.function`; `write()` → `capl.builtin`.
- On `test.can`: a same-file-defined function's call site → `capl.local.function`; a builtin call → `capl.builtin`.
- Definition sites (e.g. `long getVehicleSpeed()` in types.cin, `void setEngineRPM(...)` in test.can) are NOT in the classification list.

Existing 25 unit tests + regression baseline (test.can 3/20/2/25, include.can 0/1/0/1) must stay green.

## Out of scope

- Definition-site coloring, variable/event coloring, theme-aware palettes.
