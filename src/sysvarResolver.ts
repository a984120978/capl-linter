/**
 * CAPL System Variable Resolver — Discovers and parses `.vsysvar` XML files,
 * extracting declared namespace/variable pairs so the scope analyzer can
 * validate `@Namespace::VarName` references against the actual definitions.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface SysvarResolverOptions {
    /** Extra directories to search for .vsysvar files (relative to basePath or absolute). */
    searchPaths?: string[];
}

/**
 * Search for .vsysvar files under `basePath` (and common `Sys/` subdirectory,
 * plus any configured `searchPaths`), parse each, and return a lowercased set
 * of `"namespace::variablename"` entries.
 *
 * Returns an empty set (never throws) so the caller can always safely iterate.
 */
export async function resolveSysvars(
    basePath: string,
    options: SysvarResolverOptions = {}
): Promise<Set<string>> {
    const sysvars = new Set<string>();

    const searchDirs: string[] = [
        basePath,
        path.join(basePath, 'Sys'),
        path.join(basePath, 'sys'),
    ];
    for (const sp of (options.searchPaths ?? [])) {
        searchDirs.push(path.isAbsolute(sp) ? sp : path.join(basePath, sp));
    }

    const seen = new Set<string>(); // avoid re-parsing the same file
    for (const dir of searchDirs) {
        await parseVsysvarFilesInDir(dir, sysvars, seen);
    }

    return sysvars;
}

async function parseVsysvarFilesInDir(
    dir: string,
    sysvars: Set<string>,
    seen: Set<string>
): Promise<void> {
    let entries: fs.Dirent[];
    try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
        return; // directory doesn't exist or can't be read
    }
    for (const entry of entries) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.vsysvar')) {
            const absPath = path.resolve(dir, entry.name);
            if (seen.has(absPath)) { continue; }
            seen.add(absPath);
            try {
                const content = await fs.promises.readFile(absPath, 'utf-8');
                parseVsysvarContent(content, sysvars);
            } catch {
                // skip unreadable files
            }
        }
    }
}

/**
 * Parse the XML content of a .vsysvar file and extract namespace/variable pairs.
 *
 * Format:
 * ```xml
 * <systemvariables version="4">
 *   <namespace name="" ...>
 *     <namespace name="Door" ...>
 *       <variable ... name="LockMode" .../>
 *     </namespace>
 *   </namespace>
 * </systemvariables>
 * ```
 *
 * The root-level namespace (name="") is skipped — only non-empty child namespaces
 * are used as qualifiers. Multi-level nesting (e.g. `A::B::Var`) is supported.
 */
export function parseVsysvarContent(content: string, sysvars: Set<string>): void {
    const nsStack: string[] = [];
    // Match XML tags: </?tagname ... > or self-closing /> or </tagname>
    // Capture the tag name and the full attribute string in two groups.
    const tagRe = /<(\/?)(\w+)((?:\s+[^>]*?)?)\/?>/gi;
    let match: RegExpExecArray | null;

    while ((match = tagRe.exec(content)) !== null) {
        const isClosing = match[1] === '/';
        const tagName = match[2].toLowerCase();
        const attrStr = match[3] ?? '';

        // Extract the name="..." attribute value from the attribute string.
        const nameRe = /name\s*=\s*"([^"]*)"/i;
        const nameMatch = nameRe.exec(attrStr);
        const attrName = nameMatch ? nameMatch[1] : undefined;

        if (tagName === 'namespace') {
            if (isClosing) {
                if (nsStack.length > 0) nsStack.pop();
            } else if (attrName !== undefined) {
                nsStack.push(attrName);
            }
        } else if (tagName === 'variable') {
            if (attrName !== undefined) {
                // Only register if we have at least one non-empty namespace segment
                const nonEmpty = nsStack.filter(ns => ns.length > 0);
                if (nonEmpty.length > 0 && attrName.length > 0) {
                    const qualified = nonEmpty.join('::') + '::' + attrName;
                    sysvars.add(qualified.toLowerCase());
                }
            }
        }
    }
}