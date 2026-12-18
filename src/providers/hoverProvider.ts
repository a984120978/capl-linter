import * as vscode from 'vscode';
import { SymbolIndex } from '../symbolIndex';
import { formatHoverBody } from './format';

export class HoverProvider implements vscode.HoverProvider {
    constructor(private index: SymbolIndex) {}
    async provideHover(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Hover | undefined> {
        await this.index.ensureParsed(doc.uri.fsPath);
        const h = this.index.hoverAt(doc.uri.fsPath, pos.line, pos.character);
        if (!h) { return undefined; }
        const md = new vscode.MarkdownString(formatHoverBody(h));
        return new vscode.Hover(md);
    }
}
