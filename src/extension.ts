import * as vscode from 'vscode';

interface Config {
    enabled: boolean;
    countType: 'characters' | 'charactersNoSpaces' | 'words';
    includeEmptyLines: boolean;
    displayFormat: string;
    color: string;
    fontStyle: string;
    targetLevels: number[];
}

let decorationType: vscode.TextEditorDecorationType | undefined;
let outputChannel: vscode.OutputChannel;

export function activate(context: vscode.ExtensionContext) {
    let timeout: NodeJS.Timeout | undefined = undefined;

    outputChannel = vscode.window.createOutputChannel('Markdown Section Counter');
    outputChannel.appendLine('Extension activated');

    function getConfig(): Config {
        const config = vscode.workspace.getConfiguration('markdownSectionCounter');
        return {
            enabled: config.get('enabled', true),
            countType: config.get('countType', 'characters'),
            includeEmptyLines: config.get('includeEmptyLines', false),
            displayFormat: config.get('displayFormat', ' ({count})'),
            color: config.get('color', '#888888'),
            fontStyle: config.get('fontStyle', 'italic'),
            targetLevels: config.get('targetLevels', [1, 2, 3, 4, 5, 6])
        };
    }

    function createDecorationType(config: Config): vscode.TextEditorDecorationType {
        return vscode.window.createTextEditorDecorationType({
            after: {
                margin: '0 0 0 1em',
                color: config.color,
                fontStyle: config.fontStyle
            }
        });
    }

    function countContent(text: string, config: Config): number {
        if (!config.includeEmptyLines) {
            text = text.split('\n').filter(line => line.trim().length > 0).join('\n');
        }

        switch (config.countType) {
            case 'characters':
                return text.length;
            case 'charactersNoSpaces':
                return text.replace(/\s/g, '').length;
            case 'words':
                // TODO: Improve word counting for CJK languages
                const words = text.match(/[\u4e00-\u9fff\u3040-\u309f\u30a0-\u30ff]+|[a-zA-Z0-9]+/g);
                return words ? words.length : 0;
            default:
                return text.length;
        }
    }

    async function updateDecorations(editor: vscode.TextEditor) {
        outputChannel.appendLine(`\n=== updateDecorations called ===`);
        outputChannel.appendLine(`Document: ${editor.document.uri.toString()}`);
        outputChannel.appendLine(`Language: ${editor.document.languageId}`);
        
        const config = getConfig();
        outputChannel.appendLine(`Config enabled: ${config.enabled}`);

        if (!config.enabled || editor.document.languageId !== 'markdown') {
            outputChannel.appendLine('Skipping: not enabled or not markdown');
            if (decorationType) {
                editor.setDecorations(decorationType, []);
            }
            return;
        }

        if (decorationType) {
            decorationType.dispose();
        }
        decorationType = createDecorationType(config);

        const decorations: vscode.DecorationOptions[] = [];

        try {
            outputChannel.appendLine('Calling executeDocumentSymbolProvider...');
            
            const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
                'vscode.executeDocumentSymbolProvider',
                editor.document.uri
            );

            outputChannel.appendLine(`Symbols returned: ${symbols ? symbols.length : 'null'}`);

            if (!symbols || symbols.length === 0) {
                outputChannel.appendLine('No symbols found');
                return;
            }

            // Flatten and filter headers based on targetLevels
            function extractHeaders(symbols: vscode.DocumentSymbol[], headers: Array<{symbol: vscode.DocumentSymbol, level: number}> = []): Array<{symbol: vscode.DocumentSymbol, level: number}> {
                for (const symbol of symbols) {
                    // Markdown headers returned as SymbolKind.String
                    if (symbol.kind === vscode.SymbolKind.String || symbol.kind === vscode.SymbolKind.Module) {
                        const level = getHeaderLevel(symbol.name);
                        if (level > 0 && config.targetLevels.includes(level)) {
                            headers.push({ symbol, level });
                        }
                    }
                    // Exclusively process children to find nested headers
                    if (symbol.children && symbol.children.length > 0) {
                        extractHeaders(symbol.children, headers);
                    }
                }
                return headers;
            }

            const headers = extractHeaders(symbols).sort((a, b) => 
                a.symbol.range.start.line - b.symbol.range.start.line
            );

            outputChannel.appendLine(`Filtered headers: ${headers.length}`);
            headers.forEach((header, i) => {
                outputChannel.appendLine(`Header ${i}: level=${header.level}, name="${header.symbol.name}", line=${header.symbol.range.start.line}`);
            });

            for (let i = 0; i < headers.length; i++) {
                const currentHeader = headers[i];
                const nextSameOrHigherLevel = headers.slice(i + 1).find(h => h.level <= currentHeader.level);
                const nextAnyLevel = headers[i + 1];

                const directEndLine = nextAnyLevel ? nextAnyLevel.symbol.range.start.line : editor.document.lineCount;
                let directText = '';
                for (let line = currentHeader.symbol.range.start.line + 1; line < directEndLine; line++) {
                    directText += editor.document.lineAt(line).text + '\n';
                }

                const withChildrenEndLine = nextSameOrHigherLevel ? nextSameOrHigherLevel.symbol.range.start.line : editor.document.lineCount;
                let withChildrenText = '';
                for (let line = currentHeader.symbol.range.start.line + 1; line < withChildrenEndLine; line++) {
                    withChildrenText += editor.document.lineAt(line).text + '\n';
                }

                const countDirect = countContent(directText, config);
                const countWithChildren = countContent(withChildrenText, config);

                outputChannel.appendLine(`Header "${currentHeader.symbol.name}": direct=${countDirect}, withChildren=${countWithChildren}`);

                const displayText = config.displayFormat
                    .replace('{count}', countDirect.toString())
                    .replace('{countWithChildren}', countWithChildren.toString());

                const decoration: vscode.DecorationOptions = {
                    range: new vscode.Range(
                        currentHeader.symbol.range.start.line,
                        0,
                        currentHeader.symbol.range.start.line,
                        editor.document.lineAt(currentHeader.symbol.range.start.line).text.length
                    ),
                    renderOptions: {
                        after: {
                            contentText: displayText,
                        }
                    }
                };
                decorations.push(decoration);
            }

            outputChannel.appendLine(`Setting ${decorations.length} decorations`);
            editor.setDecorations(decorationType, decorations);
            outputChannel.appendLine('Decorations set successfully');
        } catch (error) {
            outputChannel.appendLine(`Error: ${error}`);
            console.error('Error updating decorations:', error);
        }
    }

    function getHeaderLevel(name: string): number {
        const match = name.match(/^(#{1,6})\s/);
        return match ? match[1].length : 0;
    }

    function triggerUpdateDecorations(editor: vscode.TextEditor | undefined) {
        if (timeout) {
            clearTimeout(timeout);
        }
        timeout = setTimeout(() => {
            if (editor) {
                updateDecorations(editor);
            }
        }, 500);
    }

    vscode.window.onDidChangeActiveTextEditor(editor => {
        outputChannel.appendLine('Active editor changed');
        if (editor) {
            triggerUpdateDecorations(editor);
        }
    }, null, context.subscriptions);

    vscode.workspace.onDidChangeTextDocument(event => {
        const editor = vscode.window.activeTextEditor;
        if (editor && event.document === editor.document) {
            triggerUpdateDecorations(editor);
        }
    }, null, context.subscriptions);

    vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('markdownSectionCounter')) {
            outputChannel.appendLine('Configuration changed');
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                updateDecorations(editor);
            }
        }
    }, null, context.subscriptions);

    if (vscode.window.activeTextEditor) {
        outputChannel.appendLine('Initial editor found, triggering update');
        triggerUpdateDecorations(vscode.window.activeTextEditor);
    }
}

export function deactivate() {
    if (decorationType) {
        decorationType.dispose();
    }
    if (outputChannel) {
        outputChannel.dispose();
    }
}
