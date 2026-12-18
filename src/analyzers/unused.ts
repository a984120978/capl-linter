/**
 * CAPL Unused Code Analyzer - Detects unused variables, functions, includes,
 * structs, enums, and enum values.
 */
import { SymbolTable, BUILTIN_FUNCTIONS } from '../symbolTable';
import { Diag } from './syntax';

/**
 * CAPL functions called implicitly by CANoe (entry points / framework callbacks)
 * that are never referenced in code. Don't flag these as unused (UNU-002).
 * `main` is handled separately (CAP-001). Add project/test-framework entry points as needed.
 */
const CAPL_IMPLICIT_ENTRY_POINTS = new Set<string>([
    'MainTest'      // CAPL Test Module entry point (called by CANoe)
]);

export function analyzeUnused(table: SymbolTable): Diag[] {
    const diags: Diag[] = [];
    const usedNames = new Set<string>();

    // Collect all used names from usages map
    for (const name of table.usages.values()) {
        usedNames.add(name);
    }

    // UNU-001: Unused global variables
    for (const g of table.globals) {
        if (g.used === 0) {
            diags.push({
                line: g.line, col: g.col, endCol: g.col + g.name.length + 4,
                severity: 'warning', rule: 'UNU-001',
                message: `未使用的变量 '${g.name}' — 已声明但从未读取`
            });
        }
    }

    // UNU-002: Unused functions
    for (const fn of table.functions) {
        // main() is always "unused" in CAPL since it's event-driven
        if (fn.name === 'main') {
            diags.push({
                line: fn.line, col: fn.col, endCol: fn.col + fn.name.length + 9,
                severity: 'warning', rule: 'CAP-001',
                message: `'main()' 函数永不会被调用 — CAPL 是事件驱动的，请使用 'on start { }' 代替`
            });
            continue;
        }
        // CAPL implicit entry points (called by CANoe, not referenced in code) — don't flag unused.
        if (CAPL_IMPLICIT_ENTRY_POINTS.has(fn.name)) { continue; }
        // Don't flag built-in functions or overloaded functions
        if (BUILTIN_FUNCTIONS.has(fn.name)) { continue; }
        // Check if function is used anywhere (called)
        if (fn.used === 0) {
            diags.push({
                line: fn.line, col: fn.col, endCol: fn.col + fn.name.length + 9,
                severity: 'warning', rule: 'UNU-002',
                message: `未使用的函数 '${fn.name}()' — 已定义但从未调用`
            });
        }
    }

    // UNU-003: Unused includes
    // An include is considered used when any symbol attributed to it (via table.includesByFile)
    // appears in table.usages (the set of identifiers actually referenced in code).
    // Also flag includes that could not be resolved at all.
    const referencedNames = new Set(table.usages.values());
    for (const inc of table.includes) {
        const contributed = table.includesByFile.get(inc.name);
        const wasResolved = !table.unresolvedIncludes.has(inc.name);

        // Mark include as used if any of its contributed symbols are referenced in code
        let used = false;
        if (contributed) {
            for (const name of contributed) {
                if (referencedNames.has(name)) {
                    used = true;
                    inc.used++;
                    break;
                }
            }
        }

        if (!wasResolved) {
            diags.push({
                line: inc.line, col: inc.col, endCol: inc.col + inc.name.length + 12,
                severity: 'warning', rule: 'UNU-003',
                message: `找不到 #include 文件：'${inc.name}' — 无法解析路径`
            });
        } else if (!used && inc.used === 0) {
            diags.push({
                line: inc.line, col: inc.col, endCol: inc.col + inc.name.length + 12,
                severity: 'warning', rule: 'UNU-003',
                message: `未使用的 #include '${inc.name}' — 内容从未被引用`
            });
        }
    }

    // UNU-004: Unused struct definitions
    for (const s of table.structs) {
        // Only flag if struct is defined but no variable of that type is declared
        const structUsed = table.globals.some(g => g.type?.includes(s.name)) ||
                           table.functions.some(f => f.type?.includes(s.name)) ||
                           s.used > 0;
        if (!structUsed) {
            diags.push({
                line: s.line, col: s.col, endCol: s.col + s.name.length + 7,
                severity: 'warning', rule: 'UNU-004',
                message: `未使用的 struct '${s.name}' — 已定义但从未实例化`
            });
        }
    }

    // UNU-005: Unused enum definitions
    for (const e of table.enums) {
        const enumUsed = table.globals.some(g => g.type?.includes(e.name)) ||
                         table.functions.some(f => f.type?.includes(e.name)) ||
                         e.used > 0;
        if (!enumUsed) {
            diags.push({
                line: e.line, col: e.col, endCol: e.col + e.name.length + 5,
                severity: 'warning', rule: 'UNU-005',
                message: `未使用的 enum '${e.name}' — 已定义但从未使用`
            });
        }
    }

    // UNU-008: Unused local variables (check function params too)
    for (const [fn, locals] of table.locals) {
        for (const loc of locals) {
            if (loc.kind === 6 /* param */ && loc.used === 0) {
                continue; // function params often unused, lower noise
            }
            if (loc.kind === 0 /* variable */ && loc.used === 0) {
                diags.push({
                    line: loc.line, col: loc.col, endCol: loc.col + loc.name.length + 4,
                    severity: 'warning', rule: 'UNU-008',
                    message: `'${fn.name}()' 中未使用的局部变量 '${loc.name}'`
                });
            }
        }
    }

    return diags;
}
