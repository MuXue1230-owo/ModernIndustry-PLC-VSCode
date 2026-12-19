import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import api from '../build/tools.cjs';

const isa = JSON.parse(readFileSync('out/isa.json','utf8'));
const source = (language, text) => ({ language, text, uri: 'file:///project/main', path: '/project/main' });
function nav(unit) {
    return new api.Navigation({ files: new Map([[unit.uri, unit]]), headers: new Map() }, isa, true);
}

test('each of the 257 forms has an architecture-specific grammar entry, including literal dots', () => {
    assert.equal(isa.risc.length + isa.cisc.length, 257);
    for (const family of ['risc','cisc']) {
        const id = 'mi-' + family + '-asm';
        const syntax = JSON.parse(readFileSync('out/syntax/' + id + '.json','utf8'));
        const regex = new RegExp(syntax.patterns.find(p => p.name === 'keyword.control.instruction').match.slice(4),'i');
        for (const op of isa[family]) assert.ok(regex.test(op.name), op.name);
        if (family === 'cisc') assert.ok(!regex.test('RLOxST'));
        const unit = source(id, 'main:\n    MOV ' + (family === 'risc' ? 'R0, #0' : 'AX, 0') + '\n    HLT\n');
        assert.match(nav(unit).hover(unit.uri, { line: 1, character: 6 }).contents.value, /周期/);
    }
});

test('B-chip hints distinguish the instruction, architecture and operand from comments', () => {
    const r = source('mi-risc-asm', '    SVC #24  ; INT 23\n#@target bi\n    SVC #16 ; SVC #24\n');
    const c = source('mi-cisc-asm', 'INT 0x17\n; INT 24\nINT 1\n');
    const hint = (unit, line, character) => nav(unit).hover(unit.uri, { line, character })?.contents.value;
    assert.match(hint(r, 0, 5), /BIOS 24.*R0.*显示入口/);
    assert.match(hint(r, 2, 5), /BIOS 16.*终端/);
    assert.match(hint(c, 0, 1), /BIOS 23.*DX:AX.*停机/);
    assert.equal(hint(c, 1, 3), undefined);
    assert.doesNotMatch(hint(c, 2, 1), /BIOS/);
    assert.ok(nav(r).completions(r.uri, { line: 1, character: 11 }).some(i => i.label === 'bios' && i.detail.includes('B 槽')));
});

test('ST and C formatting is idempotent and leaves comments, strings and macros intact', () => {
    const st = source('mi-st','IF x THEN\r\ny := 3;\r\nELSE\r\ny := 0;\r\nEND_IF\r\n');
    assert.equal(api.format(st, 2, true),'IF x THEN\r\n  y := 3;\r\nELSE\r\n  y := 0;\r\nEND_IF\r\n');
    const c = source('mi-c', ['#define HI(x) \\', ' (x)', 'void scan(void) {',
        '/* }', '  do not touch */', 'mi_write_bool("tank.}OPEN", true); // {', '}', ''].join('\n'));
    const text = api.format(c, 4, true);
    assert.ok(text.includes('    mi_write_bool("tank.}OPEN", true); // {\n}'));
    assert.ok(text.includes('\n (x)\n') && text.includes('\n  do not touch */\n'));
    assert.equal(api.format({ ...c,text }, 4, true), text);
});

test('Chinese symbols use UTF-16 ranges, and strings or comments never create references', () => {
    const unit = source('mi-st', 'VAR 流量, 计数 : INT; END_VAR\n计数 := 流量; # 流量\nx := "流量";');
    const n = nav(unit);
    const p = { line: 1, character: 7 };
    assert.deepEqual(n.definition(unit.uri,p).range.start, { line: 0, character: 4 });
    assert.equal(n.references(unit.uri,p,true).length, 2);
    assert.equal(n.references(unit.uri,p,false).length, 1);
    assert.ok(n.symbols(unit.uri).some(s => s.name === '计数'));
    const asm = source('mi-cisc-asm','loop:\n    JMP loop ; loop');
    assert.equal(nav(asm).definition(asm.uri, { line: 1,character: 9 }).range.start.line, 0);
});

test('shared headers resolve inside their own namespace, never by implicitly including a private file', () => {
    const headers = new Map(['plant.h','ns:dir/plant.h','ns:root.h','private.h'].map(name => [name, { name, uri: name }]));
    assert.equal(api.resolveHeader(headers, 'ns:dir/pump.h', 'plant.h', true).name, 'ns:dir/plant.h');
    assert.equal(api.resolveHeader(headers, 'ns:dir/pump.h', 'root.h', true).name, 'ns:root.h');
    assert.equal(api.resolveHeader(headers, 'ns:dir/pump.h', 'private.h', true), undefined);
    assert.equal(api.resolveHeader(headers, undefined, 'private.h', true).name, 'private.h');
});
