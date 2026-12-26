import * as vscode from 'vscode';
import { LanguageClient, TransportKind } from 'vscode-languageclient/node';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { execute, metrics, Result } from './compiler';
import { Action, Cpu, cpus, ext, inside, invocation, isMiC, javaBin, languages, locate, project, Settings } from './project';
import { TaskProvider } from './tasks';
import { template, templateEntry, templates } from './templates';

let client: LanguageClient | undefined;
let sdk: string;
let output: vscode.OutputChannel;
let status: vscode.StatusBarItem;
let summaries: Record<string, string> = {};
const { commands, window, workspace, Uri } = vscode;

function chinese() {
    const locale = workspace.getConfiguration('miPlc').get('locale', 'auto' as string);
    return locale === 'zh' || (locale === 'auto' && vscode.env.language.startsWith('zh'));
}
function tr(zh: string, en: string) { return chinese() ? zh : en; }
function config(): Settings {
    const c = workspace.getConfiguration('miPlc');
    return {
        jar: c.get<string>('cliJar')?.trim() || join(sdk, 'mi-plc-cli.jar'),
        java: javaBin(c.get('java', '')), diagnostics: c.get('diagnostics', true),
        target: c.get<Cpu>('target', 'risc_2'), zh: chinese(),
    };
}
function root(uri: vscode.Uri) { return workspace.getWorkspaceFolder(uri)?.uri.fsPath; }
function options() {
    return { settings: config(), roots: (workspace.workspaceFolders ?? []).map(f => f.uri.fsPath).sort((a,b) => b.length - a.length) };
}
function trusted() {
    if (!workspace.isTrusted) throw new Error(tr('请先信任此工作区。', 'Trust this workspace to run the PLC compiler.'));
}
function active(uri?: vscode.Uri) {
    const file = uri ?? window.activeTextEditor?.document.uri;
    if (!file || file.scheme !== 'file') throw new Error(tr('请打开本地 PLC 文件。', 'Open a local PLC file.'));
    return file;
}

async function setC(doc: vscode.TextDocument, force = false) {
    if (doc.uri.scheme !== 'file' || doc.languageId === 'mi-c' || !/\.[ch]$/i.test(doc.fileName)) return;
    if (force || (workspace.isTrusted && isMiC(doc.fileName, root(doc.uri)))) {
        await vscode.languages.setTextDocumentLanguage(doc, 'mi-c');
    }
}

function updateStatus() {
    const doc = window.activeTextEditor?.document;
    if (!doc?.languageId.startsWith('mi-') || doc.uri.scheme !== 'file') return status.hide();
    const info = summaries[doc.uri.toString()];
    const cfg = locate(doc.fileName, root(doc.uri));
    let summary = config().target.toUpperCase();
    try {
        const p = project(doc.fileName, root(doc.uri), config().target);
        summary = p.config.targets.map(c => c.toUpperCase()).join(' + ');
    } catch { /* The LSP identifies the invalid field. */ }
    status.text = '$(circuit-board) ' + (info ? info.split(' · ').slice(0, 2).join(' · ') : summary);
    status.tooltip = [cfg, info?.split('   ').join('\n'), tr('点击选择 CPU', 'Click to choose a target CPU')].filter(Boolean).join('\n');
    status.show();
}

async function start(context: vscode.ExtensionContext) {
    if (client || !workspace.isTrusted) return;
    const watcher = workspace.createFileSystemWatcher('**/{mi-plc.json,*.h,*.zip,*.mrasm,*.mcasm,*.mipl,*.miplc,*.c,*.ld,*.st,*.sfc,*.fbd,*.rules}');
    const c = new LanguageClient('industrial-continuum-plc', 'Industrial Continuum PLC', {
        module: join(sdk, 'server.cjs'), transport: TransportKind.ipc,
    }, {
        documentSelector: [
            ...[...new Set(Object.values(languages))].map(language => ({ scheme: 'file', language })),
            { scheme: 'file', pattern: '**/mi-plc.json' }, { scheme: 'miplc-header' },
        ],
        initializationOptions: options(), synchronize: { fileEvents: watcher }, outputChannel: output,
    });
    client = c;
    context.subscriptions.push(watcher, c.onNotification('mi/metrics', (data: Record<string,string>) => {
        summaries = data;
        updateStatus();
    }));
    try {
        await c.start();
        for (const doc of [...workspace.textDocuments]) await setC(doc);
    } catch (error) {
        client = undefined;
        await c.dispose();
        throw error;
    }
}

