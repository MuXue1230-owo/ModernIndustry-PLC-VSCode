import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    createConnection, Diagnostic, DiagnosticSeverity, ProposedFeatures, Range, TextDocuments, TextDocumentSyncKind, TextEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { Compiler, metrics, Result } from './compiler';
import { format, Isa, Navigation } from './language';
import { ext, inside, invocation, locate, project, Project, Settings } from './project';
import { content, diagnosticFile, fileUri, key, sources, Unit } from './sources';

const server = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const isa: Isa = JSON.parse(readFileSync(join(__dirname, 'isa.json'), 'utf8'));
let settings: Settings;
let roots: string[] = [];
let compiler: Compiler;
let revision = 0;
let timer: NodeJS.Timeout;
let checked = new Set<string>();
let indexes = new Map<string, Navigation>();
const virtual = new Map<string, string>();

server.onInitialize(params => {
    settings = params.initializationOptions.settings;
    roots = params.initializationOptions.roots;
    compiler = new Compiler(settings);
    return {
        capabilities: {
            textDocumentSync: TextDocumentSyncKind.Incremental, hoverProvider: true,
            completionProvider: { triggerCharacters: ['.', '<', '"', ':', '/'] },
            definitionProvider: true, referencesProvider: true, documentSymbolProvider: true,
            documentFormattingProvider: true,
        },
    };
});

function asUnit(d: TextDocument): Unit {
    return { uri: d.uri, path: URI.parse(d.uri).fsPath, text: d.getText(), language: d.languageId };
}

function changed() {
    const stamp = ++revision;
    clearTimeout(timer);
    timer = setTimeout(() => {
        refresh(stamp).catch(error => server.console.error(String(error)));
    }, 240);
}

function explain(result: Result, zh: boolean): string {
    const error = result.stderr.trim();
    if (!error.includes('Exception in thread')) return error || (zh ? '编译失败' : 'Compilation failed');
    return error.split(/\r?\n/)[0];
}

async function refresh(stamp: number) {
    const stale = () => stamp !== revision;
    const open = new Map<string,Unit>();
    const pending = new Map<string, Project>();
    const next = new Map<string,Navigation>();
    const problems = new Map<string, Diagnostic[]>();
    const states = new Map<string,string>();
    const add = (uri: string, diagnostic: Diagnostic) => {
        const list = problems.get(uri) ?? [];
        if (!list.some(d => JSON.stringify(d) === JSON.stringify(diagnostic))) list.push(diagnostic);
        problems.set(uri, list);
    };
    const error = (uri: string, message: string) => {
        add(uri, { source: 'MI PLC', message, severity: DiagnosticSeverity.Error,
            range: Range.create(0, 0, 0, 1) });
    };

    for (const doc of documents.all()) {
        if (!doc.uri.startsWith('file:')) continue;
        const file = asUnit(doc);
        open.set(key(file.path), file);
    }
    for (const file of open.values()) {
        if (!file.language.startsWith('mi-')) continue;
        states.set(file.uri, '');
        const root = roots.find(r => inside(r, file.path));
        const cfg = locate(file.path, root);
        if (!cfg && ext(file.path) === 'h') continue;
        try {
            const p = project(file.path, root, settings.target, cfg ? open.get(key(cfg))?.text : undefined);
            pending.set(key(p.entry), p);
        } catch (failure) {
            error(cfg ? fileUri(cfg) : file.uri, String(failure));
        }
    }
    for (const p of pending.values()) {
        if (stale()) return;
        let entry: Unit;
        try {
            entry = content(p.entry, open);
        } catch (failure) {
            error(fileUri(p.file ?? p.entry), String(failure));
            continue;
        }
        try {
            const overlays: [string,string][] = [];
            const linked = [...p.config.modules ?? [], ...Object.values(p.config.libraries ?? {})]
                .map(path => key(join(p.folder, path)));
            for (const file of open.values()) {
                if (linked.includes(key(file.path)) || (ext(p.entry) === 'c' && ext(file.path) === 'h' && inside(p.folder, file.path)))
                    overlays.push([file.path, file.text]);
            }
            const listing = ext(p.entry) === 'c'
                ? await compiler.request('', overlays, invocation(p, 'headers'), stale) : undefined;
            if (stale()) return;
            const group = sources(p, entry, open, listing?.stdout ?? '');
            const index = new Navigation(group, isa, settings.zh);
            for (const [uri, unit] of group.files) {
                next.set(uri, index);
                if (uri.startsWith('miplc-header:')) virtual.set(uri, unit.text);
            }
            if (!settings.diagnostics) continue;
            const result = await compiler.request(entry.text, overlays, invocation(p, 'simulate'), stale);
            if (stale() || !result) return;
            const summary = metrics(result.stdout);
            for (const uri of group.files.keys()) if (states.has(uri)) states.set(uri, summary);
            for (const issue of result.issues) {
                const file = diagnosticFile(p, group, issue.file) ?? entry;
                const line = Math.max(0, issue.line - 1), col = Math.max(0, issue.column - 1);
                const message = issue.detail || issue.code;
                add(file.uri, {
                    source: 'MI PLC', code: issue.code, message,
                    severity: issue.severity === 'warning' ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
                    range: Range.create(line, col, line, Math.max(col + 1, issue.end - 1)),
                });
            }
            if (result.code && !result.issues.some(i => i.severity === 'error')) error(entry.uri, explain(result, settings.zh));
        } catch (failure) {
            if (!stale()) error(entry.uri, String(failure));
        }
    }
    if (stale()) return;
    indexes = next;
    for (const uri of virtual.keys()) if (!next.has(uri) && !documents.get(uri)) virtual.delete(uri);
    for (const uri of new Set([...checked, ...problems.keys()])) {
        void server.sendDiagnostics({ uri, diagnostics: problems.get(uri) ?? [], version: documents.get(uri)?.version });
    }
    checked = new Set(problems.keys());
    void server.sendNotification('mi/metrics', Object.fromEntries(states));
}

