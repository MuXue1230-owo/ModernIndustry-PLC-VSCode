import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const extension = process.env.MI_TEST_EXTENSION || root;
process.chdir(root);
await mkdir('build', { recursive: true });
const test = await mkdtemp(resolve('build', 'vscode-'));
const folder = join(test, '工厂 demo');
const pump = join(folder, 'pump');
const data = join(pump, 'pack/data/factory/mi/plc_include');
await mkdir(data, { recursive: true });
await mkdir(join(pump, 'include'), { recursive: true });
await writeFile(join(folder, 'other.c'), 'int main(void) { return 0; }\n');
await writeFile(join(folder, 'single.mrasm'), '.global main\nmain:\n    MOV R0, #42\n    HLT\n');
await writeFile(join(data, 'limits.h'), '#define WATER_LEVEL 1\n');
await writeFile(join(pump, 'include/plant.h'), '#define FLOOD_SENSOR "rig.FLOODED"\n');
await writeFile(join(pump, 'mi-plc.json'), JSON.stringify({
    source: 'main.c', targets: ['risc_2','cisc_2'], include: ['include'], dataPacks: ['pack'],
    inputs: { 'rig.FLOODED': 1 }, expect: { 'drain.RUN': 1 },
}));
await writeFile(join(pump, 'main.c'), [
    '#include <miplcstd.h>', '#include "plant.h"', '#include <factory:limits.h>',
    'void scan(void) {', 'mi_write_bool("drain.RUN", mi_read_i32(FLOOD_SENSOR) >= WATER_LEVEL);', '}', '',
].join('\n'));
const bios = join(folder, 'firmware');
await mkdir(bios, { recursive: true });
await writeFile(join(bios, 'mi-plc.json'), JSON.stringify({
    source: 'diagnostic.mcasm', targets: ['cisc_3'], central: true, ram: 65536, rom: 16384,
    expect: { '@HOLD': 0, '@VIDEO': 1 },
}));
await writeFile(join(bios, 'diagnostic.mcasm'), await readFile(join(extension, 'out/examples/diagnostic32.mcasm')));
const exe = process.env.MI_VSCODE ?? await downloadAndUnzipVSCode(process.env.MI_VSCODE_VERSION ?? 'stable');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VSCODE_IPC_HOOK_CLI;
const child = spawn(exe, [
    '--user-data-dir=' + join(test, 'profile'), '--extensions-dir=' + join(test, 'extensions'),
    '--disable-extensions', '--disable-workspace-trust', '--disable-telemetry', '--disable-updates',
    '--skip-welcome', '--skip-release-notes', '--disable-gpu', '--new-window',
    ...process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [],
    '--extensionDevelopmentPath=' + extension, '--extensionTestsPath=' + join(root, 'build/editor.cjs'), folder,
], { stdio: 'inherit', windowsHide: true, env, timeout: 120000 });
const code = await new Promise((done, fail) => { child.on('exit', done); child.on('error', fail); });
if (code !== 0 || !existsSync(join(folder, 'passed.txt'))) throw new Error('Extension host failed (' + code + '): ' + test);
console.log(await readFile(join(folder, 'passed.txt'), 'utf8'));
