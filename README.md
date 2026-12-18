# CAPL Linter — VS Code Extension

Static analysis and IDE support for **CAPL** (Communication Access Programming Language, Vector CANoe / CANalyzer) files — `.can` and `.cin`.

The extension registers a `capl` language (TextMate grammar, 38 snippets, language configuration), publishes live diagnostics from **27 rules across 6 categories**, and provides Go to Definition, Completion, Hover and semantic call-site coloring backed by a shared multi-file `#include` symbol index.

## Features

- **Live diagnostics** — on open, on save (configurable), and as you type (debounced, 500 ms by default). The status bar shows error / warning / info counts (`$(check) CAPL 正常` when clean).
- **27 rules across 6 categories** (`SYN`, `TYP`, `UNU`, `SCP`, `LOG`, `CAP`) — see the table below. Messages are currently written in Chinese.
- **`#include` resolution** — `#include`d `.cin` files are parsed recursively (up to `includeMaxDepth`, default 10) and their symbols merged so scope / unused checks see them. Open, possibly unsaved editor buffers are used when available; edits to a `.cin` re-analyze the `.can` files that include it. Unresolved includes are reported as `UNU-003`.
- **`.vsysvar` validation** — `@Namespace::Var` references are checked against system variables declared in nearby `.vsysvar` XML files (`SCP-001`).
- **Go to Definition (F12 / Ctrl+Click)** — variables, functions, events, structs, enums; follows `#include` chains to the declaring file.
- **Completion** — globals, functions, events, built-in functions (83), types, keywords; struct members / enum values after `.` and functions after `(`.
- **Hover** — kind, type/signature and source location; built-in functions show a one-line description from `src/builtins.ts`.
- **Semantic call-site colors** — function call sites are colored by origin: built-in `#C586C0`, same-file function `#569CD6`, function imported via `#include` `#CE9178`.
- **Related-file watching** — saving or editing CANoe-related files (`.vsysvar`, `.sysvar`, `.dbc`, `.ldf`, `.arxml`, `.cfg`, `.cdd`, `.odx`, `.blf`, … — full list in `CANOE_FILE_EXTS` in `src/extension.ts`) re-analyzes open CAPL documents. Add your own extensions via `capl-linter.additionalWatchExtensions`.
- **Commands** — `CAPL: Analyze Current File` (`capl-linter.analyzeFile`), `CAPL: Clear All Diagnostics` (`capl-linter.clearDiagnostics`).

## Rules

| Category | Prefix | Rules |
| --- | --- | --- |
| Syntax errors | `SYN` | `SYN-002` unmatched bracket; `SYN-005` / `SYN-006` struct / enum definition missing trailing `};`; `SYN-010` CAPL keyword used as identifier; `SYN-013` invalid `message` declaration (missing ID / name, CAN ID > `0x7FF`); `SYN-014` invalid `_align` value (must be 1, 2, 4 or 8) |
| Type errors | `TYP` | `TYP-001` integer literal out of range / negative value assigned to unsigned type; `TYP-002` float literal assigned to integer type (truncation); `TYP-004` string assigned to numeric type |
| Unused code | `UNU` | `UNU-001` unused variable; `UNU-002` unused function; `UNU-003` unresolved `#include`; `UNU-004` unused struct; `UNU-005` unused enum; `UNU-008` unused local variable |
| Scope | `SCP` | `SCP-001` possibly undeclared variable / system variable `@Ns::Var` not defined in a `.vsysvar` file; `SCP-003` duplicate enum value name |
| Control flow | `LOG` | `LOG-001` switch case falls through (missing `break` / `return`); `LOG-003` empty function body; `LOG-004` timer never passed to `setTimer()`; `LOG-005` message never sent with `output()`; `LOG-006` suspicious infinite loop; `LOG-008` division by literal zero; `LOG-012` assignment `=` inside a condition |
| CAPL-specific | `CAP` | `CAP-001` `main()` will never be called (CAPL is event-driven) / no event handlers (`on …`) found; `CAP-002` local variable is STATIC by default (use `stack` to reinitialize per call); `CAP-003` both `float` and `double` used (identical in CAPL) |

### Example diagnostics

```
[Line 14] [TYP-001] 整数溢出：值 300 超出 byte 最大值 (255)
[Line 12] [UNU-001] 未使用的变量 'unusedVar' — 已声明但从未读取
[Line 47] [CAP-002] 局部变量 'localStatic' 默认为 STATIC（静态），跨调用持久化。使用 'stack int localStatic' 实现每次调用重新初始化。
```

Fixture snapshot (`npm run test:regression`): `test/fixtures/include.can` → 0 errors / 1 warning / 0 info; `test/fixtures/test.can` → 5 errors / 26 warnings / 2 info (33 total).

## Installation

### From source

```bash
git clone https://github.com/a984120978/capl-linter.git
cd capl-linter
npm install
npm run compile
```

### Run in VS Code

1. Open the folder in VS Code and press `F5` (`Run and Debug` → **Run Extension**)
2. In the **Extension Development Host** window, open a `.can` or `.cin` file
3. Diagnostics appear inline (squiggles), in the Problems panel, and as counts in the status bar

### Package as VSIX

