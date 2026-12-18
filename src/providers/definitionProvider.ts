import * as vscode from 'vscode';
import { SymbolIndex } from '../symbolIndex';

export class DefinitionProvider implements vscode.DefinitionProvider {
    constructor(private index: SymbolIndex) {}
    async provideDefinition(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Definition> {
        await this.index.ensureParsed(doc.uri.fsPath);
        const locs = this.index.findDefinition(doc.uri.fsPath, pos.line, pos.character);
        return locs.map(d => new vscode.Location(
            vscode.Uri.file(d.file),
            new vscode.Position(d.line, d.col)
        ));
    }
}
