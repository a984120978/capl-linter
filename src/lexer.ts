/**
 * CAPL Lexer - Tokenizes CAPL source code for static analysis.
 * Handles all CAPL syntax: keywords, types, event procedures, preprocessor directives,
 * numbers (hex/decimal/float), strings, comments, and punctuation.
 */

export enum TokenType {
    keyword,
    type,
    eventKeyword,
    preprocessor,
    string,
    charLiteral,
    number,
    hexNumber,
    floatNumber,
    identifier,
    operator,
    openParen,
    closeParen,
    openBrace,
    closeBrace,
    openBracket,
    closeBracket,
    semicolon,
    comma,
    dot,
    doubleColon,
    ampersand,
    asterisk,
    directive,
    blockComment,
    lineComment,
    whitespace,
    unknown
}

export interface Pos {
    line: number;
    character: number;
    offset: number;
}

export interface Token {
    type: TokenType;
    value: string;
    start: Pos;
    end: Pos;
    raw: string;
}

const CAPL_KEYWORDS = new Set([
    'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break',
    'continue', 'return', 'void', 'struct', 'enum', 'includes', 'variables',
    'on', 'this', 'output', 'setTimer', 'cancelTimer', 'timeThisTimer',
    'stack', 'pi', 'elCount', 'runError', '_align', 'const',
    '__size_of', '__alignment_of', '__offset_of',
    'diagRequest', 'diagResponse',
    'linFrame', 'FRFrame', 'FRPDU', 'FRCONFIGURATION',
    'a429word', 'a429settings', 'a664Message', 'a664Frame',
    'mostMessage', 'mostAmsMessage', 'mostRawMessage',
    'callContext', 'multiplexed_message',
    'serviceProviderRef', 'serviceConsumerRef',
    'eventProviderRef', 'eventConsumerRef',
    'providedServiceRef', 'consumedServiceRef',
    'providedEventRef', 'consumedEventRef', 'txSignalRef',
    'sysvar',
    'serviceSignal', 'serviceSignalData', 'serviceSignalNumber',
    'serviceSignalString', 'Signal'
]);

const CAPL_TYPES = new Set([
    // 基础标量/类型
    'byte', 'word', 'dword', 'qword', 'int', 'long', 'int64', 'char',
    'float', 'double', 'message', 'timer', 'msTimer', 'struct_ptr',
    'short', 'hex', 'raw', 'raw64',
    // intrinsic classes (CAPL built-in classes, used as types: File f;)
    'File', 'TestCheck', 'TestStimulus', 'TcpSocket', 'UdpSocket',
    'EthernetMacsecSecureEntity', 'EthernetMacsecConfiguration', 'EthernetPortAccessEntity',
    // sysvar types
    'sysvarInt', 'sysvarLongLong', 'sysvarFloat', 'sysvarString',
    'sysvarIntArray', 'sysvarFloatArray', 'sysvarData',
    'sysvarVTS', 'sysvarMember', 'sysvarIF',
    // database object types (case variants covered)
    'dbMsg', 'dbNode', 'dbPdu', 'dbPDU', 'dbFrFrame', 'dbFrPdu', 'dbFrPDU',
    'dbSig', 'dbNetwork', 'dbRxNode',
    'dbNodeCAN', 'dbNodeFr', 'dbNodeJ1939', 'dbNodeLIN',
    'dbMsgCAN', 'dbMsgJ1939', 'dbMsgLIN', 'dbHdrId'
]);

const EVENTS = new Set([
    'start', 'preStart', 'postStart', 'stopMeasurement',
    'timer', 'signal', 'message', 'key', 'envVar', 'sysvar',
    'diagnostic', 'linMessage', 'linSlaveReady',
    'frFrame', 'frPDU', 'frStartCycle', 'frWakeup',
    'mostMessage', 'pdu', 'someIpService'
]);

// CAPL is case-insensitive for keywords/types/events, but the canonical forms are
// mixed-case (msTimer, preStart, FRFrame). These lowercase->canonical maps let us match
// any casing while storing the canonical form that downstream `t.value === 'msTimer'`
// comparisons expect.
const KEYWORD_CANON = new Map<string, string>([...CAPL_KEYWORDS].map(w => [w.toLowerCase(), w]));
const TYPE_CANON = new Map<string, string>([...CAPL_TYPES].map(w => [w.toLowerCase(), w]));
const EVENT_CANON = new Map<string, string>([...EVENTS].map(w => [w.toLowerCase(), w]));

