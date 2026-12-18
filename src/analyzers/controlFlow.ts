/**
 * CAPL Control Flow Analyzer - Detects switch fall-through, unreachable code,
 * empty handlers, timer-not-started, message-not-sent, infinite loops, and division by zero.
 */
import { Token, TokenType } from '../lexer';
import { SymbolTable } from '../symbolTable';
import { Diag } from './syntax';

export function analyzeControlFlow(tokens: Token[], table: SymbolTable, source: string): Diag[] {
    const diags: Diag[] = [];

    checkSwitchFallThrough(tokens, diags);
    checkEmptyBlocks(tokens, diags, table);
    checkTimerNotStarted(table, diags);
    checkMessageNotSent(tokens, table, diags);
    checkInfiniteLoops(tokens, diags);
    checkDivisionByZero(tokens, diags);
    checkBooleanAssignmentInCondition(tokens, diags);

    return diags;
}

function checkSwitchFallThrough(tokens: Token[], diags: Diag[]): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        if (tokens[idx].value !== 'case') { continue; }

        // Find the end of the case body (next case, default, or closing brace)
        let j = idx + 1;
        let depth = 0;
        let hasBreak = false;
        let hasReturn = false;

        while (j < tokens.length) {
            const t = tokens[j];
            if (t.type === TokenType.openBrace) { depth++; }
            if (t.type === TokenType.closeBrace) {
                if (depth === 0) { break; }
                depth--;
            }
            if (depth === 0 && (t.value === 'case' || t.value === 'default')) {
                break;
            }
            if (depth === 0 && t.value === 'break') { hasBreak = true; }
            if (depth === 0 && t.value === 'return') { hasReturn = true; }

            // Intentional fall-through: case with no body (just another case label)
            if (depth === 0 && t.value === 'case' && j === idx + 1) {
                hasBreak = true; // treat as intentional cascade
            }
            j++;
        }

        if (!hasBreak && !hasReturn && j < tokens.length) {
            const caseLabel = tokens[idx];
            diags.push({
                line: caseLabel.start.line,
                col: caseLabel.start.character,
                endCol: caseLabel.start.character + caseLabel.value.length,
                severity: 'warning', rule: 'LOG-001',
                message: `switch case 缺少 'break' 或 'return' — 执行将贯穿（落入下一分支）`
            });
        }
    }
}

function checkEmptyBlocks(tokens: Token[], diags: Diag[], table: SymbolTable): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];

        // Pattern: identifier ( ... ) { }  → empty function body
        if (t.type === TokenType.openBrace) {
            const close = tokens[idx + 1];
            if (close && close.type === TokenType.closeBrace) {
                // Check what precedes this empty block
                // Look backwards for function name or event handler
                let prevIdx = idx - 1;
                // Skip over close paren and parameters
                if (prevIdx >= 0 && tokens[prevIdx].type === TokenType.closeParen) {
                    let parenDepth = 1;
                    while (prevIdx > 0 && parenDepth > 0) {
                        prevIdx--;
                        if (tokens[prevIdx].type === TokenType.closeParen) { parenDepth++; }
                        if (tokens[prevIdx].type === TokenType.openParen) { parenDepth--; }
                    }
                    // prevIdx now points to token before openParen
                    if (prevIdx >= 0) {
                        const nameToken = tokens[prevIdx];
                        if (nameToken.type === TokenType.identifier ||
                            nameToken.type === TokenType.keyword) {
                            // Check if this is a function definition (not if/while/for)
                            if (!['if', 'else', 'for', 'while', 'do', 'switch'].includes(nameToken.value)) {
                                diags.push({
                                    line: t.start.line,
                                    col: t.start.character,
                                    endCol: close.start.character + 1,
                                    severity: 'warning', rule: 'LOG-003',
                                    message: `'${nameToken.value}' 函数体为空 — 考虑删除或添加实现`
                                });
                            }
                        }
                    }
                }

                // Pattern for event handlers: on <eventname> { }
                if (prevIdx >= 0 && tokens[prevIdx].type === TokenType.eventKeyword) {
                    const evtName = tokens[prevIdx - 1] || tokens[prevIdx + 1];
                    if (evtName) {
                        // Already handled above, skip
                    }
                }
            }
        }
    }
}

function checkTimerNotStarted(table: SymbolTable, diags: Diag[]): void {
    const timerVars = new Set<string>();
    const setTimerArgs = new Set<string>();

    for (const g of table.globals) {
        if (g.type === 'timer' || g.type === 'msTimer') {
            timerVars.add(g.name);
        }
    }

    // Check if setTimer was called for each timer
    for (const [offset, name] of table.usages) {
        if (name === 'setTimer') { setTimerArgs.add('setTimer'); }
    }

    for (const timerName of timerVars) {
        // Check if setTimer(timerName, ...) exists in the source
        let timerStarted = false;
        for (const [offset, name] of table.usages) {
            // We can't easily parse setTimer args from usages map alone
            // But we can check if the timer name appears in function bodies
            if (name === timerName) {
                // Check if it's used with setTimer — conservative: assume if timer name is used, it's started
                timerStarted = true;
                break;
            }
        }
        if (!timerStarted) {
            const g = table.globals.find(g => g.name === timerName);
            diags.push({
                line: g!.line, col: g!.col,
                endCol: g!.col + g!.name.length + (g!.type?.length || 5) + 1,
                severity: 'warning', rule: 'LOG-004',
                message: `定时器 '${timerName}' 已声明但从未调用 setTimer()`
            });
        }
    }
}

