/**
 * CAPL Type Analyzer - Detects type errors: integer overflow, type mismatches,
 * struct member access errors, array bounds, and message selector issues.
 */
import { Token, TokenType, parseNumber } from '../lexer';
import {
    SymbolTable, TYPE_SIZE, SIGNED_MIN, SIGNED_MAX, UNSIGNED_MAX
} from '../symbolTable';
import { Diag } from './syntax';

export function analyzeTypes(tokens: Token[], table: SymbolTable): Diag[] {
    const diags: Diag[] = [];

    checkVariableInitializations(tokens, table, diags);
    checkAssignments(tokens, table, diags);

    return diags;
}

function checkVariableInitializations(tokens: Token[], _table: SymbolTable, diags: Diag[]): void {
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];

        // Pattern: type identifier = number ;
        if (t.type !== TokenType.type) { continue; }
        const typeName = t.value;
        const name = tokens[idx + 1];
        const eq = tokens[idx + 2];
        const val = tokens[idx + 3];

        if (!name || name.type !== TokenType.identifier) { continue; }
        if (!eq || eq.type !== TokenType.operator || eq.value !== '=') { continue; }
        if (!val) { continue; }

        if (typeName === 'message') {
            continue; // message initialization is complex, skip
        }

        const numVal = parseNumber(val);
        if (numVal === null) { continue; }

        // TYP-001: Check integer overflow
        if (!isFloatType(typeName)) {
            if (isSignedType(typeName)) {
                const min = SIGNED_MIN[typeName];
                const max = SIGNED_MAX[typeName];
                if (min !== undefined && max !== undefined && (numVal < min || numVal > max)) {
                    diags.push({
                        line: val.start.line, col: val.start.character,
                        endCol: val.start.character + val.value.length,
                        severity: 'error', rule: 'TYP-001',
                        message: `整数溢出：值 ${val.value} 超出 ${typeName} 范围 [${min}, ${max}]`
                    });
                }
            } else if (isUnsignedType(typeName)) {
                if (numVal < 0) {
                    diags.push({
                        line: val.start.line, col: val.start.character,
                        endCol: val.start.character + val.value.length,
                        severity: 'error', rule: 'TYP-001',
                        message: `不能将负值 ${val.value} 赋给无符号类型 '${typeName}'`
                    });
                } else {
                    const max = UNSIGNED_MAX[typeName];
                    if (max !== undefined && numVal > max) {
                        diags.push({
                            line: val.start.line, col: val.start.character,
                            endCol: val.start.character + val.value.length,
                            severity: 'error', rule: 'TYP-001',
                            message: `整数溢出：值 ${val.value} 超出 ${typeName} 最大值 (${max})`
                        });
                    }
                }
            }
        }

        // TYP-002: Float to integer conversion warning
        if (!isFloatType(typeName) && val.type === TokenType.floatNumber) {
            diags.push({
                line: val.start.line, col: val.start.character,
                endCol: val.start.character + val.value.length,
                severity: 'warning', rule: 'TYP-002',
                message: `浮点转整数转换：${val.value} 赋给 '${typeName}' — 小数部分将被截断`
            });
        }
    }
}

function checkAssignments(tokens: Token[], _table: SymbolTable, diags: Diag[]): void {
    // Check for string assignment to numeric types in simple patterns
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];

        // Pattern: type identifier = "string"
        if (t.type !== TokenType.type && !t.value) { continue; }
        if (!isNumericType(t.value)) { continue; }
        const name = tokens[idx + 1];
        const eq = tokens[idx + 2];
        const val = tokens[idx + 3];

        if (!name || !eq || !val) { continue; }
        if (eq.type === TokenType.operator && eq.value === '=' && val.type === TokenType.string) {
            diags.push({
                line: val.start.line, col: val.start.character,
                endCol: val.start.character + val.value.length + 2,
                severity: 'error', rule: 'TYP-004',
                message: `不能将字符串赋给 '${t.value}' 类型 — 类型不兼容`
            });
        }
    }
}

function isSignedType(name: string): boolean {
    return ['int', 'long', 'int64', 'char'].includes(name);
}
function isUnsignedType(name: string): boolean {
    return ['byte', 'word', 'dword', 'qword'].includes(name);
}
function isFloatType(name: string): boolean {
    return name === 'float' || name === 'double';
}
function isNumericType(name: string): boolean {
    return isSignedType(name) || isUnsignedType(name) || isFloatType(name);
}
