import * as vscode from 'vscode';
import { SymbolIndex, RawCompletion } from '../symbolIndex';
import { completionDetail } from './format';

const KIND_MAP: Record<RawCompletion['kind'], vscode.CompletionItemKind> = {
    function: vscode.CompletionItemKind.Function,
    variable: vscode.CompletionItemKind.Variable,
    event: vscode.CompletionItemKind.Event,
    struct: vscode.CompletionItemKind.Struct,
    enum: vscode.CompletionItemKind.Enum,
    enumValue: vscode.CompletionItemKind.EnumMember,
    type: vscode.CompletionItemKind.Keyword,
    keyword: vscode.CompletionItemKind.Keyword,
    builtin: vscode.CompletionItemKind.Function,
    member: vscode.CompletionItemKind.Field
};

export class CompletionProvider implements vscode.CompletionItemProvider {
    constructor(private index: SymbolIndex) {}
    async provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.CompletionItem[]> {
        await this.index.ensureParsed(doc.uri.fsPath);
        const items = this.index.completionsAt(doc.uri.fsPath, pos.line, pos.character);
        return items.map(c => {
            const item = new vscode.CompletionItem(c.label, KIND_MAP[c.kind]);
            item.detail = completionDetail(c);
            if (c.documentation) { item.documentation = c.documentation; }
            return item;
        });
    }
}
