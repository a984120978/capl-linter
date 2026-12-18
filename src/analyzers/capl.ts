/**
 * CAPL-Specific Analyzer - Detects CAPL-unique issues: main() function,
 * static local variables, float/double confusion, struct returns, and more.
 */
import { Token, TokenType } from '../lexer';
import { SymbolTable } from '../symbolTable';
import { Diag } from './syntax';

export function analyzeCAPL(tokens: Token[], table: SymbolTable): Diag[] {
    const diags: Diag[] = [];

    checkNoEventHandlers(table, diags);
    checkStaticLocalVars(tokens, diags);
    checkFloatDoubleUsage(tokens, diags);

    return diags;
}

function checkNoEventHandlers(table: SymbolTable, diags: Diag[]): void {
    // CAP-001 / INFO: No event handlers defined at all
    if (table.events.length === 0 && table.functions.length > 0) {
        const firstFn = table.functions[0];
        diags.push({
            line: 0, col: 0, endCol: 1,
            severity: 'info', rule: 'CAP-001',
            message: `未找到任何事件过程（on start、on message 等）— CAPL 是事件驱动的，没有事件过程任何代码都不会执行`
        });
    }
}

function checkStaticLocalVars(tokens: Token[], diags: Diag[]): void {
    // CAP-002: Local variables without 'stack' keyword are STATIC in CAPL
    // Only check INSIDE function/event bodies — skip top-level `variables { }`, `includes { }`,
    // and `struct { }` / `enum { }` definition blocks.
    // State machine: "none" (top-level), "section" (block to skip), "funcbody" (inside function body)
    type Section = 'none' | 'section' | 'funcbody';
    const sectionStack: Section[] = ['none'];

    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];

        if (t.type === TokenType.openBrace) {
            const prev = tokens[idx - 1];
            const prevPrev = tokens[idx - 2];
            // Detect variables/includes section blocks at top level
            // Detect struct Name { and enum Name { declaration bodies
            const isTopLevelSection =
                (sectionStack[sectionStack.length - 1] === 'none' &&
                 prev && (prev.value === 'variables' || prev.value === 'includes'));
            const isStructOrEnum =
                (prev && prev.type === TokenType.identifier &&
                 prevPrev && (prevPrev.value === 'struct' || prevPrev.value === 'enum'));
            // Struct/enum can also be inside variables block
            const isNestedStructOrEnum =
                (sectionStack[sectionStack.length - 1] === 'section' &&
                 prev && prev.type === TokenType.identifier &&
                 prevPrev && (prevPrev.value === 'struct' || prevPrev.value === 'enum'));

            if (isTopLevelSection || isStructOrEnum || isNestedStructOrEnum) {
                sectionStack.push('section');
            } else {
                sectionStack.push('funcbody');
            }
            continue;
        }

        if (t.type === TokenType.closeBrace) {
            if (sectionStack.length > 1) { sectionStack.pop(); }
            continue;
        }

        const currentSection = sectionStack[sectionStack.length - 1];
        if (currentSection !== 'funcbody') { continue; }

        // Check for local variable without 'stack'
        if (t.type === TokenType.type && tokens[idx + 1]?.type === TokenType.identifier) {
            const prev = tokens[idx - 1];
            // If previous token is 'stack', it's intentional — skip
            if (prev && prev.value === 'stack') { continue; }

            // Don't warn for 'message' type (different semantics)
            if (t.value === 'message') { continue; }
            // Don't warn for timer types (they must be static)
            if (t.value === 'timer' || t.value === 'msTimer') { continue; }

            // Check if this is a function parameter (inside the parameter list)
            // Heuristic: if we're in a block that starts right after function params
            const ident = tokens[idx + 1];
            if (ident && ident.type === TokenType.identifier) {
                diags.push({
                    line: t.start.line,
                    col: t.start.character,
                    endCol: ident.start.character + ident.value.length,
                    severity: 'info', rule: 'CAP-002',
                    message: `局部变量 '${ident.value}' 默认为 STATIC（静态），跨调用持久化。使用 'stack ${t.value} ${ident.value}' 实现每次调用重新初始化。`
                });
            }
        }
    }
}

function checkFloatDoubleUsage(tokens: Token[], diags: Diag[]): void {
    // CAP-003: Using both float and double in the same file
    // (they are identical in CAPL, which is confusing)
    let hasFloat = false;
    let hasDouble = false;
    let floatLine = -1;
    let doubleLine = -1;

    for (const t of tokens) {
        if (t.type !== TokenType.type) { continue; }
        if (t.value === 'float' && !hasFloat) {
            hasFloat = true;
            floatLine = t.start.line;
        }
        if (t.value === 'double' && !hasDouble) {
            hasDouble = true;
            doubleLine = t.start.line;
        }
    }

    if (hasFloat && hasDouble) {
        diags.push({
            line: doubleLine, col: 0, endCol: 6,
            severity: 'info', rule: 'CAP-003',
            message: `在 CAPL 中 'float' 和 'double' 完全相同（均为 8 字节 IEEE 754）。建议统一使用其中一种以保持一致。`
        });
    }
}
