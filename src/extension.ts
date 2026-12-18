/**
 * CAPL Linter - VSCode Extension Entry Point
 * Provides real-time diagnostics (errors, warnings, info) for .CAN files.
 */
import * as vscode from 'vscode';
import * as path from 'path';
import { tokenize } from './lexer';
import { buildSymbolTable } from './symbolTable';
import { resolveIncludes } from './includeResolver';
import { resolveSysvars } from './sysvarResolver';
import { Diag } from './analyzers/syntax';
import { analyzeSyntax } from './analyzers/syntax';
import { analyzeTypes } from './analyzers/type';
import { analyzeUnused } from './analyzers/unused';
import { analyzeScope } from './analyzers/scope';
import { analyzeControlFlow } from './analyzers/controlFlow';
import { analyzeCAPL } from './analyzers/capl';
import { SymbolIndex } from './symbolIndex';
import { DefinitionProvider } from './providers/definitionProvider';
import { CompletionProvider } from './providers/completionProvider';
import { HoverProvider } from './providers/hoverProvider';
import { SemanticColorProvider } from './providers/semanticColorProvider';

let diagnosticCollection: vscode.DiagnosticCollection;
let debounceTimer: NodeJS.Timeout | undefined;
let sysvarDebounceTimer: NodeJS.Timeout | undefined;

