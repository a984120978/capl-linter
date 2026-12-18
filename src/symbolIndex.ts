/**
 * SymbolIndex — multi-file symbol cache backing definition/completion/hover.
 * Pure-logic core (no vscode import). Reads files as UTF-8 (same as includeResolver).
 */
import * as fs from 'fs';
import * as path from 'path';
import { tokenize, Token, TokenType } from './lexer';
import { buildSymbolTable, SymbolTable, SymbolDecl, DeclKind, BUILTIN_FUNCTIONS } from './symbolTable';
import { BUILTIN_DOCS } from './builtins';
import { findFile } from './includeResolver';

export interface DefLoc {
    name: string;
    file: string;     // absolute path
    line: number;    // 0-based
    col: number;     // 0-based
    kind: DeclKind;
    type?: string;
}

export interface RawCompletion {
    label: string;
    kind: 'function' | 'variable' | 'event' | 'struct' | 'enum' | 'enumValue'
        | 'type' | 'keyword' | 'builtin' | 'member';
    detail?: string;
    documentation?: string;
}

export interface RawHover {
    name: string;
    kind: string;          // human label
    signature?: string;
    location?: string;    // "file:line" (1-based for display)
    description?: string;
    isBuiltin: boolean;
}

const CAPL_TYPE_NAMES = ['byte', 'word', 'dword', 'qword', 'int', 'long', 'int64',
    'char', 'float', 'double', 'message', 'timer', 'msTimer'];
const CAPL_KEYWORD_NAMES = ['if', 'else', 'for', 'while', 'do', 'switch', 'case',
    'default', 'break', 'continue', 'return', 'void', 'struct', 'enum', 'on',
    'variables', 'includes', 'const', 'stack'];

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

    /** Classify function CALL-SITE identifiers by origin for semantic coloring.
     *  Returns one entry per `ident(` that is a known function call (NOT a definition site):
     *   - caplBuiltin           (built-in function)
     *   - caplLocalFunction    (defined in this file)
     *   - caplImportedFunction (defined in an #include'd file)
     *  (type names are dot-free — VSCode semanticTokenColors keys parse '.' as type/modifier separators) */
    getCallSiteClassifications(file: string): { line: number; char: number; length: number; type: string }[] {
        const entry = this.cache.get(path.resolve(file));
        if (!entry) { return []; }
        const tokens = entry.tokens;
        // definition-site positions ("line:col") of functions defined in THIS file -> exclude
        const defSites = new Set<string>();
        for (const fn of entry.table.functions) {
            defSites.add(`${fn.line}:${fn.col}`);
        }
        const out: { line: number; char: number; length: number; type: string }[] = [];
        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            // identifiers are call candidates; also keyword builtins (setTimer/output/elCount/...)
            // which the lexer classifies as TokenType.keyword (so the identifier-only check skipped them).
            const isIdent = tok.type === TokenType.identifier;
            const isBuiltinKw = tok.type === TokenType.keyword && BUILTIN_FUNCTIONS.has(tok.value);
            if (!isIdent && !isBuiltinKw) { continue; }
            // the next non-whitespace token must be '(' to be a call candidate
            let j = i + 1;
            while (j < tokens.length && tokens[j].type === TokenType.whitespace) { j++; }
            if (j >= tokens.length || tokens[j].type !== TokenType.openParen) { continue; }
            // skip the function's own definition header (e.g. `void foo(`)
            if (defSites.has(`${tok.start.line}:${tok.start.character}`)) { continue; }
            const name = tok.value;
            if (BUILTIN_FUNCTIONS.has(name)) {
                out.push({ line: tok.start.line, char: tok.start.character, length: name.length, type: 'caplBuiltin' });
                continue;
            }
            // keyword tokens beyond here are only builtins (handled above); user-defined functions are identifiers.
            if (!isIdent) { continue; }
            const fnDef = this.lookupName(entry, name).find(d => d.kind === DeclKind.function);
            if (!fnDef) { continue; } // not a known function
            const type = (fnDef.file === entry.absPath) ? 'caplLocalFunction' : 'caplImportedFunction';
            out.push({ line: tok.start.line, char: tok.start.character, length: name.length, type });
        }
        return out;
    }

    /** If the token sequence before (line,char) ends in `ident .` or `ident . field`,
     *  return the base `ident`; else null. */
    private memberContextBefore(tokens: Token[], line: number, char: number): Token | null {
        // Return the identifier immediately preceding the LAST dot before the cursor:
        //   `myState.`       -> myState  (complete struct members)
        //   `myState.speed`  -> myState  (still completing myState's members)
        //   `myState.speed.` -> speed    (speed is a scalar member -> resolveMembers returns [])
        //   `func().`        -> null     (`(` resets the chain)
        let pendingIdent: Token | null = null;  // most recent identifier; candidate base for a following dot
        let baseTok: Token | null = null;       // identifier immediately before the last dot
        let lastDot: Token | null = null;       // most recent dot, still pending if cursor right after it

        for (const tk of tokens) {
            const after = tk.start.line > line || (tk.start.line === line && tk.start.character >= char);
            if (after) { break; }

            if (tk.type === TokenType.whitespace) {
                continue;
            } else if (tk.type === TokenType.dot) {
                if (pendingIdent) {
                    baseTok = pendingIdent;   // identifier immediately before this dot
                    lastDot = tk;
                } else {
                    baseTok = null; lastDot = null;  // orphan dot (e.g. after `)`)
                }
                pendingIdent = null;
            } else if (tk.type === TokenType.identifier) {
                pendingIdent = tk;
                // do NOT clear base/lastDot: `myState.speed` (cursor in speed) keeps base=myState.
            } else {
                // any other token (parens, operators, punctuation, literals, keywords) breaks the chain
                baseTok = null; lastDot = null; pendingIdent = null;
            }
        }
        return (baseTok && lastDot) ? baseTok : null;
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

    // ---- internals ----

    private dropWithDependents(norm: string, seen: Set<string> = new Set()): void {
        if (seen.has(norm)) { return; } // cycle guard (e.g. A↔B mutual includes)
        seen.add(norm);
        this.cache.delete(norm);
        const parents = this.includers.get(norm);
        this.includers.delete(norm); // delete BEFORE recursing so back-edges don't stay live
        if (parents) {
            for (const p of [...parents]) { this.dropWithDependents(p, seen); }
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