async function targetList(ids: Cpu[], many: boolean) {
    const names = ids.map(id => ({ label: id.toUpperCase(), id }));
    return window.showQuickPick(names, { placeHolder: tr('选择目标 CPU', 'Select CPU'), canPickMany: many });
}

async function chooseCPU() {
    trusted();
    const doc = window.activeTextEditor?.document;
    const cfg = doc && doc.uri.scheme === 'file' && locate(doc.fileName, root(doc.uri));
    if (!cfg) {
        const choice = await window.showQuickPick(cpus, { placeHolder: tr('单文件默认 CPU', 'Default CPU for a single file') });
        if (choice) await workspace.getConfiguration('miPlc').update('target', choice, vscode.ConfigurationTarget.Global);
        return;
    }
    const configDoc = await workspace.openTextDocument(Uri.file(cfg));
    const p = project(cfg, root(configDoc.uri), config().target, configDoc.getText());
    const ids = cpus.filter(id => ext(p.entry) === 'rules' ? id === 'risc_1'
        : ext(p.entry) === 'mcasm' ? id.startsWith('cisc') : ext(p.entry) !== 'mrasm' || id.startsWith('risc'));
    const choice = await window.showQuickPick(ids.map(id => ({
        label: id.toUpperCase(), id, picked: p.config.targets.includes(id),
    })), { canPickMany: true, placeHolder: tr('每种架构最多选择一个型号', 'Pick one model per architecture') });
    if (!choice?.length) return;
    if (new Set(choice.map(c => c.id.split('_')[0])).size !== choice.length)
        throw new Error(tr('同一架构只能选一个型号。', 'Choose one model per architecture.'));
    const text = configDoc.getText();
    const match = /"targets"\s*:\s*(\[[^\]]*\])/.exec(text);
    if (!match) throw new Error('mi-plc.json · targets');
    const start = match.index + match[0].indexOf('[');
    const edit = new vscode.WorkspaceEdit();
    edit.replace(configDoc.uri, new vscode.Range(configDoc.positionAt(start), configDoc.positionAt(start + match[1].length)),
        JSON.stringify(choice.map(c => c.id)));
    if (!await workspace.applyEdit(edit) || !await configDoc.save()) throw new Error(tr('保存失败', 'Could not save mi-plc.json'));
    updateStatus();
}

async function createProject() {
    trusted();
    const selection = await window.showQuickPick((Object.keys(templates) as (keyof typeof templates)[])
        .map(id => ({ id, label: templates[id], description: templateEntry(id) })), { title: tr('新建 PLC 项目', 'New PLC project') });
    if (!selection) return;
    let targets: Cpu[] | undefined;
    if (selection.id === 'bios_risc' || selection.id === 'bios_cisc') {
        const family = selection.id === 'bios_risc' ? 'risc_' : 'cisc_';
        const cpu = await targetList(cpus.filter(id => id.startsWith(family)), false);
        if (!cpu || Array.isArray(cpu)) return;
        targets = [cpu.id];
    }
    const folders = await window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
        openLabel: tr('选择项目目录', 'Select project folder') });
    if (!folders?.length) return;
    const folder = folders[0].fsPath;
    const t = template(selection.id, sdk, targets);
    for (const name of t.files.keys()) if (existsSync(join(folder, name)))
        throw new Error(tr('已有同名文件，未写入', 'A file already exists. No files were written') + ' · ' + name);
    for (const [name, text] of t.files) {
        const file = join(folder, name);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, text, { flag: 'wx' });
    }
    if (!root(folders[0])) {
        await commands.executeCommand('vscode.openFolder', folders[0], { forceNewWindow: true });
        return;
    }
    const doc = await workspace.openTextDocument(Uri.file(join(folder, t.entry)));
    await window.showTextDocument(doc);
    await setC(doc);
}

