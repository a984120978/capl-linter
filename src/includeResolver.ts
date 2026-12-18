/**
 * CAPL Include Resolver — Recursively reads included .cin files, builds
 * their symbol tables, and merges declared symbols back into the main
 * table's `includedSymbols` map so scope/unused analyzers can resolve them.
 */
import * as fs from 'fs';
import * as path from 'path';
import { tokenize } from './lexer';
import { buildSymbolTable, SymbolTable } from './symbolTable';

export interface ResolverOptions {
    /** Maximum recursion depth (default 10). Prevents stack overflow on cycles. */
    maxDepth?: number;
    /** Extra directories to search for included files (relative to basePath or absolute). */
    searchPaths?: string[];
    /** Optional override to read an included file's text - e.g. the live (possibly unsaved)
     *  text of an open editor, so edits to a .cin are seen immediately by the including .can.
     *  Return null (or throw) to fall back to reading from disk. */
    fileReader?: (absPath: string) => Promise<string | null>;
}

/**
 * Walk every `#include` in the given table, parse each referenced file,
 * and register its top-level declarations into `table.includedSymbols`.
 *
 * Side effects on `table`:
 *  - `table.includedSymbols.set(name, sourcePath)` for each declared name
 *  - `table.includesByFile.set(filename, Set<names>)` per include file
 *  - `table.unresolvedIncludes.add(filename)` if file cannot be read
 *
 * This is async because it reads files off disk.
 */
export async function resolveIncludes(
    table: SymbolTable,
    basePath: string,
    options: ResolverOptions = {}
): Promise<void> {
    const maxDepth = options.maxDepth ?? 10;
    const searchPaths = options.searchPaths ?? [];

    // Ensure the new fields exist even if caller forgot
    table.includedSymbols = table.includedSymbols ?? new Map<string, string>();
    table.includesByFile = table.includesByFile ?? new Map<string, Set<string>>();
    table.unresolvedIncludes = table.unresolvedIncludes ?? new Set<string>();

    const visited = new Set<string>(); // absolute paths already parsed in this walk

    async function resolveOne(filename: string, depth: number, fromBase: string): Promise<Set<string>> {
        const contributed = new Set<string>();
        if (depth > maxDepth) { return contributed; }

        const resolved = await findFile(filename, fromBase, searchPaths);
        if (!resolved) {
            table.unresolvedIncludes!.add(filename);
            return contributed;
        }
        const norm = path.resolve(resolved);
        if (visited.has(norm)) { return contributed; } // cycle — bail
        visited.add(norm);

        let content: string | null = null;
        if (options.fileReader) {
            try { content = await options.fileReader(resolved); } catch { /* fall back to disk */ }
        }
        if (content === null) {
            try {
                content = await fs.promises.readFile(resolved, 'utf-8');
            } catch {
                table.unresolvedIncludes!.add(filename);
                return contributed;
            }
        }

        let sub: SymbolTable;
        try {
            sub = buildSymbolTable(tokenize(content));
        } catch {
            // Malformed include: treat as unresolved rather than crash
            table.unresolvedIncludes!.add(filename);
            return contributed;
        }

        // Harvest every declared name from the sub-table
        const harvest: { name: string }[] = [
            ...sub.globals,
            ...sub.functions,
            ...sub.structs,
            ...sub.enums,
            ...sub.enumValues
        ];

        for (const sym of harvest) {
            contributed.add(sym.name);
            table.includedSymbols!.set(sym.name, norm);
        }
        for (const name of sub.allLocalNames) {
            contributed.add(name);
            table.includedSymbols!.set(name, norm);
        }
        table.includesByFile!.set(filename, contributed);

        // Recurse into nested includes, but resolve relative to the included file's dir
        const nestedBase = path.dirname(resolved);
        for (const nested of sub.includes) {
            const extra = await resolveOne(nested.name, depth + 1, nestedBase);
            for (const name of extra) {
                contributed.add(name);
                // keep the outermost source file as attribution so UNU-003 credits correctly
                // (included file A defines X via #include B → X appears to come from A)
            }
        }

        return contributed;
    }

    const base = basePath || process.cwd();
    for (const inc of table.includes) {
        await resolveOne(inc.name, 1, base);
    }
}

export async function findFile(
    filename: string,
    basePath: string,
    searchPaths: string[]
): Promise<string | null> {
    // Absolute path: use as-is if exists
    if (path.isAbsolute(filename)) {
        return (await fileReadable(filename)) ? filename : null;
    }
    // Try next to the including file first
    const atBase = path.join(basePath, filename);
    if (await fileReadable(atBase)) { return atBase; }
    // Then each search path
    for (const sp of searchPaths) {
        const full = path.isAbsolute(sp) ? sp : path.join(basePath, sp);
        const candidate = path.join(full, filename);
        if (await fileReadable(candidate)) { return candidate; }
    }
    return null;
}

async function fileReadable(p: string): Promise<boolean> {
    try {
        await fs.promises.access(p, fs.constants.R_OK);
        return true;
    } catch {
        return false;
    }
}
