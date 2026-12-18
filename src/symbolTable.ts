/**
 * CAPL Symbol Table - Tracks declarations, usages, and scopes for static analysis.
 */
import { Token, TokenType } from './lexer';

export enum DeclKind {
    variable,
    function,
    event,
    struct_,
    enum_,
    enumValue,
    param,
    member,
    include_
}

export interface SymbolDecl {
    kind: DeclKind;
    name: string;
    type?: string;
    line: number;
    col: number;
    scope: ScopeName;
    used: number;
    usedLines: number[];
    children?: SymbolDecl[];
}

export type ScopeName = 'global' | 'local';

export interface SymbolTable {
    includes: SymbolDecl[];
    globals: SymbolDecl[];
    functions: SymbolDecl[];
    events: SymbolDecl[];
    structs: SymbolDecl[];
    enums: SymbolDecl[];
    enumValues: SymbolDecl[];
    locals: Map<SymbolDecl, SymbolDecl[]>;
    /** All local variable names (from all functions/events), for cross-function lookup */
    allLocalNames: Set<string>;
    usages: Map<number, string>;
    allNames: Set<string>;
    /** Symbols contributed by #included files (name -> absolute source path).
     *  Populated by resolveIncludes(); safe to iterate even when empty. */
    includedSymbols: Map<string, string>;
    /** Per-include-file set of symbol names contributed by that file.
     *  Used by UNU-003 to mark an include as "used" when any of its symbols are referenced. */
    includesByFile: Map<string, Set<string>>;
    /** Includes whose files could not be read (file not found / permission). */
    unresolvedIncludes: Set<string>;
    /** System variables from .vsysvar files, stored as lowercased "namespace::varname".
     *  Populated by resolveSysvars(); safe to iterate even when empty. */
    sysvars: Set<string>;
}

/** Built-in CAPL functions that should NOT trigger "undeclared" warnings. */
export const BUILTIN_FUNCTIONS = new Set([
    'write', 'output', 'setTimer', 'cancelTimer', 'timeThisTimer',
    'runError', 'elCount', 'abs', 'pow', 'sqrt', 'sin', 'cos', 'tan',
    'strlen', 'strcpy', 'strncpy', 'strcmp', 'strnicmp', 'snprintf',
    'memcpy', 'memcpy_h2n', 'memcpy_n2h', 'memcmp',
    'testWait', 'testStartParallel', 'testStart',
    'testStep', 'testStepPass', 'testStepFail', 'testStepPending',
    'testGroupBegin', 'testGroupEnd', 'testCaseStart', 'testCaseEnd',
    'testCaseTitle', 'testCaseComment',
    'lookupMessage', 'lookupNode', 'lookupPdu', 'lookupSignal',
    'lookupFrFrame', 'lookupFrPDU', 'lookupServiceSignal',
    'sysGetVariableLong', 'sysSetVariableLong',
    'sysGetVariableFloat', 'sysSetVariableFloat',
    'sysGetVariableString', 'sysSetVariableString',
    'sysGetVariableLongLong', 'sysSetVariableLongLong',
    'sysGetVariableLongArray', 'sysSetVariableLongArray',
    'sysGetVariableFloatArray', 'sysSetVariableFloatArray',
    'sysGetVariableData', 'sysSetVariableData',
    'sysGetVariableTimeNS', 'sysGetSystemVariableTimeNS',
    'getValue', 'setValue', 'setSignal', 'getSignal',
    'getTimeNow', 'getTimeNowNS', 'timeNow', 'timeNowNS',
    'lock', 'unlock', 'ilControlStart', 'ilControlStop',
    'stop', 'break_', 'setTestCaseResult', 'testAddValue',
    'diagSendRequest', 'diagSendRequestNoResponse',
    'diagGetLastResponse', 'diagGetLastRequest',
    'frSetConfiguration', 'frGetConfiguration',
    'mostInit', 'mostShutdown'
]);

/** Type size in bytes for overflow checking */
export const TYPE_SIZE: Record<string, number> = {
    byte: 1, word: 2, dword: 4, qword: 8,
    int: 2, long: 4, int64: 8, char: 1,
    float: 8, double: 8
};

