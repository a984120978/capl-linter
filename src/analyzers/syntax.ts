/**
 * CAPL Syntax Analyzer - Detects bracket mismatches, missing semicolons,
 * invalid declarations, keyword misuse, and other compilation-blocking errors.
 */
import { Token, TokenType, tokenize } from '../lexer';

export interface Diag {
    line: number;
    col: number;
    endCol: number;
    severity: 'error' | 'warning' | 'info';
    rule: string;
    message: string;
}

export function analyzeSyntax(tokens: Token[], source: string): Diag[] {
    const diags: Diag[] = [];

    // SYN-002 to SYN-004: Unmatched brackets
    checkBracketBalance(tokens, diags);

    // SYN-005, SYN-006: struct/enum missing trailing semicolon
    checkStructEnumSemicolons(tokens, diags);

    // SYN-010: Keywords used as identifiers
    checkKeywordMisuse(tokens, diags);

    // SYN-014: Invalid _align values
    checkAlignDirectives(tokens, diags);

    // SYN-013: Invalid message declarations
    checkMessageDecls(tokens, diags);

    return diags;
}

const KEYWORDS_SET = new Set([
    'byte', 'word', 'dword', 'qword', 'int', 'long', 'int64', 'char',
    'float', 'double', 'message', 'timer', 'msTimer', 'struct', 'enum',
    'on', 'this', 'void', 'if', 'else', 'for', 'while', 'do', 'switch',
    'case', 'default', 'break', 'continue', 'return', 'stack', 'pi',
    'includes', 'variables', 'output'
]);

function checkBracketBalance(tokens: Token[], diags: Diag[]): void {
    const stack: { char: string; token: Token }[] = [];
    const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
    const openers = new Set(['(', '{', '[']);
    const closers = new Set([')', '}', ']']);

    for (const t of tokens) {
        const ch = t.value;
        if (openers.has(ch)) {
            stack.push({ char: ch, token: t });
        } else if (closers.has(ch)) {
            if (stack.length === 0) {
                diags.push({
                    line: t.start.line, col: t.start.character,
                    endCol: t.start.character + 1,
                    severity: 'error', rule: 'SYN-002',
                    message: `无法匹配的右括号 '${ch}'`
                });
            } else {
                const top = stack[stack.length - 1];
                if (pairs[top.char] === ch) {
                    stack.pop();
                } else {
                    diags.push({
                        line: t.start.line, col: t.start.character,
                        endCol: t.start.character + 1,
                        severity: 'error', rule: 'SYN-002',
                        message: `括号不匹配：预期 '${pairs[top.char]}' 以关闭第 ${top.token.start.line + 1} 行的 '${top.char}'，却发现 '${ch}'`
                    });
                    // Try to recover
                    stack.pop();
                }
            }
        }
    }

    for (const unclosed of stack) {
        diags.push({
            line: unclosed.token.start.line,
            col: unclosed.token.start.character,
            endCol: unclosed.token.start.character + 1,
            severity: 'error', rule: 'SYN-002',
            message: `无法匹配的左括号 '${unclosed.char}'`
        });
    }
}

function checkStructEnumSemicolons(tokens: Token[], diags: Diag[]): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        if (t.value !== 'struct' && t.value !== 'enum') { continue; }

        // Walk past the name and (for enum) value assignments until we hit either:
        //   - an open brace → real definition with a body, must end with };
        //   - a semicolon or identifier/asterisk → plain declaration like `struct Foo var;`
        //     which needs only one semicolon at the end (already enforced elsewhere)
        let j = idx + 1;
        // skip the type name
        if (tokens[j]?.type === TokenType.identifier) { j++; }

        // skip enum value list like `= A` / `, B = 3`  (only enums have these)
        if (t.value === 'enum') {
            while (j < tokens.length &&
                   tokens[j].type !== TokenType.openBrace &&
                   tokens[j].type !== TokenType.semicolon &&
                   tokens[j].type !== TokenType.closeBrace) {
                j++;
            }
        }

        if (!tokens[j]) { continue; }

        // If the next token is not an open brace, this is a declaration not a definition
        // — skip the semicolon check entirely.
        if (tokens[j].type !== TokenType.openBrace) { continue; }

        // Real definition: now find the matching close brace
        let braceDepth = 0;
        let foundClose = false;
        for (; j < tokens.length; j++) {
            if (tokens[j].type === TokenType.openBrace) {
                braceDepth++;
            } else if (tokens[j].type === TokenType.closeBrace) {
                braceDepth--;
                if (braceDepth === 0) {
                    // Check if next token is semicolon
                    const next = tokens[j + 1];
                    if (!next || next.type !== TokenType.semicolon) {
                        const rule = t.value === 'struct' ? 'SYN-005' : 'SYN-006';
                        diags.push({
                            line: tokens[j].start.line,
                            col: tokens[j].start.character,
                            endCol: tokens[j].start.character + 1,
                            severity: 'error', rule,
                            message: `${t.value} 定义必须以 '};'` + ` 结束 — 右括号后缺少分号`
                        });
                    }
                    foundClose = true;
                    break;
                }
            }
        }
        // if !foundClose → SYN-002 (unmatched brace) already covers it
    }
}

