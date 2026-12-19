import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vs from 'vscode';
import { Result } from '../src/compiler';

const { workspace, window, commands, Uri } = vs;
const cmd = commands.executeCommand;
const root = workspace.workspaceFolders![0].uri.fsPath;
const path = (name: string) => Uri.file(join(root, name));
const until = async <T>(probe: () => PromiseLike<T> | T, description: string) => {
    const end = Date.now() + 25000;
    do {
        const result = await probe();
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 125));
    } while (Date.now() < end);
    throw new Error(description + ' · ' + JSON.stringify(vs.languages.getDiagnostics().map(([u, ds]) =>
        [u.toString(), ds.map(d => [d.message,d.code])])));
};

export async function run() {
    assert.ok(workspace.isTrusted);
    const ext = vs.extensions.getExtension('MuXue1230-owo.modernindustry-plc');
    assert.ok(ext, 'Extension missing');
    await ext.activate();
    const main = path('pump/main.c'), header = path('pump/include/plant.h');
    await window.showTextDocument(main);
    const doc = await until(() => workspace.textDocuments.find(d => d.fileName === main.fsPath && d.languageId === 'mi-c'), 'MI C activation');
    const at = (s: string) => doc.positionAt(doc.getText().indexOf(s) + 2);
    const def = (name: string) => cmd<vs.Location[]>('vscode.executeDefinitionProvider', main, at(name));
    const jump = await until(async () => (await def('FLOOD_SENSOR'))?.[0], 'Local include navigation');
    assert.equal(jump.uri.fsPath, header.fsPath);
    const pack = await until(async () => (await def('WATER_LEVEL'))?.[0], 'Datapack navigation');
    assert.ok(pack.uri.fsPath.endsWith('limits.h') && pack.uri.fsPath.includes('factory'));
    const library = await until(async () => (await def('mi_write_bool'))?.[0], 'miplcstd.h navigation');
    assert.equal(library.uri.scheme, 'miplc-header');
    const sdk = await workspace.openTextDocument(library.uri);
    assert.match(sdk.getText(), /mi_write_bool/);
    const refs = await cmd<vs.Location[]>('vscode.executeReferenceProvider', main, at('FLOOD_SENSOR'));
    assert.ok(refs.some(r => r.uri.fsPath === main.fsPath));
    const items = await cmd<vs.CompletionList>('vscode.executeCompletionItemProvider', main, at('mi_write_bool'));
    assert.ok(items.items.some(i => i.label === 'mi_write_bool'));
    const symbols = await cmd<vs.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', main);
    assert.ok(symbols.some(s => s.name === 'scan'));
    const edits = await cmd<vs.TextEdit[]>('vscode.executeFormatDocumentProvider', main, { insertSpaces: true, tabSize: 4 });
    // VS Code may reduce a document replacement to the minimal insertion.
    let formatted = doc.getText();
    for (const e of edits.sort((a,b) => doc.offsetAt(b.range.start) - doc.offsetAt(a.range.start))) {
        formatted = formatted.slice(0, doc.offsetAt(e.range.start)) + e.newText + formatted.slice(doc.offsetAt(e.range.end));
    }
    assert.ok(formatted.includes('    mi_write_bool('), JSON.stringify(edits));
    const result = await cmd<Result>('miPlc.build', main);
    assert.equal(result?.code, 0, result?.stderr);
    const image = path('pump/build/main.mirm');
    assert.ok(existsSync(image.fsPath));
    const bytes = readFileSync(image.fsPath);
    assert.equal(bytes.subarray(0, 4).toString(), 'MIRM');
    assert.equal((await cmd<Result>('miPlc.test', main))?.code, 0);
    const tasks = await vs.tasks.fetchTasks({ type: 'mi-plc' });
    const build = tasks.find(t => t.definition.action === 'build' && /(?:^|[\\/])pump[\\/]mi-plc\.json$/.test(t.definition.project));
    assert.ok(build);
    renameSync(image.fsPath, image.fsPath + '.reference');
    const execution = await vs.tasks.executeTask(build);
    await until(() => existsSync(image.fsPath) && !vs.tasks.taskExecutions.includes(execution), 'Running a real build task');
    assert.deepEqual(readFileSync(image.fsPath), bytes);
    await window.showTextDocument(header);
    const h = await until(() => workspace.textDocuments.find(d => d.fileName === header.fsPath && d.languageId === 'mi-c'), 'MI header activation');
    const problems = () => vs.languages.getDiagnostics(header).filter(d => d.source === 'MI PLC');
    const replace = async (text: string) => {
        const edit = new vs.WorkspaceEdit();
        edit.replace(header, new vs.Range(h.positionAt(0), h.positionAt(h.getText().length)), text);
        assert.ok(await workspace.applyEdit(edit));
    };
    const old = h.getText();
    await replace(old + '#error water\n');
    const error = await until(() => problems().find(d => d.code === 'c.error'), 'Unsaved header diagnostics');
    assert.equal(error.range.start.line, 1);
    assert.equal(readFileSync(header.fsPath, 'utf8'), old);
    await replace(old);
    await until(() => problems().length === 0, 'Clear stale diagnostics');
    await h.save();
    const asm = await workspace.openTextDocument(path('single.mrasm'));
    assert.equal(asm.languageId, 'mi-risc-asm');
    const hover = await until(async () => (await cmd<vs.Hover[]>('vscode.executeHoverProvider', asm.uri, new vs.Position(2, 5)))?.[0], 'MI ISA hover');
    assert.match(hover.contents.map(c => typeof c === 'string' ? c : c.value).join(' '), /0x[0-9A-F]+/);
    const bios = await workspace.openTextDocument(path('firmware/diagnostic.mcasm'));
    await window.showTextDocument(bios);
    assert.equal(bios.languageId, 'mi-cisc-asm');
    const interrupt = bios.positionAt(bios.getText().indexOf('INT 24') + 1);
    const service = await until(async () => (await cmd<vs.Hover[]>('vscode.executeHoverProvider', bios.uri, interrupt))?.[0], 'BIOS hover');
    assert.match(service.contents.map(c => typeof c === 'string' ? c : c.value).join(' ').replaceAll('&nbsp;', ' '), /BIOS 24/);
    const post = await cmd<Result>('miPlc.test', bios.uri);
    assert.equal(post?.code, 0, post?.stderr);
    assert.match(post!.stdout, /POST=HANDOFF/);
    assert.match(post!.stdout, /@VIDEO=1/);
    const firmware = await cmd<Result>('miPlc.build', bios.uri);
    assert.equal(firmware?.code, 0, firmware?.stderr);
    assert.equal(readFileSync(path('firmware/build/diagnostic.mirm').fsPath).subarray(0,4).toString(), 'MIRM');
    const other = await workspace.openTextDocument(path('other.c'));
    assert.notEqual(other.languageId, 'mi-c');
    assert.deepEqual(readFileSync(image.fsPath), bytes);
    writeFileSync(join(root, 'passed.txt'), 'LSP diagnostics, headers, navigation, formatting, ISA hover, tasks, dual image, B-chip POST and tests OK\n');
}
