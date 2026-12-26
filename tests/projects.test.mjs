import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import api from '../build/tools.cjs';

const sdk = resolve('out');
const cfg = { java: api.javaBin(''), jar: join(sdk, 'mi-plc-cli.jar') };
const root = mkdtempSync(resolve('build', 'test projects-'));
const machine = new api.Compiler(cfg);
test.after(() => machine.dispose());
const hash = b => createHash('sha256').update(b).digest('hex');
const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));

function make(id, name = id, targets) {
    const folder = join(root, name);
    const t = api.template(id, sdk, targets);
    for (const [file, text] of t.files) {
        const path = join(folder, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
    }
    return api.project(join(folder, t.entry), root, 'cisc_3');
}
const preview = (p, changes = [], action = 'simulate') =>
    machine.request(readFileSync(p.entry, 'utf8'), changes, api.invocation(p, action));

test('all project templates run in the same Java compiler and satisfy their output assertions', async t => {
    for (const id of Object.keys(api.templates)) {
        await t.test(id, async () => {
            const p = make(id);
            const result = await preview(p);
            assert.equal(result.code, 0, result.stderr + '\n' + result.stdout);
            const output = await api.execute(cfg, api.invocation(p, 'test'));
            assert.equal(output.code, 0, output.stderr + '\n' + output.stdout);
            for (const target of p.config.targets) {
                assert.ok(api.metrics(result.stdout).includes(target.toUpperCase()));
                assert.ok(output.stdout.includes(target + ' MIRM='));
            }
            const observed = output.stdout.split(/\r?\n/).filter(line =>
                Object.keys(p.config.expect).some(key => line.startsWith(key + '=')));
            assert.equal(observed.length, p.config.targets.length * Object.keys(p.config.expect).length);
            const summary = output.stdout.split(/\r?\n/).filter(line => !observed.includes(line)).join('\n');
            assert.equal(result.stdout.replace(/^MIRM_SHA256=\w+\r?\n/, '').replaceAll('\r\n','\n'), summary);
        });
    }
});

test('all five CPUs install the editable BIOS console and produce the same bytes on disk and in memory', async t => {
    for (const cpu of api.cpus) await t.test(cpu, async () => {
        const p = make(cpu.startsWith('risc') ? 'bios_risc' : 'bios_cisc', 'diagnostic-' + cpu, [cpu]);
        const live = await preview(p);
        assert.equal(live.code, 0, live.stderr);
        assert.match(api.metrics(live.stdout), /BIOS .* cyc · HANDOFF · video custom/);
        assert.match(live.stdout, /POST=HANDOFF/);
        const saved = await api.execute(cfg, api.invocation(p, 'build'));
        assert.equal(saved.code, 0, saved.stderr);
        const image = readFileSync(p.output);
        assert.equal(image.subarray(0, 4).toString(), 'MIRM');
        assert.equal(hash(image), live.stdout.match(/MIRM_SHA256=(\w+)/)[1]);
        assert.equal(image[4], cpu.startsWith('risc') ? 1 : 2);
        const badOp = cpu.startsWith('risc')
            ? 'MOV R0, #1\n    MOV R1, #0\n    UDIV R0, R0, R1'
            : cpu === 'cisc_2'
                ? 'MOV AX, 1\n    MOV BX, 0\n    UDIV AX, BX'
                : 'MOV EAX, 1\n    MOV EBX, 0\n    UDIV EAX, EBX';
        const bad = readFileSync(p.entry, 'utf8').replace(/^main:\s*\n.*$/m, 'main:\n    ' + badOp);
        writeFileSync(p.entry, bad);
        const fault = await api.execute(cfg, api.invocation(p, 'build'));
        assert.notEqual(fault.code, 0, fault.stdout);
        assert.match(fault.stderr, /DIV_ZERO|FAULT/i);
        assert.deepEqual(readFileSync(p.output), image);
    });
});

test('POST on a small SRAM chip retains the HOLD code and TTY length for both targets', async () => {
    const p = make('bios_c', 'hold');
    p.config.ram = 32768;
    const live = await preview(p);
    assert.equal(live.code, 0, live.stderr);
    assert.match(api.metrics(live.stdout), /HOLD 64 · video basic/);
    assert.match(live.stdout, /POST=HOLD TTY=ADD SRAM\\x0a/);
    const failed = await api.execute(cfg, api.invocation(p, 'test'));
    assert.notEqual(failed.code, 0);
    assert.match(failed.stderr, /@HOLD expected .* got 64/);
    p.config.expect = { '@HOLD': 64, '@VIDEO': 0, '@TTY_BYTES': 9 };
    const passed = await api.execute(cfg, api.invocation(p, 'test'));
    assert.equal(passed.code, 0, passed.stderr);
    assert.equal(passed.stdout.match(/^@HOLD=64$/gm)?.length, 2);
});

test('one and two target builds preserve their machine code, hashes and the last successful ROM', async () => {
    const bytes = [];
    for (const targets of [['risc_2'], ['cisc_2'], ['risc_2', 'cisc_2']]) {
        const p = make('c', '泵-' + targets.join('+'), targets);
        const editor = await preview(p, [], 'check');
        assert.equal(editor.code, 0, editor.stderr);
        assert.ok(!existsSync(p.output));
        const built = await api.execute(cfg, api.invocation(p, 'build'));
        assert.equal(built.code, 0, built.stderr);
        const image = readFileSync(p.output);
        assert.equal(image.subarray(0, 4).toString(), 'MIRM');
        assert.equal(hash(image), editor.stdout.match(/MIRM_SHA256=(\w+)/)[1]);
        assert.equal(existsSync(p.output.replace('.mirm','.map')), targets.length === 1);
        bytes.push(image);
        if (targets.length === 2) {
            writeFileSync(p.entry, 'void scan(void) { =; }');
            assert.equal((await api.execute(cfg, api.invocation(p, 'build'))).code, 1);
            assert.deepEqual(readFileSync(p.output), image);
        }
    }
    function code(image, id) {
        for (let i = 0; i < image.readUInt16LE(16); i++) {
            const table = 20 + i * 16;
            if (image[table] === id) {
                const start = image.readUInt32LE(table + 4);
                return image.subarray(start, start + image.readUInt32LE(table + 12));
            }
        }
    }
    assert.deepEqual(bytes.map(b => b[4]), [1,2,3]);
    assert.deepEqual(code(bytes[2], 1), code(bytes[0], 1));
    assert.deepEqual(code(bytes[2], 2), code(bytes[1], 2));
    assert.notDeepEqual(code(bytes[2], 1), code(bytes[2], 2));
    assert.equal(code(bytes[0], 2), undefined);
    assert.equal(code(bytes[1], 1), undefined);
});

test('the live compiler maps unsaved headers and runtime faults without writing files', async () => {
    const p = make('c', 'live');
    const h = join(p.folder, 'include', 'plant.h');
    const old = readFileSync(h, 'utf8');
    const result = await preview(p, [[h, '\n#error pressure']]);
    assert.equal(result.code, 1);
    assert.equal(result.issues[0].file, h);
    assert.equal(result.issues[0].code, 'c.error');
    assert.deepEqual([result.issues[0].line,result.issues[0].column,result.issues[0].end], [2,8,16]);
    assert.equal(readFileSync(h,'utf8'), old);
    const fault = await machine.request('int buf[2], i = 4;\nvoid scan(void) { buf[i] = 1; }', [],
        api.invocation({ ...p, config: { source: 'main.c', targets: ['risc_2'] } }, 'simulate'));
    assert.equal(fault.code, 2, fault.stderr);
    assert.equal(fault.issues[0].line, 2);
    assert.match(fault.issues[0].detail, /PC=/);
    const obsolete = await machine.request('bad', [], api.invocation(p,'check'), () => true);
    assert.equal(obsolete, undefined);
    assert.equal((await preview(p)).code, 0);
    assert.ok(!existsSync(p.output));
});

test('project roots, language selection and command arguments are bounded', () => {
    const p = make('c', 'paths');
    assert.equal(api.isMiC(join(root,'other.c'),root), false);
    assert.equal(api.isMiC(join(root,'module.mi.h'),root), true);
    assert.equal(api.isMiC(join(p.folder,'include','plant.h'),root), true);
    assert.ok(!packageJson.contributes.languages.find(l => l.id === 'mi-c').extensions.includes('.c'));
    for (const c of [
        { source: '../other.c' }, { targets: ['cisc_2','cisc_3'] }, { dataPacks: ['../../plant'] }, { scans: 17 },
        { inputs: { 'garbage -o': 3 } }, { output: 'overwrite' }, { modules: ['../outside.mrasm'] }, { include: [root] },
    ]) assert.throws(() => api.parseConfig(JSON.stringify({ ...p.config, ...c }), p.folder));
    const asm = api.project(join(root,'a.mcasm'), root, 'risc_2');
    assert.deepEqual(asm.config.targets, ['cisc_2']);
    assert.ok(api.invocation(p, 'build').args.includes(p.entry));
    assert.ok(!api.invocation(p, 'check').args.includes('-o'));
    assert.equal(hash(readFileSync(cfg.jar)), JSON.parse(readFileSync(join(sdk, 'compiler.json'),'utf8')).sha256);
});