function checkKeywordMisuse(tokens: Token[], diags: Diag[]): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        if (t.type !== TokenType.keyword) { continue; }

        // Check patterns where a keyword is used as a variable name:
        // = keyword ;  OR  = keyword ,  or  keyword = (where keyword is on the LHS of assignment)
        const prev = tokens[idx - 1];
        const next = tokens[idx + 1];

        // Pattern: identifier keyword identifier  → keyword used as type name
        // Pattern: = keyword =  → keyword in wrong position
        if (prev && next &&
            (prev.type === TokenType.operator || prev.type === TokenType.comma) &&
            (next.type === TokenType.operator && (next.value === '=' || next.value === '+'))) {
            diags.push({
                line: t.start.line, col: t.start.character,
                endCol: t.start.character + t.value.length,
                severity: 'error', rule: 'SYN-010',
                message: `'${t.value}' 是 CAPL 关键字，不能用作变量名`
            });
        }
    }
}

function checkAlignDirectives(tokens: Token[], diags: Diag[]): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        if (t.value !== '_align') { continue; }
        const next = tokens[idx + 1];
        if (next?.type !== TokenType.openParen) { continue; }
        const val = tokens[idx + 2];
        if (val && val.type === TokenType.number) {
            const n = parseInt(val.value, 10);
            if (![1, 2, 4, 8].includes(n)) {
                diags.push({
                    line: val.start.line, col: val.start.character,
                    endCol: val.start.character + val.value.length,
                    severity: 'error', rule: 'SYN-014',
                    message: `_align 的值必须是 1、2、4 或 8 — 实际为 ${n}`
                });
            }
        }
    }
}

function checkMessageDecls(tokens: Token[], diags: Diag[]): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        if (t.type !== TokenType.type || t.value !== 'message') { continue; }

        const next = tokens[idx + 1];
        if (!next) { continue; }

        // message without ID: just 'message varname;'
        if (next.type === TokenType.identifier) {
            // Check if this looks like 'message msgVar;' (missing ID)
            // vs 'message EngineData msgVar;' (symbolic name)
            const afterNext = tokens[idx + 2];
            if (afterNext && afterNext.type === TokenType.semicolon) {
                // 'message varname ;' — no ID specified
                diags.push({
                    line: t.start.line, col: t.start.character,
                    endCol: next.start.character + next.value.length,
                    severity: 'error', rule: 'SYN-013',
                    message: 'message 声明缺少 ID 或符号名：请使用 "message 0x100"、"message EngineData" 或 "message *"'
                });
            }
        }

        // Check for valid hex ID (standard: ≤0x7FF, extended: ≤0x1FFFFFFF with 'x' suffix)
        if (next.type === TokenType.hexNumber) {
            let hex = next.value;
            const isExtended = hex.endsWith('x');
            if (isExtended) { hex = hex.slice(0, -1); }
            hex = hex.replace(/^0[xX]/, '');
            const id = parseInt(hex, 16);
            if (!isExtended && id > 0x7FF) {
                diags.push({
                    line: next.start.line, col: next.start.character,
                    endCol: next.start.character + next.value.length,
                    severity: 'error', rule: 'SYN-013',
                    message: `标准 CAN ID 必须 ≤ 0x7FF (2047)，实际为 0x${hex.toUpperCase()}。扩展 ID 请使用 'x' 后缀：'message 0x${hex.toUpperCase()}x'`
                });
            }
            if (isExtended && id > 0x1FFFFFFF) {
                diags.push({
                    line: next.start.line, col: next.start.character,
                    endCol: next.start.character + next.value.length,
                    severity: 'error', rule: 'SYN-013',
                    message: `扩展 CAN ID 必须 ≤ 0x1FFFFFFF，实际为 0x${hex.toUpperCase()}`
                });
            }
        }
    }
}
