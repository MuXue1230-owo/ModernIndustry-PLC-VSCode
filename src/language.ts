import {
    CompletionItem, CompletionItemKind as K, DocumentSymbol, Hover, Location, Position, Range, SymbolKind as S,
} from 'vscode-languageserver/node';
import { Sources, Unit, resolveHeader } from './sources';

export interface Instruction {
    opcode: string; name: string; form: string; operands: string; cycles: string; flags: string; check: string;
}
export interface Isa { risc: Instruction[]; cisc: Instruction[] }
interface Definition { name: string; kind: S; detail: string; location: Location }
interface Line { raw: string; code: string; startInComment: boolean }

const types = 'INT REAL BOOL ARRAY OF ID ORDER_HANDLE ADDRESS COUNTER INDEX';
const blocks = 'TON TOF TP PID CTU CTD CTUD R_TRIG F_TRIG SR RS ALARM RAMP MIN MAX LIMIT AVG ABS SQRT ROUND SEL MUX SCALE ARR_SUM ARR_COPY ARR_FIND';
const keys = 'VAR END_VAR VAR_INPUT VAR_OUTPUT RETAIN IF THEN ELSIF ELSE END_IF CASE END_CASE FOR TO BY DO END_FOR WHILE END_WHILE REPEAT UNTIL END_REPEAT RETURN EXIT TASK END_TASK BACKGROUND ON TIMEOUT FUNCTION END_FUNCTION FUNCTION_BLOCK END_FUNCTION_BLOCK STEP TRANS INITIAL SCAN TRUE FALSE AND OR XOR NOT MOD';
const cKeys = 'void int short char unsigned signed float bool struct union typedef enum return if else for while do switch case break continue const static inline sizeof true false';
const identifier = /[\p{L}_$][\p{L}\p{M}\p{N}_$]*/gu;
const isAsm = (unit: Unit) => unit.language.endsWith('-asm');
const loc = (uri: string, line: number, at: number, size: number) => Location.create(uri, Range.create(line, at, line, at + size));

// Preserve UTF-16 offsets. Strings and comments must not turn into declarations or references.
function lines(unit: Unit): Line[] {
    const c = unit.language === 'mi-c', asm = isAsm(unit);
    let block = false;
    return unit.text.split(/\r?\n/).map(raw => {
        const startInComment = block;
        let code = '', quote = '';
        for (let i = 0; i < raw.length; i++) {
            const a = raw[i], b = raw[i + 1];
            if (block) {
                code += ' ';
                if (a === '*' && b === '/') { code += ' '; block = false; i++; }
            } else if (quote) {
                code += ' ';
                if (a === '\\' && b) { code += ' '; i++; }
                else if (a === quote) quote = '';
            } else if (a === '"' || (a === "'" && c)) {
                quote = a; code += ' ';
            } else if (a === '/' && b === '*' && c) {
                code += '  '; block = true; i++;
            } else if (asm && a === ';' || !asm && !c && a === '#' && b !== '@'
                    || c && a === '/' && b === '/' ) break;
            else code += a;
        }
        return { raw, code, startInComment };
    });
}