export function tokenize(source: string): Token[] {
    const tokens: Token[] = [];
    let offset = 0;
    let line = 0;
    let col = 0;

    function pos(): Pos {
        return { line, character: col, offset };
    }

    function advance(count = 1) {
        for (let i = 0; i < count; i++) {
            if (source.charCodeAt(offset) === 10) { // \n
                line++;
                col = 0;
            } else {
                col++;
            }
            offset++;
        }
    }

    function addToken(type: TokenType, value: string, start: Pos, end: Pos, raw?: string): void {
        tokens.push({ type, value, start, end, raw: raw || value });
    }

    while (offset < source.length) {
        const startPos = pos();
        const ch = source[offset];

        // Skip whitespace (track but don't emit)
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
            while (offset < source.length) {
                const wc = source[offset];
                if (wc !== ' ' && wc !== '\t' && wc !== '\r' && wc !== '\n') { break; }
                advance();
            }
            continue;
        }

        // Line comment
        if (ch === '/' && source[offset + 1] === '/') {
            while (offset < source.length && source[offset] !== '\n') {
                advance();
            }
            continue;
        }

        // Block comment
        if (ch === '/' && source[offset + 1] === '*') {
            advance(2);
            while (offset < source.length) {
                if (source[offset] === '*' && source[offset + 1] === '/') {
                    advance(2);
                    break;
                }
                advance();
            }
            continue;
        }

        // Preprocessor directives (#include, #pragma, #if, #else, #elif, #endif, #define)
        if (ch === '#' && (col === 0 || tokens.every(t =>
            t.start.line !== startPos.line))) {
            const start = pos();
            advance();
            const directiveStart = offset;
            while (offset < source.length && /[a-zA-Z]/.test(source[offset])) {
                advance();
            }
            const directive = source.slice(directiveStart, offset).toLowerCase();
            const end = pos();
            addToken(TokenType.directive, directive, start, end);
            // If include directive, parse the filename
            if (directive === 'include') {
                // skip whitespace
                while (offset < source.length && source[offset] === ' ') { advance(); }
                const quoteStart = pos();
                if (source[offset] === '"') {
                    advance();
                    const nameStart = offset;
                    while (offset < source.length && source[offset] !== '"') { advance(); }
                    const filename = source.slice(nameStart, offset);
                    addToken(TokenType.string, filename, quoteStart, quoteStart);
                    if (source[offset] === '"') { advance(); }
                }
            }
            continue;
        }

        // String literal
        if (ch === '"') {
            advance();
            const strStart = offset;
            while (offset < source.length && source[offset] !== '"') {
                if (source[offset] === '\\') { advance(); }
                advance();
            }
            const strValue = source.slice(strStart, offset);
            addToken(TokenType.string, strValue, startPos, pos());
            if (offset < source.length) { advance(); } // closing "
            continue;
        }

        // Char literal
        if (ch === "'") {
            advance();
            let charVal = '';
            if (source[offset] === '\\') {
                advance();
                charVal = source[offset] ? '\\' + source[offset] : '';
                advance();
            } else if (offset < source.length) {
                charVal = source[offset];
                advance();
            }
            addToken(TokenType.charLiteral, charVal, startPos, pos());
            if (source[offset] === "'") { advance(); }
            continue;
        }

        // Numbers: hex 0x..., decimal, float
        // A '.' followed by a digit starts a float (.5, .0) -- EXCEPT '.0x', where the
        // '.' is a channel separator (e.g. message CAN2.0x760) and '0x760' is a hex ID.
        // Without this guard the '.' is swallowed into float '.0' and 'x760' becomes a
        // stray identifier, so the variable is never declared (SCP-001 false positive).
        const isFloatStart = ch === '.' && offset + 1 < source.length &&
            /[0-9]/.test(source[offset + 1]) &&
            !(source[offset + 1] === '0' && offset + 2 < source.length && /[xX]/.test(source[offset + 2]));
        if (/[0-9]/.test(ch) || isFloatStart) {
            const numStart = offset;
            let isFloat = false;
            let isHex = false;

            // Hex number: 0x...
            if (ch === '0' && offset + 1 < source.length && /[xX]/.test(source[offset + 1])) {
                advance(2);
                isHex = true;
                while (offset < source.length && /[0-9a-fA-F]/.test(source[offset])) {
                    advance();
                }
                // Extended ID suffix 'x'
                if (source[offset] === 'x') {
                    advance();
                }
                const numValue = source.slice(numStart, offset);
                addToken(TokenType.hexNumber, numValue, startPos, pos());
                continue;
            }

            // Decimal or float
            while (offset < source.length && /[0-9]/.test(source[offset])) {
                advance();
            }
            if (source[offset] === '.' && /[0-9]/.test(source[offset + 1] || '')) {
                isFloat = true;
                advance();
                while (offset < source.length && /[0-9]/.test(source[offset])) {
                    advance();
                }
            }
            // Scientific notation: 1e10, 1.5e-3
            if (/[eE]/.test(source[offset] || '')) {
                isFloat = true;
                advance();
                if (/[+-]/.test(source[offset] || '')) { advance(); }
                while (offset < source.length && /[0-9]/.test(source[offset])) {
                    advance();
                }
            }

            const numValue = source.slice(numStart, offset);
            const nType = isFloat ? TokenType.floatNumber : TokenType.number;
            addToken(nType, numValue, startPos, pos());
            continue;
        }

        // Identifiers and keywords
        if (/[a-zA-Z_]/.test(ch)) {
            const idStart = offset;
            while (offset < source.length && /[a-zA-Z0-9_]/.test(source[offset])) {
                advance();
            }
            const word = source.slice(idStart, offset);
            const lower = word.toLowerCase();
            const end = pos();

            // Check for 'on' keyword → next identifier is an event name
            if (lower === 'on') {
                addToken(TokenType.eventKeyword, 'on', startPos, end);
                continue;
            }

            // Event name after 'on'
            if (tokens.length > 0 &&
                tokens[tokens.length - 1].type === TokenType.eventKeyword &&
                EVENT_CANON.has(lower)) {
                addToken(TokenType.eventKeyword, EVENT_CANON.get(lower)!, startPos, end);
                continue;
            }

            if (KEYWORD_CANON.has(lower)) {
                addToken(TokenType.keyword, KEYWORD_CANON.get(lower)!, startPos, end);
                continue;
            }

            if (TYPE_CANON.has(lower)) {
                addToken(TokenType.type, TYPE_CANON.get(lower)!, startPos, end);
                continue;
            }

            addToken(TokenType.identifier, word, startPos, end);
            continue;
        }

        // Two-char operators
        const twoChar = source.slice(offset, offset + 2);
        const twoCharOps = new Set([
            '==', '!=', '<=', '>=', '&&', '||', '++', '--',
            '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
            '<<', '>>', '::', '->'
        ]);
        if (twoCharOps.has(twoChar)) {
            addToken(TokenType.operator, twoChar, startPos, pos());
            advance(2);
            continue;
        }

        // Single character tokens
        switch (ch) {
            case '(': addToken(TokenType.openParen, '(', startPos, pos()); advance(); continue;
            case ')': addToken(TokenType.closeParen, ')', startPos, pos()); advance(); continue;
            case '{': addToken(TokenType.openBrace, '{', startPos, pos()); advance(); continue;
            case '}': addToken(TokenType.closeBrace, '}', startPos, pos()); advance(); continue;
            case '[': addToken(TokenType.openBracket, '[', startPos, pos()); advance(); continue;
            case ']': addToken(TokenType.closeBracket, ']', startPos, pos()); advance(); continue;
            case ';': addToken(TokenType.semicolon, ';', startPos, pos()); advance(); continue;
            case ',': addToken(TokenType.comma, ',', startPos, pos()); advance(); continue;
            case '.': addToken(TokenType.dot, '.', startPos, pos()); advance(); continue;
            case '&': addToken(TokenType.ampersand, '&', startPos, pos()); advance(); continue;
            case '*': addToken(TokenType.asterisk, '*', startPos, pos()); advance(); continue;
            default: {
                const singleOps = new Set([
                    '+', '-', '/', '%', '=', '<', '>', '!', '~',
                    '|', '^', '?', ':', '#'
                ]);
                if (singleOps.has(ch)) {
                    addToken(TokenType.operator, ch, startPos, pos());
                    advance();
                } else {
                    addToken(TokenType.unknown, ch, startPos, pos());
                    advance();
                }
            }
        }
    }

    return tokens;
}

/**
 * Parse an integer value from a token's string representation
 */
export function parseNumber(token: Token): number | null {
    if (token.type === TokenType.hexNumber) {
        let v = token.value;
        // Remove trailing 'x' for extended CAN IDs
        if (v.endsWith('x')) { v = v.slice(0, -1); }
        v = v.replace(/^0[xX]/, '');
        const n = parseInt(v, 16);
        return isNaN(n) ? null : n;
    }
    if (token.type === TokenType.floatNumber) {
        const n = parseFloat(token.value);
        return isNaN(n) ? null : n;
    }
    if (token.type === TokenType.number) {
        const n = parseInt(token.value, 10);
        return isNaN(n) ? null : n;
    }
    return null;
}