function index(uri: string): Navigation | undefined {
    const doc = documents.get(uri);
    const known = indexes.get(uri);
    if (!doc || known?.group.files.get(uri)?.text === doc.getText()) return known;
    if (doc.getText().length > 1024 * 1024) return;
    const files = new Map(known?.group.files);
    const unit = asUnit(doc);
    files.set(uri, unit);
    return new Navigation({ files, headers: known?.group.headers ?? new Map() }, isa, settings.zh);
}

server.onRequest('mi/header', (uri: string) => virtual.get(uri) ?? '');
server.onNotification('mi/settings', (value: { settings: Settings; roots: string[] }) => {
    if (value.settings.java !== settings.java || value.settings.jar !== settings.jar) {
        compiler.dispose();
        compiler = new Compiler(value.settings);
    }
    settings = value.settings;
    roots = value.roots;
    changed();
});
server.onDidChangeWatchedFiles(changed);
documents.onDidChangeContent(changed);
documents.onDidClose(changed);
server.onCompletion(p => index(p.textDocument.uri)?.completions(p.textDocument.uri, p.position) ?? []);
server.onHover(p => index(p.textDocument.uri)?.hover(p.textDocument.uri, p.position));
server.onDefinition(p => index(p.textDocument.uri)?.definition(p.textDocument.uri, p.position));
server.onReferences(p => index(p.textDocument.uri)?.references(p.textDocument.uri, p.position, p.context.includeDeclaration) ?? []);
server.onDocumentSymbol(p => index(p.textDocument.uri)?.symbols(p.textDocument.uri) ?? []);
server.onDocumentFormatting(p => {
    const doc = documents.get(p.textDocument.uri);
    if (!doc || !doc.languageId.startsWith('mi-') || !doc.uri.startsWith('file:')) return [];
    const result = format(asUnit(doc), p.options.tabSize, p.options.insertSpaces);
    const text = doc.getText();
    return result === text ? [] : [TextEdit.replace(Range.create(doc.positionAt(0), doc.positionAt(text.length)), result)];
});
function dispose() { ++revision; clearTimeout(timer); compiler?.dispose(); }
server.onShutdown(dispose);
server.onExit(dispose);
documents.listen(server);
server.listen();