function definitions(unit: Unit, rows: Line[]): Definition[] {
    const found: Definition[] = [];
    const declared = new Set<string>();
    const c = unit.language === 'mi-c', asm = isAsm(unit);
    rows.forEach(({ code, raw }, line) => {
        const add = (name: string | undefined, kind: S, start = 0) => {
            if (!name || declared.has(name)) return;
            const at = code.indexOf(name, start);
            if (at < 0) return;
            declared.add(name);
            found.push({ name, kind, detail: raw.trim().slice(0, 250), location: loc(unit.uri, line, at, name.length) });
        };
        add(code.match(/^\s*#@(?:bind|param)\s+([\p{L}_][\p{L}\p{N}_]*)/u)?.[1], S.Property);
        if (asm) {
            add(code.match(/^\s*([\p{L}_.$][\p{L}\p{N}_.$]*):/u)?.[1], S.Function);
            add(code.match(/^\s*\.equ\s+(\w+)/i)?.[1], S.Constant);
        } else if (c) {
            add(code.match(/^\s*#\s*define\s+(\w+)/)?.[1], S.Constant);
            add(code.match(/^\s*(?:typedef\s+[^;{]+?\s+|\}\s*)(\w+)\s*;/)?.[1], S.Struct);
            const d = code.match(/^\s*(?:(?:extern|static|inline|const|signed|unsigned|MI_RETAIN)\s+)*(?:(?:struct|enum|union)\s+)?(?!return\b|if\b|else\b|while\b|for\b)([a-zA-Z_]\w*)\s+\**(\w+)\s*([(;=\[,])/);
            if (d) add(d[2], d[3] === '(' ? S.Function : S.Variable, code.indexOf(d[1]) + d[1].length);
        } else {
            add(code.match(/^\s*(?:FUNCTION(?:_BLOCK)?|TASK|STEP)\s+([\p{L}_][\p{L}\p{N}_]*)/iu)?.[1], S.Function);
            for (const group of code.matchAll(/(?:\bVAR(?:_INPUT|_OUTPUT)?\s+|^|;)\s*(?:RETAIN\s+)?([\p{L}\p{N}_, \t]+?)\s*:(?!=)/giu)) {
                for (const item of group[1].split(',')) if (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(item.trim()))
                    add(item.trim(), S.Variable, group.index);
            }
            add(code.match(/^\s*([\p{L}_][\p{L}\p{N}_]*)\s*:=/u)?.[1], S.Variable);
            add(code.match(/->\s*\(\s*([\p{L}_][\p{L}\p{N}_]*)\s*\)/u)?.[1], S.Variable, code.indexOf('->') + 2);
        }
    });
    return found;
}

function word(row: Line, offset: number, asm: boolean) {
    const pattern = asm ? /[\p{L}_.$][\p{L}\p{N}_.$]*/gu : identifier;
    for (const item of row.code.matchAll(pattern)) {
        if (item.index <= offset && offset <= item.index + item[0].length) return item[0];
    }
    return '';
}

function mnemonic(name: string) { return name.replace(/\.(?:[MRAI][8W]|S|L)$/, ''); }

function instructionForm(i: Instruction, zh: boolean) {
    return i.name + ' ' + i.operands + '  ·  0x' + i.opcode + '  ·  ' + i.cycles + (zh ? ' 周期' : ' cycles')
        + (i.flags === '—' ? '' : '  ·  ' + i.flags) + (i.check === '—' ? '' : '  ·  ' + i.check);
}

function include(row: Line) {
    if (!/^\s*#\s*include\b/.test(row.code)) return;
    return row.raw.match(/^\s*#\s*include\s*([<"])([^>"]+)/);
}

// The B chip uses decimal SVC/INT identifiers. Only match a literal operand on the hovered instruction.
const biosServices: Record<number, [string, string]> = {
    16: ['Write one TTY byte', '输出一个终端字节'],
    18: ['Video command, x, y, last x', '显示命令、起始列、行、终止列'],
    19: ['Read a rescue ROM byte by offset', '按偏移读恢复片的一个字节'],
    20: ['POST only · read a main ROM byte by offset', '仅自检 · 按偏移读主片的一个字节'],
    21: ['Hardware selector · 8 installed SRAM, 9 video, 10/11 main capacity/size at POST',
        '硬件选择器 · 8 总 SRAM，9 显存，10/11 自检时主片容量和镜像长度'],
    23: ['POST only · hold reason, 0 to hand off', '仅自检 · 停机原因码，0 表示放行'],
    24: ['POST only · install display entry, 0 for the built-in console', '仅自检 · 设置显示入口，0 使用内置控制台'],
};

function biosHint(row: Line, risc: boolean, zh: boolean) {
    const match = row.code.match(risc ? /^\s*(?:\S+:\s*)?SVC\s+#(0x[\da-f]+|\d+)\s*$/i
        : /^\s*(?:\S+:\s*)?INT\s+(0x[\da-f]+|\d+)\s*$/i);
    if (!match) return;
    const id = Number(match[1]), info = biosServices[id];
    if (!info) return;
    const reg = id === 18 ? (risc ? 'R0–R3' : 'AX/CX/DX/BX · EAX/ECX/EDX/EBX')
        : risc ? 'R0' : [19,20,23].includes(id) ? 'DX:AX / EAX' : 'AX / EAX';
    return 'BIOS ' + id + ' · ' + reg + ' · ' + info[zh ? 1 : 0];
}

export class Navigation {
    private readonly entries = new Map<string, { unit: Unit; rows: Line[]; defs: Definition[] }>();
    constructor(readonly group: Sources, readonly isa: Isa, readonly zh: boolean) {
        for (const [uri, unit] of group.files) {
            const rows = lines(unit);
            this.entries.set(uri, { unit, rows, defs: definitions(unit, rows) });
        }
    }

    symbols(uri: string): DocumentSymbol[] {
        return (this.entries.get(uri)?.defs ?? []).map(d =>
            DocumentSymbol.create(d.name, d.detail, d.kind, d.location.range, d.location.range));
    }

    private lookup(uri: string, pos: Position) {
        const entry = this.entries.get(uri);
        const row = entry?.rows[pos.line];
        if (!entry || !row) return;
        const inc = include(row);
        const header = inc && resolveHeader(this.group.headers, entry.unit.name, inc[2], inc[1] === '"');
        const name = word(row, pos.character, isAsm(entry.unit));
        const def = [entry, ...this.entries.values()].flatMap(e => e.defs).find(d => d.name === name);
        return { header, name, def, entry };
    }

    definition(uri: string, pos: Position): Location | undefined {
        const hit = this.lookup(uri, pos);
        if (hit?.header) return loc(hit.header.uri, 0, 0, 0);
        return hit?.def?.location;
    }

    references(uri: string, pos: Position, declarations: boolean): Location[] {
        const hit = this.lookup(uri, pos);
        if (!hit?.name) return [];
        const result: Location[] = [];
        for (const [file, { unit, rows }] of this.entries) {
            rows.forEach((row, line) => {
                if (hit.header) {
                    const m = include(row);
                    if (m && resolveHeader(this.group.headers, unit.name, m[2], m[1] === '"') === hit.header)
                        result.push(loc(file, line, row.raw.indexOf(m[2]), m[2].length));
                    return;
                }
                for (const t of row.code.matchAll(isAsm(unit) ? /[\p{L}_.$][\p{L}\p{N}_.$]*/gu : identifier)) {
                    if (t[0] !== hit.name) continue;
                    const d = hit.def?.location;
                    if (!declarations && d?.uri === file && d.range.start.line === line && d.range.start.character === t.index) continue;
                    result.push(loc(file, line, t.index, hit.name.length));
                }
            });
        }
        return result;
    }

    private ops(unit: Unit): Instruction[] {
        return isAsm(unit) ? (unit.language === 'mi-cisc-asm' ? this.isa.cisc : this.isa.risc) : [];
    }

    hover(uri: string, pos: Position): Hover | undefined {
        const hit = this.lookup(uri, pos);
        if (!hit) return;
        let value = hit.header ? hit.header.name : hit.def?.detail;
        if (!value && isAsm(hit.entry.unit)) {
            const name = hit.name.toUpperCase(), ops = this.ops(hit.entry.unit);
            const best = ops.filter(o => name === o.name || name.startsWith(o.name + '.'))
                .sort((a,b) => b.name.length - a.name.length)[0];
            const forms = ops.filter(o => best ? o.name === best.name : mnemonic(o.name) === name);
            value = forms.map(o => instructionForm(o, this.zh)).join('\n');
            if (name === 'SVC' || name === 'INT') {
                const hint = biosHint(hit.entry.rows[pos.line], hit.entry.unit.language === 'mi-risc-asm', this.zh);
                if (hint) value += '\n' + hint;
            }
        }
        if (!value) return;
        return { contents: { kind: 'plaintext', value } };
    }

    completions(uri: string, pos: Position): CompletionItem[] {
        const entry = this.entries.get(uri);
        if (!entry) return [];
        const left = entry.rows[pos.line]?.raw.slice(0, pos.character) ?? '';
        if (entry.unit.language !== 'mi-basic' && /^\s*#@target\s+\w*$/i.test(left)) {
            return ['plc','central','bios'].map(label => ({
                label, kind: K.Value, detail: label === 'bios'
                    ? (this.zh ? '工厂中控 B 槽，执行一次自检' : 'Factory controller socket B, one POST') : '#@target ' + label,
            }));
        }
        const open = left.match(/^\s*#\s*include\s*([<"])([^>"]*)$/);
        if (open) {
            const at = pos.character - open[2].length;
            return [...this.group.headers.values()].map(file => ({
                label: file.name!, kind: K.File, detail: file.path || 'MI PLC SDK',
                textEdit: { range: Range.create(pos.line, at, pos.line, pos.character), newText: file.name! },
            }));
        }
        const choices = new Map<string, CompletionItem>();
        const add = (list: string, kind: K, detail?: string) => {
            for (const label of list.split(' ')) if (label && !choices.has(label)) choices.set(label, { label, kind, detail });
        };
        if (isAsm(entry.unit)) {
            const risc = entry.unit.language.includes('risc');
            add(risc ? 'R0 R1 R2 R3 R4 R5 R6 R7 R8 R9 R10 R11 R12 SP LR PC' :
                'AL AH BL BH CL CH DL DH AX BX CX DX EAX EBX ECX EDX SI DI BP SP ESI EDI EBP ESP', K.Variable);
            for (const i of this.ops(entry.unit)) {
                add(i.name, K.Operator, instructionForm(i, this.zh));
                add(mnemonic(i.name), K.Operator, instructionForm(i, this.zh));
            }
        } else if (entry.unit.language === 'mi-c') add(cKeys, K.Keyword);
        else if (entry.unit.language === 'mi-basic') add('如果 则 否则 启动 停止 并且 或者', K.Keyword);
        else { add(keys, K.Keyword); add(types, K.Class); add(blocks, K.Function); }
        for (const { defs } of [entry, ...this.entries.values()]) {
            for (const d of defs) add(d.name, d.kind === S.Function ? K.Function : d.kind === S.Constant ? K.Constant : K.Variable, d.detail);
        }
        return [...choices.values()];
    }
}

/** Only change leading indentation. Never alter quoted I/O keys, preprocessor continuations or comment bodies. */
export function format(unit: Unit, tabSize: number, spaces: boolean): string {
    const indent = spaces ? ' '.repeat(Math.max(1, Math.min(tabSize, 16))) : '\t';
    const newline = unit.text.includes('\r\n') ? '\r\n' : '\n';
    let level = 0;
    let continued = false;
    const c = unit.language === 'mi-c', asm = isAsm(unit);
    return lines(unit).map(({ code, raw, startInComment }) => {
        const previous = continued;
        continued = c && raw.endsWith('\\');
        if (previous || continued || startInComment || !raw.trim()) return raw;
        const content = raw.trimStart();
        if (content.startsWith('#!') || content.startsWith('#@') || (c && content.startsWith('#'))) return content;
        let depth = level;
        if (asm) {
            depth = !code.trim() || /^\s*(?:\.|[\p{L}_.$][\p{L}\p{N}_.$]*:)/u.test(code) ? 0 : 1;
        } else if (c) {
            if (/^\s*\}/.test(code)) depth--;
            level += (code.match(/\{/g)?.length ?? 0) - (code.match(/\}/g)?.length ?? 0);
        } else {
            if (/^\s*(?:END_\w+|ELSE|ELSIF|UNTIL)\b/i.test(code)) depth--;
            const start = code.match(/^\s*(?:IF|FOR|WHILE|CASE|REPEAT|TASK|VAR(?:_INPUT|_OUTPUT)?|FUNCTION(?:_BLOCK)?)\b/i);
            if (start) level++;
            if (/\bEND_(?:IF|FOR|WHILE|CASE|REPEAT|TASK|VAR|FUNCTION(?:_BLOCK)?)\b/i.test(code)) level--;
        }
        level = Math.max(0, Math.min(level, 64));
        return indent.repeat(Math.max(0, depth)) + content;
    }).join(newline);
}
