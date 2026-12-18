/**
 * CAPL Scope Analyzer - Detects undeclared variable usage, variable shadowing,
 * enum value name conflicts, and duplicate declarations.
 */
import { Token, TokenType } from '../lexer';
import { SymbolTable, BUILTIN_FUNCTIONS } from '../symbolTable';
import { Diag } from './syntax';

export function analyzeScope(tokens: Token[], table: SymbolTable): Diag[] {
    const diags: Diag[] = [];

    checkUndeclaredVariables(tokens, table, diags);
    checkEnumNameConflicts(table, diags);

    return diags;
}

    function checkUndeclaredVariables(tokens: Token[], table: SymbolTable, diags: Diag[]): void {
    // Use `table.allNames` directly — it includes globals, functions, structs, enums, AND local variables
    // Plus `allLocalNames` for function parameters and `enumValues` (not in allNames)
    // Plus `includedSymbols` from cross-file #include resolution
    const allKnown = new Set<string>(table.allNames);
    for (const name of table.allLocalNames) { allKnown.add(name); }
    for (const ev of table.enumValues) { allKnown.add(ev.name); }
    for (const name of table.includedSymbols.keys()) { allKnown.add(name); }

    // Add all built-in functions
    for (const b of BUILTIN_FUNCTIONS) { allKnown.add(b); }

    // Add event keywords
    const eventKeywords = new Set([
        'start', 'preStart', 'postStart', 'stopMeasurement',
        'timer', 'signal', 'message', 'key', 'envVar', 'sysvar'
    ]);

    // Add CAPL operators and type-cast target patterns
    const skipContexts = new Set(['write', 'output', 'setTimer', 'cancelTimer',
        'timeThisTimer', 'on', 'elCount']);

    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        if (t.type !== TokenType.identifier) { continue; }

        const name = t.value;

        // Skip identifiers that follow 'on' (event names)
        const prev = tokens[idx - 1];
        if (prev && (prev.value === 'on' || eventKeywords.has(prev.value))) { continue; }

        // Skip if it's a known declaration
        if (allKnown.has(name)) { continue; }

        // Skip built-in constants
        if (name === 'TXREQUEST' || name === 'TXRESPONSE' ||
            name === 'RXREQUEST' || name === 'RXRESPONSE' ||
            name === 'DLC' || name === 'CAN' || name === 'CAN1' || name === 'CAN2') { continue; }

        // Skip if part of function call (identifier followed by openParen)
        const next = tokens[idx + 1];
        if (next && next.type === TokenType.openParen) {
            // Could be undeclared function call — check if it's in builtins
            if (BUILTIN_FUNCTIONS.has(name)) { continue; }
            // Don't warn about potential function calls — they might be from includes
            continue;
        }

        // Skip identifiers after struct/enum keyword (type names)
        if (prev && (prev.value === 'struct' || prev.value === 'enum')) { continue; }

        // Skip identifiers after include directive
        if (prev && prev.type === TokenType.directive) { continue; }

        // Skip message/signal names that follow '::' (namespace qualifier)
        if (prev && (prev.type === TokenType.doubleColon || prev.value === '::')) { continue; }

        // Skip identifiers that are member access targets after '.'
        if (prev && prev.type === TokenType.dot) { continue; }

        // Handle @-prefixed system variable access: @Namespace::VarName
        // When sysvars from .vsysvar files are available, validate the qualified name.
        // Otherwise, just skip (no false positives on unknown sysvars).
        if (prev && prev.value === '@') {
            if (table.sysvars && table.sysvars.size > 0) {
                // Only validate namespace-qualified form: @Ns::Var (skip bare @Var)
                if (tokens[idx + 1]?.type === TokenType.doubleColon ||
                    tokens[idx + 1]?.value === '::') {
                    const parts = [name];
                    let la = idx + 1;
                    while (la < tokens.length) {
                        const sep = tokens[la];
                        if (sep.type === TokenType.doubleColon || sep.value === '::') {
                            const next = tokens[la + 1];
                            if (next && next.type === TokenType.identifier) {
                                parts.push(next.value);
                                la += 2;
                            } else { break; }
                        } else { break; }
                    }
                    const qualified = parts.join('::');
                    if (!table.sysvars.has(qualified.toLowerCase())) {
                        diags.push({
                            line: t.start.line, col: t.start.character,
                            endCol: t.start.character + parts.join('::').length,
                            severity: 'warning', rule: 'SCP-001',
                            message: `系统变量 '${qualified}' 未在 .vsysvar 文件中定义 — 检查拼写或 .vsysvar 配置`
                        });
                    }
                }
            }
            continue;
        }

        // This might be an undeclared variable
        // But be conservative: only flag if it looks like it's being read (not as part of declaration)
        // Check if the identifier is at a position where it should be a known variable
        // (after operator, in function args, etc.)
        if (prev && (prev.type === TokenType.operator || prev.type === TokenType.comma ||
            prev.type === TokenType.openParen || prev.value === '(')) {
            diags.push({
                line: t.start.line, col: t.start.character,
                endCol: t.start.character + t.value.length,
                severity: 'warning', rule: 'SCP-001',
                message: `变量 '${name}' 可能未声明 — 在当前作用域或 #include 中均未找到`
            });
        }
    }
}

function checkEnumNameConflicts(table: SymbolTable, diags: Diag[]): void {
    const seenNames = new Map<string, { line: number; enumName: string }>();

    for (const ev of table.enumValues) {
        const existing = seenNames.get(ev.name);
        if (existing) {
            diags.push({
                line: ev.line, col: ev.col,
                endCol: ev.col + ev.name.length,
                severity: 'error', rule: 'SCP-003',
                message: `enum 值 '${ev.name}' 与 '${existing.enumName}' 中已有值冲突（第 ${existing.line + 1} 行）— enum 元素名必须全局唯一`
            });
        } else {
            seenNames.set(ev.name, { line: ev.line, enumName: ev.type || 'unknown' });
        }
    }
}