/** Signed integer ranges */
export const SIGNED_MIN: Record<string, number> = {
    int: -32768, long: -2147483648, int64: -9223372036854775808, char: -128
};
export const SIGNED_MAX: Record<string, number> = {
    int: 32767, long: 2147483647, int64: 9223372036854775807, char: 127
};
/** Unsigned integer max values */
export const UNSIGNED_MAX: Record<string, number> = {
    byte: 255, word: 65535, dword: 4294967295, qword: 18446744073709551615
};

/** Build a symbol table from tokens */
export function buildSymbolTable(tokens: Token[]): SymbolTable {
    const table: SymbolTable = {
        includes: [],
        globals: [],
        functions: [],
        events: [],
        structs: [],
        enums: [],
        enumValues: [],
        locals: new Map(),
        allLocalNames: new Set(),
        usages: new Map(),
        allNames: new Set(),
        includedSymbols: new Map(),
        includesByFile: new Map(),
        unresolvedIncludes: new Set(),
        sysvars: new Set()
    };

    let i = 0;

    function peek(offset = 0): Token | undefined {
        return tokens[i + offset];
    }

    function advance(): Token | undefined {
        return tokens[i++];
    }

    function isType(t?: Token): boolean {
        if (!t) { return false; }
        // `const` is a declaration modifier, not a type, but treating it as a declaration
        // starter lets `const name = val` and `const type name = val` flow into parseType.
        if (t.type === TokenType.type || t.value === 'struct' ||
            t.value === 'enum' || t.value === 'const') {
            return true;
        }
        // user-defined struct/enum names (declared earlier in the file) are usable as types,
        // e.g. `DoorInfo gDoors[4];` or `int lockDoor(DoorId which, ...)`.
        return t.type === TokenType.identifier && isUserTypeName(t.value);
    }

    /** True if `name` is a struct/enum type already declared earlier in the file. */
    function isUserTypeName(name: string): boolean {
        return table.structs.some(s => s.name === name) || table.enums.some(e => e.name === name);
    }

    /** Mark a user struct/enum type name as used (so UNU-004/UNU-005 don't fire when it is
     *  only used as a variable/parameter type, never as a bare identifier). */
    function markTypeUsed(name: string): void {
        const s = table.structs.find(x => x.name === name);
        if (s) { s.used++; }
        const e = table.enums.find(x => x.name === name);
        if (e) { e.used++; }
    }

    /** True for the lookahead of a `message <id> <var>` local declaration:
     *  `message 0x100 x`, `message 0x100x x`, `message EngineData x`, `message * x`.
     *  Needed because the local-decl matcher otherwise requires `type <identifier>` directly,
     *  but `message` declarations have an ID token between the type and the variable name. */
    function isMessageVarDeclLookahead(bt: Token | undefined, p1: Token | undefined): boolean {
        return !!bt && bt.value === 'message' && !!p1 &&
            (p1.type === TokenType.number || p1.type === TokenType.hexNumber ||
             p1.type === TokenType.identifier || p1.value === '*');
    }

    /** True if the token at `i` starts a typeless function definition:
     *  `funcname ( params ) {` -- identifier, openParen, ...matching closeParen, openBrace.
     *  CAPL allows omitting the return type; the '{' after the param list is what
     *  distinguishes a definition from a call (e.g. `clearDTC() {` vs `clearDTC();`). */
    function isTypelessFuncDef(): boolean {
        if (peek()?.type !== TokenType.identifier) { return false; }
        if (peek(1)?.type !== TokenType.openParen) { return false; }
        let depth = 0;
        let k = 1; // index of the openParen (relative to i)
        while (i + k < tokens.length) {
            const tk = tokens[i + k];
            if (tk.type === TokenType.openParen) { depth++; }
            else if (tk.type === TokenType.closeParen) {
                depth--;
                if (depth === 0) {
                    return tokens[i + k + 1]?.type === TokenType.openBrace;
                }
            }
            k++;
        }
        return false;
    }

    /** Advance past array brackets and initializer(s) up to (not consuming) the next
     *  ';' or ',' at the current brace depth. Brace-delimited initializers
     *  (`={ a, b, c }`) contain commas that must NOT terminate the skip -- without this,
     *  a `byte buf[4092]={0x11, 78, ...}` declaration derails parsing of every later
     *  declaration in the block (SCP-001 false positives). */
    function skipInitializer(): void {
        let depth = 0;
        while (peek()) {
            const t = peek()!;
            if (depth === 0 && (t.type === TokenType.semicolon || t.type === TokenType.comma)) {
                return;
            }
            if (t.type === TokenType.openBrace) { depth++; }
            else if (t.type === TokenType.closeBrace) { depth--; }
            advance();
        }
    }

    function readTypeName(): string | null {
        const t = peek();
        if (t && (t.type === TokenType.identifier || t.type === TokenType.keyword)) {
            advance();
            return t.value;
        }
        return null;
    }

    function parseType(): string {
        let type = '';
        const t = peek();
        if (!t) { return type; }

        // const modifier: `const int x` or stand-alone `const x = 1` (CAPL infers the type
        // from the initializer). Consume `const` then parse the following type if present.
        let isConst = false;
        if (t.value === 'const') {
            isConst = true;
            advance();
        }

        const t2 = peek();
        if (t2 && (t2.value === 'struct' || t2.value === 'enum')) {
            type = advance()!.value;
            const name = readTypeName();
            if (name) { type += ' ' + name; }
        } else if (t2 && t2.type === TokenType.type) {
            type = advance()!.value;
            // message <id> var, message * var, or message <channel>.<id> var
            // (e.g. message 0x100 x, message EngineData x, message CAN2.0x760 x)
            if (type === 'message') {
                const next = peek();
                if (next && (next.type === TokenType.number ||
                    next.type === TokenType.hexNumber ||
                    next.type === TokenType.identifier ||
                    next.value === '*')) {
                    type += ' ' + advance()!.value;
                    // Channel.ID form: message CAN2.0x760 / message CAN1.EngineData
                    if (peek()?.type === TokenType.dot) {
                        const id = peek(1);
                        if (id && (id.type === TokenType.number ||
                                   id.type === TokenType.hexNumber ||
                                   id.type === TokenType.identifier)) {
                            advance(); // consume '.'
                            type += '.' + advance()!.value;
                        }
                    }
                }
            }
        } else if (t2 && t2.type === TokenType.identifier && isUserTypeName(t2.value)) {
            // user-defined struct/enum type name, e.g. `DoorInfo gDoors[4]` / `(DoorId which)`
            type = advance()!.value;
            markTypeUsed(type);
        }
        if (isConst) {
            type = type ? 'const ' + type : 'const';
        }
        return type;
    }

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
                    skipInitializer();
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

    // Scan for includes section
    if (peek()?.value === 'includes') {
        advance(); // 'includes'
        if (peek()?.type === TokenType.openBrace) {
            advance();
            while (peek() && peek()!.type !== TokenType.closeBrace) {
                if (peek()?.type === TokenType.directive && peek()!.value === 'include') {
                    const line = advance()!.start.line;
                    const filename = peek();
                    if (filename && filename.type === TokenType.string) {
                        advance();
                        table.includes.push({
                            kind: DeclKind.include_,
                            name: filename.value,
                            line, col: filename.start.character,
                            scope: 'global', used: 0, usedLines: []
                        });
                    }
                } else {
                    advance();
                }
            }
            if (peek()?.type === TokenType.closeBrace) { advance(); }
        }
    }

    // Main scan loop
    while (i < tokens.length) {
        const t = peek()!;

        // Global variables section
        if (t.value === 'variables') {
            advance();
            if (peek()?.type === TokenType.openBrace) {
                advance();
                while (peek() && peek()!.type !== TokenType.closeBrace) {
                    const cur = peek()!;
                    // Struct DEFINITION inside variables (struct Name { ... };).
                    // Distinguish from `struct Foo varName;` (variable declaration) by
                    // looking ahead: after `struct Name`, open brace = definition,
                    // identifier/semicolon/asterisk = declaration.
                    const isStructDefinition =
                        cur.value === 'struct' &&
                        peek(1)?.type === TokenType.identifier &&
                        peek(2)?.type === TokenType.openBrace;
                    if (isStructDefinition) {
                        advance();
                        const name = readTypeName();
                            if (name) {
                                const members = parseStructMembers();
                                table.structs.push({
                                    kind: DeclKind.struct_, name, line: cur.start.line,
                                    col: cur.start.character, scope: 'global', used: 0, usedLines: [],
                                    children: members
                                });
                                table.allNames.add(name);
                            }
                        continue;
                    }
                    // Enum DEFINITION inside variables (enum Name { ... };).
                    // Same lookahead: after `enum Name`, open brace = definition.
                    const isEnumDefinition =
                        cur.value === 'enum' &&
                        peek(1)?.type === TokenType.identifier &&
                        peek(2)?.type === TokenType.openBrace;
                    if (isEnumDefinition) {
                        advance();
                        const name = readTypeName();
                        if (name) {
                            table.enums.push({
                                kind: DeclKind.enum_, name, line: cur.start.line,
                                col: cur.start.character, scope: 'global', used: 0, usedLines: [],
                                children: []
                            });
                            if (peek()?.type === TokenType.openBrace) {
                                advance();
                                while (peek() && peek()!.type !== TokenType.closeBrace) {
                                    if (peek()?.type === TokenType.identifier) {
                                        const ev = advance()!;
                                        const enumVal: SymbolDecl = {
                                            kind: DeclKind.enumValue, name: ev.value,
                                            type: name, line: ev.start.line, col: ev.start.character,
                                            scope: 'global', used: 0, usedLines: []
                                        };
                                        table.enumValues.push(enumVal);
                                        table.structs.find(s => s.name === name)?.children?.push(enumVal);
                                    } else {
                                        advance();
                                    }
                                }
                                if (peek()?.type === TokenType.closeBrace) { advance(); }
                            }
                            if (peek()?.type === TokenType.semicolon) { advance(); }
                            table.allNames.add(name);
                        }
                        continue;
                    }
                    // Variable declaration (also handles `struct Foo var;` and `enum Bar var;`)
                    if (isType(cur)) {
                        const varLine = cur.start.line;
                        const varCol = cur.start.character;
                        const type = parseType();
                        while (peek() && peek()!.type === TokenType.identifier) {
                            const varToken = advance()!;
                            const decl: SymbolDecl = {
                                kind: DeclKind.variable, name: varToken.value,
                                type, line: varLine, col: varCol,
                                scope: 'global', used: 0, usedLines: []
                            };
                            table.globals.push(decl);
                            table.allNames.add(varToken.value);
                            // skip array brackets and initialization
                            skipInitializer();
                        }
                        if (peek()?.type === TokenType.semicolon) { advance(); }
                        else if (peek()?.type === TokenType.comma) { advance(); }
                        continue;
                    }
                    advance();
                }
                if (peek()?.type === TokenType.closeBrace) { advance(); }
            }
            continue;
        }

        // Event procedure: on <event_type> [name] { ... }
        if (t.type === TokenType.eventKeyword) {
            advance(); // 'on'
            const eventTypeTok = peek();
            if (eventTypeTok) {
                const evtLine = eventTypeTok.start.line;
                const evtCol = eventTypeTok.start.character;
                advance();
                const eventName = peek()?.type === TokenType.identifier ||
                                  peek()?.type === TokenType.number ||
                                  peek()?.type === TokenType.hexNumber
                    ? advance()!.value : eventTypeTok.value;

                // skip parameter until open brace
                while (peek() && peek()!.type !== TokenType.openBrace &&
                       peek()!.type !== TokenType.keyword &&
                       peek()!.type !== TokenType.type) { advance(); }

                const evtDecl: SymbolDecl = {
                    kind: DeclKind.event,
                    name: `${eventTypeTok.value} ${eventName}`,
                    type: eventTypeTok.value,
                    line: evtLine, col: evtCol,
                    scope: 'global', used: 1, usedLines: []
                };
                table.events.push(evtDecl);

                // Parse event handler body: collect usages and local variables
                // (mirrors the function body parser below)
                if (peek()?.type === TokenType.openBrace) {
                    advance();
                    let depth = 1;
                    while (i < tokens.length && depth > 0) {
                        const bt = peek()!;
                        if (bt.type === TokenType.openBrace) { depth++; }
                        if (bt.type === TokenType.closeBrace) {
                            depth--;
                            if (depth === 0) { advance(); break; }
                        }
                        // Local variable declarations within event handler
                        if (depth >= 1 && isType(bt) && (peek(1)?.type === TokenType.identifier || isMessageVarDeclLookahead(bt, peek(1)))) {
                            const isStack = bt.value === 'stack';
                            const varType = isStack ? parseType() : parseType();
                            while (peek() && peek()!.type === TokenType.identifier) {
                                const locTok = advance()!;
                                const local: SymbolDecl = {
                                    kind: DeclKind.variable, name: locTok.value,
                                    type: varType || 'auto',
                                    line: locTok.start.line, col: locTok.start.character,
                                    scope: 'local', used: 0, usedLines: []
                                };
                                table.allLocalNames.add(locTok.value);
                                table.allNames.add(locTok.value);
                                // skip to comma or semicolon
                                skipInitializer();
                            }
                            continue;
                        }
                        if (bt.type === TokenType.identifier) {
                            const name = bt.value;
                            table.usages.set(bt.start.offset, name);
                            // mark matching globals as used
                            for (const g of table.globals) {
                                if (g.name === name) { g.used++; g.usedLines.push(bt.start.line); }
                            }
                            for (const f of table.functions) {
                                if (f.name === name) { f.used++; f.usedLines.push(bt.start.line); }
                            }
                            for (const ev of table.enumValues) {
                                if (ev.name === name) { ev.used++; ev.usedLines.push(bt.start.line); }
                            }
                            for (const s of table.structs) {
                                if (s.name === name) { s.used++; s.usedLines.push(bt.start.line); }
                            }
                        }
                        advance();
                    }
                }
            }
            continue;
        }

        // Struct definition at file scope
        if (t.value === 'struct' && peek(1)?.type === TokenType.identifier) {
            advance(); // 'struct'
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
        }

        // Enum definition at file scope: enum Name { A, B, C };
        // We must capture both the enum name AND each value (A, B, C).
        if (t.value === 'enum' && peek(1)?.type === TokenType.identifier) {
            advance(); // 'enum'
            const name = readTypeName();
            if (name) {
                const enumDecl: SymbolDecl = {
                    kind: DeclKind.enum_, name, line: t.start.line, col: t.start.character,
                    scope: 'global', used: 0, usedLines: [], children: []
                };
                table.enums.push(enumDecl);
                table.allNames.add(name);
                // Parse enum values if body present
                if (peek()?.type === TokenType.openBrace) {
                    advance();
                    while (peek() && peek()!.type !== TokenType.closeBrace) {
                        if (peek()?.type === TokenType.identifier) {
                            const ev = advance()!;
                            const enumVal: SymbolDecl = {
                                kind: DeclKind.enumValue, name: ev.value,
                                type: name, line: ev.start.line, col: ev.start.character,
                                scope: 'global', used: 0, usedLines: []
                            };
                            table.enumValues.push(enumVal);
                            enumDecl.children?.push(enumVal);
                            table.allNames.add(ev.value);
                        } else {
                            advance();
                        }
                    }
                    if (peek()?.type === TokenType.closeBrace) { advance(); }
                }
                if (peek()?.type === TokenType.semicolon) { advance(); }
            }
            continue;
        }

        // Function definition: [type] funcname ( params ) { ... }
        // Also handles the typeless form `funcname ( params ) { ... }` (CAPL allows
        // omitting the return type; defaults to void).
        const typelessFunc = isTypelessFuncDef();
        if (typelessFunc ||
            ((t.type === TokenType.type || t.value === 'void' ||
              t.value === 'struct' || t.value === 'enum' ||
              t.type === TokenType.identifier) &&
             peek(1)?.type === TokenType.identifier &&
             (peek(2)?.type === TokenType.openParen ||
              peek(2)?.type === TokenType.asterisk))) {
            let retType: string;
            if (typelessFunc) {
                retType = 'void';
            } else {
                retType = advance()!.value;
                if (retType === 'struct' || retType === 'enum') {
                    if (peek()?.type === TokenType.identifier) {
                        retType += ' ' + advance()!.value;
                    }
                }
            }
            const funcTok = advance()!;
            if (peek()?.type === TokenType.openParen) {
                advance(); // (
                const params: SymbolDecl[] = [];
                // Parse parameters
                while (peek() && peek()!.type !== TokenType.closeParen) {
                    if (isType(peek())) {
                        const paramType = parseType();
                        if (peek()?.type === TokenType.identifier) {
                            const paramTok = advance()!;
                            params.push({
                                kind: DeclKind.param, name: paramTok.value,
                                type: paramType, line: paramTok.start.line,
                                col: paramTok.start.character,
                                scope: 'local', used: 0, usedLines: []
                            });
                            table.allLocalNames.add(paramTok.value);
                        }
                    } else if (peek()?.type === TokenType.ampersand ||
                               peek()?.type === TokenType.asterisk) {
                        advance();
                    } else {
                        advance();
                    }
                }
                if (peek()?.type === TokenType.closeParen) { advance(); }

                const fnDecl: SymbolDecl = {
                    kind: DeclKind.function, name: funcTok.value,
                    type: retType, line: funcTok.start.line,
                    col: funcTok.start.character,
                    scope: 'global', used: 0, usedLines: [],
                    children: params
                };
                table.functions.push(fnDecl);
                table.allNames.add(funcTok.value);

                // Parse function body for local variables and usages
                if (peek()?.type === TokenType.openBrace) {
                    advance();
                    let depth = 1;
                    while (i < tokens.length && depth > 0) {
                        const bt = peek()!;
                        if (bt.type === TokenType.openBrace) { depth++; }
                        if (bt.type === TokenType.closeBrace) {
                            depth--;
                            if (depth === 0) { advance(); break; }
                        }
                        // Local variable declarations
                        if (depth >= 1 && isType(bt) && (peek(1)?.type === TokenType.identifier || isMessageVarDeclLookahead(bt, peek(1)))) {
                            const localStackKw = bt.value;
                            const isStack = localStackKw === 'stack';
                            const varType = isStack ? parseType() : parseType();
                            while (peek() && peek()!.type === TokenType.identifier) {
                                const locTok = advance()!;
                                const local: SymbolDecl = {
                                    kind: DeclKind.variable, name: locTok.value,
                                    type: varType || 'auto',
                                    line: locTok.start.line, col: locTok.start.character,
                                    scope: 'local', used: 0, usedLines: []
                                };
                                params.push(local);
                                table.allNames.add(locTok.value);
                                skipInitializer();
                            }
                            continue;
                        }
                        // Track identifier usages
                        if (bt.type === TokenType.identifier) {
                            table.usages.set(bt.start.offset, bt.value);
                            // Also increment usage count on symbols
                            const name = bt.value;
                            for (const g of table.globals) {
                                if (g.name === name) { g.used++; g.usedLines.push(bt.start.line); }
                            }
                            for (const f of table.functions) {
                                if (f.name === name) { f.used++; f.usedLines.push(bt.start.line); }
                                for (const p of (f.children || [])) {
                                    if (p.name === name) { p.used++; p.usedLines.push(bt.start.line); }
                                }
                            }
                            for (const ev of table.enumValues) {
                                if (ev.name === name) { ev.used++; ev.usedLines.push(bt.start.line); }
                            }
                            for (const s of table.structs) {
                                if (s.name === name) { s.used++; s.usedLines.push(bt.start.line); }
                            }
                        }
                        advance();
                    }
                    table.locals.set(fnDecl, params);
                }
                continue;
            }
            // Not a function, put back conceptually by continuing
            continue;
        }

        // Track all identifier usages at global scope
        if (t.type === TokenType.identifier) {
            table.usages.set(t.start.offset, t.value);
            for (const g of table.globals) {
                if (g.name === t.value) { g.used++; g.usedLines.push(t.start.line); }
            }
            for (const ev of table.enumValues) {
                if (ev.name === t.value) { ev.used++; ev.usedLines.push(t.start.line); }
            }
        }
        advance();
    }

    return table;
}
