/**
 * Test runner - validates the CAPL linter against test fixtures,
 * including cross-file #include resolution.
 */
import * as fs from 'fs';
import * as path from 'path';
import { tokenize, Token } from './lexer';
import { buildSymbolTable, SymbolTable } from './symbolTable';
import { resolveIncludes } from './includeResolver';
import { resolveSysvars } from './sysvarResolver';
import { analyzeSyntax, Diag } from './analyzers/syntax';
import { analyzeTypes } from './analyzers/type';
import { analyzeUnused } from './analyzers/unused';
import { analyzeScope } from './analyzers/scope';
import { analyzeControlFlow } from './analyzers/controlFlow';
import { analyzeCAPL } from './analyzers/capl';

async function analyzeFile(filePath: string): Promise<void> {
    const source = fs.readFileSync(filePath, 'utf-8');
    const basePath = path.dirname(filePath);

    console.log(`=== CAPL Linter — ${path.basename(filePath)} ===\n`);
    console.log(`File: ${filePath}`);
    console.log(`Lines: ${source.split('\n').length}\n`);

    const tokens: Token[] = tokenize(source);
    const table: SymbolTable = buildSymbolTable(tokens);

    // NEW: populate table.includedSymbols from actual .cin files
    await resolveIncludes(table, basePath);

    // Resolve .vsysvar system variable definitions
    table.sysvars = await resolveSysvars(basePath);

    console.log(`Tokens: ${tokens.length}`);
    console.log(`Global variables: ${table.globals.length} → [${table.globals.map(g => `${g.name}:${g.type}`).join(', ')}]`);
    console.log(`Functions: ${table.functions.length}`);
    console.log(`Events: ${table.events.length} → [${table.events.map(e => e.name).join(', ')}]`);
    console.log(`Structs: ${table.structs.length} → [${table.structs.map(s => s.name).join(', ')}]`);
    console.log(`Enums: ${table.enums.length}`);
    console.log(`Enum values: ${table.enumValues.length} → [${table.enumValues.map(e => e.name).join(', ')}]`);
    console.log(`Includes: ${table.includes.length}`);
    console.log(`Included symbols resolved: ${table.includedSymbols.size} → [${[...table.includedSymbols.keys()].join(', ')}]`);
    console.log(`Includes by file:`);
    for (const [file, names] of table.includesByFile) {
        console.log(`  ${file}: [${[...names].join(', ')}]`);
    }
    if (table.unresolvedIncludes.size > 0) {
        console.log(`Unresolved includes: ${[...table.unresolvedIncludes].join(', ')}`);
    }
    console.log(`Usages count: ${table.usages.size}`);
    console.log('');

    const allDiags = [
        ...analyzeSyntax(tokens, source),
        ...analyzeTypes(tokens, table),
        ...analyzeUnused(table),
        ...analyzeScope(tokens, table),
        ...analyzeControlFlow(tokens, table, source),
        ...analyzeCAPL(tokens, table)
    ];

    const errors = allDiags.filter(d => d.severity === 'error');
    const warnings = allDiags.filter(d => d.severity === 'warning');
    const infos = allDiags.filter(d => d.severity === 'info');

    console.log(`--- ERRORS (${errors.length}) ---`);
    errors.forEach(d => console.log(`  [Line ${d.line + 1}] [${d.rule}] ${d.message}`));

    console.log(`\n--- WARNINGS (${warnings.length}) ---`);
    warnings.forEach(d => console.log(`  [Line ${d.line + 1}] [${d.rule}] ${d.message}`));

    console.log(`\n--- INFO (${infos.length}) ---`);
    infos.forEach(d => console.log(`  [Line ${d.line + 1}] [${d.rule}] ${d.message}`));

    console.log(`\n--- SUMMARY ---`);
    console.log(`Errors: ${errors.length}`);
    console.log(`Warnings: ${warnings.length}`);
    console.log(`Info: ${infos.length}`);
    console.log(`Total: ${allDiags.length}\n`);
}

(async () => {
    const fixturesDir = path.join(__dirname, '..', 'test', 'fixtures');
    const files = ['include.can', 'test.can'];
    for (const f of files) {
        const full = path.join(fixturesDir, f);
        if (fs.existsSync(full)) {
            await analyzeFile(full);
            console.log('\n' + '='.repeat(60) + '\n\n');
        }
    }
})();
