/**
 * SemanticColorProvider — colors function CALL-SITE identifiers by origin:
 *   built-in (green) / same-file (blue) / imported via #include (orange).
 * Reuses the shared SymbolIndex classifications. Thin wrapper over vscode semantic tokens.
 */
import * as vscode from 'vscode';
import { SymbolIndex } from '../symbolIndex';

/** Dot-free type names — VSCode parses '.' as a type/modifier separator in semanticTokenColors keys. */
export const SEMANTIC_LEGEND_TYPES = ['caplBuiltin', 'caplLocalFunction', 'caplImportedFunction'];

export class SemanticColorProvider implements vscode.DocumentSemanticTokensProvider {
    constructor(private index: SymbolIndex) {}

    get legend(): vscode.SemanticTokensLegend {
        return new vscode.SemanticTokensLegend(SEMANTIC_LEGEND_TYPES);
    }

    async provideDocumentSemanticTokens(
        doc: vscode.TextDocument,
        _token: vscode.CancellationToken
    ): Promise<vscode.SemanticTokens> {
        await this.index.ensureParsed(doc.uri.fsPath);
        const classifications = this.index.getCallSiteClassifications(doc.uri.fsPath);
        // Delta encoding requires strictly ascending, non-overlapping (line, char) order.
        classifications.sort((a, b) => a.line - b.line || a.char - b.char);
        const builder = new vscode.SemanticTokensBuilder(this.legend);
        for (const c of classifications) {
            const idx = SEMANTIC_LEGEND_TYPES.indexOf(c.type);
            if (idx < 0) { continue; }
            builder.push(c.line, c.char, c.length, idx, 0);
        }
        return builder.build();
    }
}
