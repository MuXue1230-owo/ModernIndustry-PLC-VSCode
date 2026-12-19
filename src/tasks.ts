import { basename, join, relative } from 'node:path';
import * as vscode from 'vscode';
import { execute } from './compiler';
import { Action, inside, invocation, project, Settings } from './project';

const actions: Action[] = ['build', 'check', 'simulate', 'test'];

export class TaskProvider implements vscode.TaskProvider {
    constructor(private readonly config: () => Settings) {}

    async provideTasks() {
        if (!vscode.workspace.isTrusted) return [];
        const tasks: vscode.Task[] = [];
        const files = await vscode.workspace.findFiles('**/mi-plc.json', '**/{node_modules,.git,build}/**', 64);
        for (const file of files) {
            const folder = vscode.workspace.getWorkspaceFolder(file);
            if (!folder) continue;
            for (const action of actions) {
                try {
                    const task = this.create(folder, { type: 'mi-plc', project: relative(folder.uri.fsPath, file.fsPath), action });
                    if (task) tasks.push(task);
                } catch { /* The editor reports an invalid project on the config file. */ }
            }
        }
        return tasks;
    }

    resolveTask(task: vscode.Task) {
        const scope = task.scope;
        if (!scope || typeof scope === 'number' || !vscode.workspace.isTrusted) return;
        return this.create(scope, task.definition);
    }

    private create(folder: vscode.WorkspaceFolder, def: vscode.TaskDefinition) {
        if (!actions.includes(def.action)) return;
        const cfg = this.config();
        const path = join(folder.uri.fsPath, def.project ?? 'mi-plc.json');
        if (!inside(folder.uri.fsPath, path) || basename(path) !== 'mi-plc.json') return;
        const p = project(path, folder.uri.fsPath, cfg.target);
        if (!p.file || p.file !== path) return;
        const job = invocation(p, def.action);
        const name = relative(folder.uri.fsPath, p.entry) + ' · ' + def.action;
        const run = new vscode.CustomExecution(async () => {
            const write = new vscode.EventEmitter<string>();
            const end = new vscode.EventEmitter<number>();
            const abort = new AbortController();
            return {
                onDidWrite: write.event, onDidClose: end.event,
                open: () => {
                    const print = (s: string) => write.fire(s.replace(/\r?\n/g,'\r\n'));
                    void execute(cfg, job, abort.signal).then(result => {
                        print(result.stdout + result.stderr);
                        end.fire(result.code);
                    }, failure => {
                        if (!abort.signal.aborted) { print(String(failure) + '\n'); end.fire(1); }
                    });
                },
                close: () => { abort.abort(); write.dispose(); end.dispose(); },
            };
        });
        const task = new vscode.Task(def, folder, name, 'MI PLC', run, '$mi-plc');
        if (def.action === 'build') task.group = vscode.TaskGroup.Build;
        else if (def.action === 'test') task.group = vscode.TaskGroup.Test;
        return task;
    }
}