export function activate(context: vscode.ExtensionContext): void {
    diagnosticCollection = vscode.languages.createDiagnosticCollection('capl-linter');
    context.subscriptions.push(diagnosticCollection);

    // Register commands
    context.subscriptions.push(
        vscode.commands.registerCommand('capl-linter.analyzeFile', () => {
            const editor = vscode.window.activeTextEditor;
            if (editor && isCaplFile(editor.document)) {
                analyzeDocument(editor.document);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('capl-linter.clearDiagnostics', () => {
            diagnosticCollection.clear();
        })
    );

    // Analyze on document open
    for (const editor of vscode.window.visibleTextEditors) {
        if (isCaplFile(editor.document)) {
            analyzeDocument(editor.document);
        }
    }

    // Analyze on save
    context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument((doc) => {
            if (isCaplFile(doc) && getConfig('enableOnSave', true)) {
                analyzeDocument(doc);
                analyzeAllOpenCaplDocs(doc);   // refresh files that #include this one
            }
            // CANoe-related file changes (sysvars, DBC, etc.) affect all open CAPL files
            if (isCANoeRelatedFile(doc.fileName)) {
                analyzeAllOpenCaplDocs();
            }
        })
    );

    // Analyze on open
    context.subscriptions.push(
        vscode.workspace.onDidOpenTextDocument((doc) => {
            if (isCaplFile(doc)) {
                analyzeDocument(doc);
            }
        })
    );

    // Analyze on close (clear diagnostics)
    context.subscriptions.push(
        vscode.workspace.onDidCloseTextDocument((doc) => {
            diagnosticCollection.delete(doc.uri);
        })
    );

    // Analyze on change (debounced)
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument((event) => {
            const doc = event.document;
            if (isCaplFile(doc) && getConfig('enableOnType', true)) {
                if (debounceTimer) { clearTimeout(debounceTimer); }
                debounceTimer = setTimeout(() => {
                    analyzeDocument(doc);
                    // a .cin edit changes the symbols seen by every .can that includes it
                    if (doc.fileName.endsWith('.cin')) {
                        analyzeAllOpenCaplDocs(doc);
                    }
                }, getConfig('debounceMs', 500));
            }
            // CANoe-related file changes (sysvars, DBC, etc.) affect all open CAPL files
            if (isCANoeRelatedFile(doc.fileName) && !isCaplFile(doc)) {
                if (sysvarDebounceTimer) { clearTimeout(sysvarDebounceTimer); }
                sysvarDebounceTimer = setTimeout(() => {
                    analyzeAllOpenCaplDocs();
                }, getConfig('debounceMs', 500));
            }
        })
    );

    // IDE features: definition / completion / hover (gated by ideFeatures.enabled)
    const ideEnabled = getConfig('ideFeatures.enabled', true);
    if (ideEnabled) {
        const index = new SymbolIndex({
            maxDepth: getConfig('includeMaxDepth', 10),
            searchPaths: getConfig<string[]>('includeSearchPaths', []) ?? []
        });

        const sel: vscode.DocumentSelector = [{ scheme: 'file', language: 'capl' }];
        context.subscriptions.push(
            vscode.languages.registerDefinitionProvider(sel, new DefinitionProvider(index))
        );
        context.subscriptions.push(
            vscode.languages.registerCompletionItemProvider(sel, new CompletionProvider(index), '.', '(')
        );
        context.subscriptions.push(
            vscode.languages.registerHoverProvider(sel, new HoverProvider(index))
        );

        // Semantic coloring: function call-sites by origin (built-in / same-file / imported)
        const semanticColor = new SemanticColorProvider(index);
        context.subscriptions.push(
            vscode.languages.registerDocumentSemanticTokensProvider(sel, semanticColor, semanticColor.legend)
        );

        // Invalidate the edited file (+ reverse-dependents) so the index stays fresh
        context.subscriptions.push(
            vscode.workspace.onDidChangeTextDocument((e) => {
                if (isCaplFile(e.document)) { index.invalidate(e.document.uri.fsPath); }
            })
        );
        context.subscriptions.push(
            vscode.workspace.onDidSaveTextDocument((doc) => {
                if (isCaplFile(doc)) { index.invalidate(doc.uri.fsPath); }
            })
        );
    }
}

export function deactivate(): void {
    if (debounceTimer) { clearTimeout(debounceTimer); }
    if (sysvarDebounceTimer) { clearTimeout(sysvarDebounceTimer); }
    diagnosticCollection.dispose();
}

function isCaplFile(doc: vscode.TextDocument): boolean {
    return doc.languageId === 'capl' ||
           doc.fileName.endsWith('.can') ||
           doc.fileName.endsWith('.cin');
}

/** CANoe-related file extensions that can affect CAPL symbol resolution.
 *  When any of these changes, open CAPL documents are re-analyzed. */
const CANOE_FILE_EXTS = new Set([
    '.can', '.cin',           // CAPL source/include
    '.vsysvar', '.sysvar',    // system variables
    '.xml',                   // generic XML (system vars, configs)
    '.dbc', '.ldf', '.arxml', '.fibex', '.ndb',  // databases
    '.cfg', '.nl',            // CANoe config, node layers
    '.cdd', '.odx',           // diagnostics
    '.pkg', '.xvp', '.glc',   // panels, layouts
    '.ilf', '.env', '.cbf',   // IL, env, bus config
    '.mdf', '.blf', '.asc'    // measurement/logging
]);

/** True if the file extension is a known CANoe-related type that could
 *  affect CAPL symbol resolution. */
function isCANoeRelatedFile(fsPath: string): boolean {
    const lower = fsPath.toLowerCase();
    if (CANOE_FILE_EXTS.has(path.extname(lower))) return true;
    // Also check user-configured additional extensions
    const extra = getConfig<string[]>('additionalWatchExtensions', []) ?? [];
    return extra.some(ext => lower.endsWith(ext.toLowerCase()));
}

function getConfig<T>(key: string, defaultValue: T): T {
    const config = vscode.workspace.getConfiguration('capl-linter');
    return config.get<T>(key, defaultValue);
}

/** Read an included file's text from the open editor (live, possibly unsaved) when available,
 *  so edits to a .cin are reflected immediately in the including .can's diagnostics. */
function liveTextReader(absPath: string): Promise<string | null> {
    const norm = path.resolve(absPath);
    for (const d of vscode.workspace.textDocuments) {
        if (isCaplFile(d) && path.resolve(d.uri.fsPath) === norm) {
            return Promise.resolve(d.getText());
        }
    }
    return Promise.resolve(null);
}

/** Re-analyze every open CAPL document except `except` (already analyzed). Refreshes
 *  diagnostics in files that #include a just-edited/saved file. */
function analyzeAllOpenCaplDocs(except?: vscode.TextDocument): void {
    for (const doc of vscode.workspace.textDocuments) {
        if (doc !== except && isCaplFile(doc)) {
            analyzeDocument(doc);
        }
    }
}

async function analyzeDocument(doc: vscode.TextDocument): Promise<void> {
    try {
        const source = doc.getText();
        const basePath = path.dirname(doc.uri.fsPath);
        const diags = await runAnalysis(source, basePath);
        publishDiagnostics(doc, diags);
    } catch (err) {
        console.error('CAPL Linter error:', err);
    }
}

async function runAnalysis(source: string, basePath: string): Promise<Diag[]> {
    const tokens = tokenize(source);
    const table = buildSymbolTable(tokens);

    // Resolve #include files if enabled. This populates table.includedSymbols
    // so the scope and unused analyzers can see symbols from other files.
    const resolveEnabled = getConfig('resolveIncludes', true);
    const searchPaths = getConfig<string[]>('includeSearchPaths', []) ?? [];
    if (resolveEnabled) {
        const maxDepth = getConfig('includeMaxDepth', 10);
        await resolveIncludes(table, basePath, { maxDepth, searchPaths, fileReader: liveTextReader });
    }

    // Resolve .vsysvar system variable definitions to validate @Namespace::VarName references.
    // This is fast (reads small XML files) and always safe — an empty set is used if none found.
    table.sysvars = await resolveSysvars(basePath, { searchPaths });

    const allDiags: Diag[] = [];

    // Run all analyzers
    const syntaxDiags = analyzeSyntax(tokens, source);
    const typeDiags = analyzeTypes(tokens, table);
    const unusedDiags = analyzeUnused(table);
    const scopeDiags = analyzeScope(tokens, table);
    const controlFlowDiags = analyzeControlFlow(tokens, table, source);
    const caplDiags = analyzeCAPL(tokens, table);

    allDiags.push(...syntaxDiags);
    allDiags.push(...typeDiags);
    allDiags.push(...unusedDiags);
    allDiags.push(...scopeDiags);
    allDiags.push(...controlFlowDiags);
    allDiags.push(...caplDiags);

    return allDiags;
}

function publishDiagnostics(doc: vscode.TextDocument, diags: Diag[]): void {
    const showUnused = getConfig('showUnusedWarnings', true);
    const showInfo = getConfig('showInfoHints', true);

    const vsDiags: vscode.Diagnostic[] = [];

    for (const d of diags) {
        // Filter based on config
        if (d.severity === 'warning' && d.rule.startsWith('UNU') && !showUnused) { continue; }
        if (d.severity === 'info' && !showInfo) { continue; }

        const range = new vscode.Range(
            d.line, d.col,
            d.line, d.endCol
        );

        let vsSeverity: vscode.DiagnosticSeverity;
        switch (d.severity) {
            case 'error': vsSeverity = vscode.DiagnosticSeverity.Error; break;
            case 'warning': vsSeverity = vscode.DiagnosticSeverity.Warning; break;
            case 'info': vsSeverity = vscode.DiagnosticSeverity.Information; break;
            default: vsSeverity = vscode.DiagnosticSeverity.Warning;
        }

        const diag = new vscode.Diagnostic(range, `[${d.rule}] ${d.message}`, vsSeverity);
        diag.source = 'CAPL Linter';

        // Add related info for some rules
        if (d.rule === 'CAP-002') {
            diag.tags = [vscode.DiagnosticTag.Unnecessary];
        }
        if (d.rule.startsWith('UNU')) {
            diag.tags = [vscode.DiagnosticTag.Unnecessary];
        }

        vsDiags.push(diag);
    }

    diagnosticCollection.set(doc.uri, vsDiags);

    // Show summary in status bar
    const errors = vsDiags.filter(d => d.severity === vscode.DiagnosticSeverity.Error).length;
    const warnings = vsDiags.filter(d => d.severity === vscode.DiagnosticSeverity.Warning).length;
    const infos = vsDiags.filter(d => d.severity === vscode.DiagnosticSeverity.Information).length;

    // Update status bar item (create if needed)
    if (!statusBarItem) {
        statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        statusBarItem.command = 'workbench.action.showErrorsWarnings';
    }

    const parts: string[] = [];
    if (errors > 0) { parts.push(`$(error) ${errors}`); }
    if (warnings > 0) { parts.push(`$(warning) ${warnings}`); }
    if (infos > 0) { parts.push(`$(info) ${infos}`); }

    if (parts.length > 0) {
        statusBarItem.text = `CAPL ${parts.join(' ')}`;
        statusBarItem.show();
    } else {
        statusBarItem.text = '$(check) CAPL 正常';
        statusBarItem.show();
    }
}

let statusBarItem: vscode.StatusBarItem;