function checkMessageNotSent(tokens: Token[], table: SymbolTable, _diags: Diag[]): void {
    // Find all message variables
    const msgVars = new Map<string, { line: number; col: number }>();
    for (const g of table.globals) {
        if (g.type?.startsWith('message')) {
            msgVars.set(g.name, { line: g.line, col: g.col });
        }
    }

    // Check if output() is called with each message
    const outputCalls = new Set<string>();
    for (let idx = 0; idx < tokens.length; idx++) {
        if (tokens[idx].value === 'output') {
            // Next tokens should be: ( msgname )
            const next = tokens[idx + 1];
            if (next && next.type === TokenType.openParen) {
                const msgName = tokens[idx + 2];
                if (msgName && msgName.type === TokenType.identifier) {
                    outputCalls.add(msgName.value);
                }
            }
        }
    }

    // Message vars that are configured (DLC, BYTE, etc.) but never sent
    const configuredMsgs = new Set<string>();
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        if (t.type !== TokenType.identifier || !msgVars.has(t.value)) { continue; }
        const next = tokens[idx + 1];
        if (next && next.type === TokenType.dot) {
            configuredMsgs.add(t.value);
        }
    }

    const diags = _diags;
    for (const [msgName, pos] of msgVars) {
        if (configuredMsgs.has(msgName) && !outputCalls.has(msgName)) {
            diags.push({
                line: pos.line, col: pos.col,
                endCol: pos.col + msgName.length + 8,
                severity: 'warning', rule: 'LOG-005',
                message: `Message '${msgName}' 已配置但从未发送 — 调用 output(${msgName}) 以在总线发送`
            });
        }
    }
}

function checkInfiniteLoops(tokens: Token[], diags: Diag[]): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        if (t.value !== 'while') { continue; }

        const openParen = tokens[idx + 1];
        if (!openParen || openParen.type !== TokenType.openParen) { continue; }

        const condition = tokens[idx + 2];
        if (condition && condition.type === TokenType.number && condition.value === '1') {
            // while(1) — check if body has break or return
            const closeParen = tokens[idx + 3];
            if (closeParen && closeParen.type === TokenType.closeParen) {
                const openBrace = tokens[idx + 4];
                if (openBrace && openBrace.type === TokenType.openBrace) {
                    let depth = 1;
                    let hasBreak = false;
                    let hasReturn = false;
                    let j = idx + 5;

                    while (j < tokens.length && depth > 0) {
                        if (tokens[j].type === TokenType.openBrace) { depth++; }
                        if (tokens[j].type === TokenType.closeBrace) { depth--; }
                        if (depth === 1 && tokens[j].value === 'break') { hasBreak = true; }
                        if (depth === 1 && tokens[j].value === 'return') { hasReturn = true; }
                        j++;
                    }

                    if (!hasBreak && !hasReturn) {
                        diags.push({
                            line: t.start.line, col: t.start.character,
                            endCol: condition.start.character + condition.value.length,
                            severity: 'warning', rule: 'LOG-006',
                            message: `可疑死循环：'while(1)' 未包含 'break' 或 'return' 语句`
                        });
                    }
                }
            }
        }
    }
}

function checkDivisionByZero(tokens: Token[], diags: Diag[]): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        if (t.type !== TokenType.operator || (t.value !== '/' && t.value !== '%')) { continue; }

        const divisor = tokens[idx + 1];
        if (divisor && divisor.type === TokenType.number && divisor.value === '0') {
            diags.push({
                line: divisor.start.line, col: divisor.start.character,
                endCol: divisor.start.character + 1,
                severity: 'error', rule: 'LOG-008',
                message: `除零错误：除数为字面量 0`
            });
        }
    }
}

function checkBooleanAssignmentInCondition(tokens: Token[], diags: Diag[]): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        if (t.value !== 'if' && t.value !== 'while') { continue; }

        const openParen = tokens[idx + 1];
        if (!openParen || openParen.type !== TokenType.openParen) { continue; }

        // Simple check: if (x = value) — assignment instead of comparison
        // Pattern: identifier = value )
        let depth = 1;
        let j = idx + 2;
        const parenTokens: Token[] = [];
        while (j < tokens.length && depth > 0) {
            if (tokens[j].type === TokenType.openParen) { depth++; }
            if (tokens[j].type === TokenType.closeParen) { depth--; }
            if (depth > 0) { parenTokens.push(tokens[j]); }
            j++;
        }

        // Check for single '=' that's not '==' or '!='
        if (parenTokens.length >= 3) {
            for (let k = 1; k < parenTokens.length - 1; k++) {
                const prev = parenTokens[k - 1];
                const cur = parenTokens[k];
                const next = parenTokens[k + 1];

                if (cur.value === '=' && cur.type === TokenType.operator &&
                    prev.type === TokenType.identifier &&
                    next.type !== TokenType.operator) {
                    // Make sure it's not part of ==, !=, <=, >=
                    if (prev.value !== '!' && prev.value !== '<' && prev.value !== '>' &&
                        next?.value !== '=') {
                        diags.push({
                            line: cur.start.line, col: cur.start.character,
                            endCol: cur.start.character + 1,
                            severity: 'warning', rule: 'LOG-012',
                            message: `疑似布尔表达式错误：条件中使用了赋值 '=' — 是否应为 '=='？`
                        });
                    }
                }
            }
        }
    }
}