async function run(action: Action, supplied?: vscode.Uri): Promise<Result | undefined> {
    trusted();
    const uri = active(supplied), settings = config();
    if (!isAbsolute(settings.jar)) throw new Error('miPlc.cliJar · ' + tr('请填写绝对路径', 'Use an absolute path'));
    if (!languages[ext(uri.fsPath)] && basename(uri.fsPath) !== 'mi-plc.json')
        throw new Error(tr('请先打开 PLC 源文件。', 'Open a PLC source file first.'));
    const p = project(uri.fsPath, root(uri), settings.target);
    if (action !== 'disasm') {
        const unsaved = workspace.textDocuments.filter(d => d.isDirty && d.uri.scheme === 'file'
            && inside(p.folder, d.fileName) && (languages[ext(d.fileName)] || d.fileName === p.file));
        if (unsaved.length) throw new Error(tr('构建前请保存', 'Save before running') + ' · '
            + unsaved.map(d => relative(p.folder, d.fileName)).join(', '));
    }
    if (action === 'test' && !Object.keys(p.config.expect ?? {}).length)
        throw new Error(tr('在 mi-plc.json 的 expect 填写预期输出。', 'Add expected outputs to expect in mi-plc.json.'));
    if (action === 'disasm' && !existsSync(p.output)) throw new Error(tr('请先编译 ROM。', 'Build the ROM first.'));
    let cpu = p.config.targets[0];
    if ((action === 'asm' || action === 'disasm') && p.config.targets.length > 1) {
        const choice = await targetList(p.config.targets, false);
        if (!choice || Array.isArray(choice)) return;
        cpu = choice.id;
    }
    const job = invocation(p, action, cpu);
    output.appendLine('\n> ' + action + ' · ' + p.entry + ' · ' + job.args[3]);
    const result = await window.withProgress({ location: vscode.ProgressLocation.Window, title: 'MI PLC · ' + action },
        () => execute(settings, job));
    if (result.stdout) output.append(result.stdout);
    if (result.stderr) output.append(result.stderr);
    if (result.code !== 0) {
        output.show(true);
        void window.showErrorMessage('MI PLC · ' + (result.stderr.trim().split(/\r?\n/)[0] || 'Exit ' + result.code));
    } else if (action === 'asm' || action === 'disasm') {
        const language = cpu.startsWith('risc') ? 'mi-risc-asm' : 'mi-cisc-asm';
        const doc = await workspace.openTextDocument({ language, content: result.stdout });
        await window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
    } else {
        if (action === 'simulate' || action === 'test') output.show(true);
        const message = action === 'build' ? tr('已写入 ', 'Built ') + relative(p.folder,p.output) : action + ' ✓';
        window.setStatusBarMessage('MI PLC · ' + message + ' · ' + metrics(result.stdout), 7000);
    }
    return result;
}

export async function activate(context: vscode.ExtensionContext) {
    sdk = context.asAbsolutePath('out');
    output = window.createOutputChannel('Industrial Continuum PLC');
    status = window.createStatusBarItem(vscode.StatusBarAlignment.Left, 30);
    status.command = 'miPlc.selectCPU';
    const report = (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        output.appendLine(message);
        void window.showErrorMessage('MI PLC · ' + message);
    };
    const register = (id: string, callback: (uri?: vscode.Uri) => unknown) =>
        context.subscriptions.push(commands.registerCommand('miPlc.' + id, async (uri?: vscode.Uri) => {
            try { return await callback(uri); } catch (error) { report(error); return undefined; }
        }));
    register('newProject', createProject);
    register('selectCPU', chooseCPU);
    register('miC', async uri => setC(await workspace.openTextDocument(active(uri)), true));
    register('headers', async () => {
        const doc = await workspace.openTextDocument(Uri.parse('miplc-sdk:/miplcstd.h'));
        return window.showTextDocument(doc, vscode.ViewColumn.Beside);
    });
    for (const action of ['build', 'check', 'simulate', 'test'] as const) register(action, uri => run(action, uri));
    register('showAssembly', uri => run('asm', uri));
    register('disassemble', uri => run('disasm', uri));
    context.subscriptions.push(output, status,
        workspace.registerTextDocumentContentProvider('miplc-header', {
            provideTextDocumentContent: uri => client?.sendRequest<string>('mi/header', uri.toString()) ?? '',
        }),
        workspace.registerTextDocumentContentProvider('miplc-sdk', {
            provideTextDocumentContent: () => readFile(join(sdk, 'include/miplcstd.h'), 'utf8'),
        }),
        vscode.tasks.registerTaskProvider('mi-plc', new TaskProvider(config)),
        workspace.onDidGrantWorkspaceTrust(() => start(context).catch(report)),
        workspace.onDidOpenTextDocument(doc => { void setC(doc).catch(report); }),
        workspace.onDidChangeWorkspaceFolders(() => client?.sendNotification('mi/settings', options())),
        workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('miPlc')) {
                void client?.sendNotification('mi/settings', options());
                updateStatus();
            }
        }),
        window.onDidChangeActiveTextEditor(updateStatus));
    await start(context);
    updateStatus();
}

export async function deactivate() {
    const instance = client;
    client = undefined;
    await instance?.stop();
}
