import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { grammar } from './syntax.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(root);
const lock = JSON.parse(await readFile('sdk.lock.json', 'utf8'));
const sdk = [process.env.MI_SOURCE_DIR, 'build/IndustrialContinuum', 'build/ModernIndustry', '../IndustrialContinuum', '../ModernIndustry', '../MI']
    .filter(Boolean).map(folder => resolve(folder)).find(p => existsSync(join(p, 'mi-plc/build/libs/mi-plc-cli.jar')));
if (!sdk) throw new Error('Build :mi-plc:cliJar in the pinned IndustrialContinuum checkout and set MI_SOURCE_DIR to its root.');

await Promise.all(['out/syntax', 'out/include', 'out/examples', 'build'].map(d => mkdir(d, { recursive: true })));
const compiler = join(sdk, 'mi-plc/build/libs/mi-plc-cli.jar');
await copyFile(compiler, 'out/mi-plc-cli.jar');
const sha256 = createHash('sha256').update(await readFile(compiler)).digest('hex');
await writeFile('out/compiler.json', JSON.stringify({ ...lock, sha256 }, null, 2) + '\n');
for (const file of await readdir(join(sdk, 'mi-plc/include'))) {
    if (file.endsWith('.h')) await copyFile(join(sdk, 'mi-plc/include', file), join('out/include', file));
}
for (const file of ['drain.st', 'drain.c', 'drain.mrasm', 'drain.mcasm', 'boot.c']) {
    await copyFile(join(sdk, 'mi-plc/examples', file), join('out/examples', file));
}

// Generate editable B-chip sources from the exact firmware shipped with the compiler.
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
for (const cpu of ['risc_2', 'cisc_2', 'cisc_3']) {
    const asm = execFileSync(java, ['-Dfile.encoding=UTF-8', '-jar', compiler, 'bios-example', cpu],
        { encoding: 'utf8', windowsHide: true, timeout: 30000 }).replaceAll('\r\n', '\n');
    if (!asm.includes('#@target bios\n') || !asm.includes('debug_console:')) throw new Error('Bad BIOS image for ' + cpu);
    const file = cpu === 'risc_2' ? 'diagnostic.mrasm' : cpu === 'cisc_2' ? 'diagnostic.mcasm' : 'diagnostic32.mcasm';
    await writeFile(join('out/examples', file), asm);
}

// The instruction manual is generated from MI's two decoders. Use its mnemonics, operands and cycle prices.
const tables = { risc: [], cisc: [] };
let family;
for (const line of (await readFile(join(sdk, 'docs/plc-asm.md'), 'utf8')).split(/\r?\n/)) {
    if (/^## (RISC|CISC)$/.test(line)) family = line.substring(3).toLowerCase();
    if (!family || !/^\| [0-9A-F]{2,4} \|/.test(line)) continue;
    const [opcode, name, form, operands, flags, cycles, check] = line.split('|').map(x => x.trim()).slice(1);
    tables[family].push({ name, opcode, form, operands, flags, cycles, check });
}
if (tables.risc.length < 40 || tables.cisc.length < 100) throw new Error('Incomplete MI instruction catalog');
await writeFile('out/isa.json', JSON.stringify(tables) + '\n');
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
for (const { id } of pkg.contributes.languages) {
    await writeFile('out/syntax/' + id + '.json', JSON.stringify(grammar(id, tables), null, 2) + '\n');
}

const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['vscode'], metafile: true };
const bundle = await build({ ...common, entryPoints: ['src/extension.ts', 'src/server.ts'],
    outdir: 'out', outExtension: { '.js': '.cjs' }, legalComments: 'inline' });
await Promise.all(['editor', 'tools'].map(entry => build({ ...common, entryPoints: ['tests/' + entry + '.ts'],
    outfile: 'build/' + entry + '.cjs' })));

// Include notices for bundled runtime dependencies. Build-only dependencies are not in the VSIX.
const depDirs = new Set();
for (const input of Object.keys(bundle.metafile.inputs)) {
    if (!input.startsWith('node_modules/')) continue;
    const pieces = input.split('/');
    const first = pieces.lastIndexOf('node_modules') + 1;
    const dir = pieces.slice(0, first + (pieces[first].startsWith('@') ? 2 : 1)).join('/');
    depDirs.add(dir);
}
let notices = 'MI PLC CLI, target headers and examples\n' + lock.repository + ' at ' + lock.revision
    + '\nLGPL-3.0-only. See COPYING and LICENSE. To replace the compiler, set miPlc.cliJar.\n';
for (const dir of [...depDirs].sort()) {
    const dep = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    const license = (await readdir(dir)).find(file => /^(license|licence)(\.md|\.txt)?$/i.test(file));
    notices += '\n\n' + (dep.name || basename(dir)) + ' ' + (dep.version || '') + ' · ' + dep.license + '\n';
    if (license) notices += (await readFile(join(dir, license), 'utf8')).trim();
    else if (dep.name.startsWith('vscode-')) notices += (await readFile('node_modules/vscode-languageclient/License.txt', 'utf8')).trim();
    else throw new Error('Missing license in ' + dir);
}
await writeFile('out/THIRD_PARTY_NOTICES.txt', notices + '\n');
console.log('Bundled MI PLC compiler ' + sha256.slice(0, 12) + ' and ' + (tables.risc.length + tables.cisc.length) + ' instruction forms');