```bash
npm install -g @vscode/vsce
vsce package
# produces capl-linter-<version>.vsix (currently 1.2.14)
code --install-extension capl-linter-1.2.14.vsix
```

## Configuration

All settings live under `capl-linter.*`:

| Setting | Default | Description |
| --- | --- | --- |
| `capl-linter.enableOnSave` | `true` | Analyze `.can` / `.cin` documents when saved |
| `capl-linter.enableOnType` | `true` | Analyze as you type (debounced) |
| `capl-linter.debounceMs` | `500` | Debounce delay in ms for on-type and related-file analysis |
| `capl-linter.showUnusedWarnings` | `true` | Show `UNU-xxx` warnings (also marked as Unnecessary in the editor) |
| `capl-linter.showInfoHints` | `true` | Show `info`-severity hints (e.g. `CAP-002`, `CAP-003`) |
| `capl-linter.resolveIncludes` | `true` | Recursively parse `#include`d `.cin` files to resolve external symbols |
| `capl-linter.includeSearchPaths` | `[]` | Extra directories searched for `#include` (and `.vsysvar`) files; relative to the including file or absolute |
| `capl-linter.includeMaxDepth` | `10` | Maximum recursion depth for nested `#include` resolution |
| `capl-linter.ideFeatures.enabled` | `true` | Register Go to Definition / Completion / Hover / semantic-token providers |
| `capl-linter.ideFeatures.builtinHints` | `true` | Declared setting; built-in hover/completion descriptions are currently always shown |
| `capl-linter.additionalWatchExtensions` | `[]` | Extra file extensions (e.g. `.txt`) whose save/edit re-analyzes open CAPL files |

## Development and Testing

```bash
npm run compile          # tsc -p ./  → out/
npm run test:unit        # mocha + ts-node: 18 spec files, 59 passing tests
npm run test:regression  # compile, then node out/test-runner.js on test/fixtures/
npm test                 # both of the above
```

Unit tests cover the lexer, symbol table, all six analyzers, the `SymbolIndex` (definition / completion / hover / call-site classification), include & `.vsysvar` resolution, snippets, and hover/completion formatting. `out/test-runner.js` prints the symbol table summary and diagnostics for `test/fixtures/include.can` and `test/fixtures/test.can`.

## Project Structure

```
capl-linter/
├─ package.json                     # extension manifest: language, grammar, snippets, commands, settings
├─ language-configuration.json      # brackets, auto-closing pairs, folding, indentation
├─ syntaxes/capl.tmLanguage.json    # TextMate grammar for CAPL
├─ snippets/capl.json               # 38 CAPL snippets
├─ src/
│  ├─ extension.ts                  # activation: diagnostics, commands, providers, file watching
│  ├─ lexer.ts                      # CAPL tokenizer (28 token types)
│  ├─ symbolTable.ts                # declarations / usages / scopes / built-in function set
│  ├─ symbolIndex.ts                # multi-file symbol cache: definition, completion, hover, call sites
│  ├─ includeResolver.ts            # recursive #include resolution (live editor text aware)
│  ├─ sysvarResolver.ts             # parses .vsysvar XML for @Namespace::Var validation
│  ├─ builtins.ts                   # built-in function descriptions (hover/completion)
│  ├─ test-runner.ts                # CLI: analyze fixture files, print diagnostics
│  ├─ analyzers/
│  │  ├─ syntax.ts                  # SYN-xxx (Diag interface)
│  │  ├─ type.ts                    # TYP-xxx
│  │  ├─ unused.ts                  # UNU-xxx
│  │  ├─ scope.ts                   # SCP-xxx
│  │  ├─ controlFlow.ts             # LOG-xxx
│  │  └─ capl.ts                    # CAP-xxx
│  └─ providers/
│     ├─ definitionProvider.ts      # Go to Definition
│     ├─ completionProvider.ts      # Completion after '.' / '(' / identifiers
│     ├─ hoverProvider.ts           # Hover
│     ├─ semanticColorProvider.ts   # function call-site coloring
│     └─ format.ts                  # hover body / completion detail formatters
├─ test/
│  ├─ *.test.ts                     # mocha specs (ts-node, transpile-only)
│  └─ fixtures/                     # .can / .cin fixtures (test.can, include.can, chain, cycles, types.cin, …)
├─ docs/superpowers/                # design specs & implementation plan (dev notes, excluded from VSIX)
└─ out/                             # compiled JS (git-ignored)
```

## Known Limitations

- **No DBC / ARXML symbol resolution.** Signals and messages defined in databases (e.g. `$VehicleSpeed`, `EngineData`) are not looked up, so `SCP-001` may flag them. Disable the warning for such files or keep `resolveIncludes` on for `.cin` symbols.
- **Type checks are syntactic, not inferential.** Only literal initializers (`TYP-001`, `TYP-002`) and direct string-to-numeric assignments (`TYP-004`) are checked; variable-to-variable type mismatches are not analyzed.
- **Member completion is best-effort.** It needs the receiver variable's declared type to be a known `struct` / `enum`; complex expressions such as `getSignal().member` return no completions.
- **Diagnostics are per open document** and written in Chinese.
- **`capl-linter.ideFeatures.builtinHints`** is declared in the settings schema but not yet read by the code.
- **No VS Code extension-host integration tests** — verification is mocha unit tests plus the fixture CLI.

## License

MIT
