import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

export const cpus = ['risc_1', 'cisc_2', 'risc_2', 'cisc_3', 'risc_3'] as const;
export type Cpu = typeof cpus[number];
export const languages: Record<string, string> = {
    mrasm: 'mi-risc-asm', mcasm: 'mi-cisc-asm', ld: 'mi-ladder', fbd: 'mi-fbd', sfc: 'mi-sfc',
    st: 'mi-st', c: 'mi-c', h: 'mi-c', mipl: 'mi-mixed', miplc: 'mi-mixed', rules: 'mi-basic',
};
export type Action = 'check' | 'build' | 'simulate' | 'test' | 'asm' | 'disasm' | 'headers';
export type Settings = { java: string; jar: string; target: Cpu; diagnostics: boolean; zh: boolean };
export interface Config {
    source: string;
    targets: Cpu[];
    include?: string[];
    dataPacks?: string[];
    modules?: string[];
    libraries?: Record<string, string>;
    parameters?: Record<string, number>;
    inputs?: Record<string, number>;
    expect?: Record<string, number>;
    central?: boolean;
    scans?: number;
    rom?: number;
    ram?: number;
    nvram?: number;
}
export interface Project {
    folder: string;
    file?: string;
    entry: string;
    output: string;
    config: Config;
}
export interface Invocation { cwd: string; args: string[]; target: Cpu; input: string }

export function ext(path: string): string { return extname(path).substring(1).toLowerCase(); }
export function inside(root: string, path: string): boolean {
    const part = relative(root, path);
    return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

export function locate(file: string, root: string | undefined): string | undefined {
    if (!root || !inside(root, file)) return;
    let folder = dirname(file);
    while (inside(root, folder)) {
        const candidate = join(folder, 'mi-plc.json');
        if (existsSync(candidate)) return candidate;
        if (folder === dirname(folder)) break;
        folder = dirname(folder);
    }
    return;
}

function pathIn(root: string, name: unknown): string {
    if (typeof name !== 'string' || !name.trim() || name.includes('\0') || isAbsolute(name)
        || !inside(root, resolve(root, name))) throw new Error('Use a project-relative path inside mi-plc.json: ' + String(name));
    return resolve(root, name);
}

function bad(key: string): never { throw new Error('mi-plc.json · invalid ' + key); }

export function parseConfig(text: string, root: string): Config {
    const c = JSON.parse(text.replace(/^\uFEFF/, '')) as Config;
    if (!c || typeof c !== 'object' || Array.isArray(c)) bad('project');
    const fields = new Set(['source','targets','include','dataPacks','modules','libraries','parameters','inputs',
        'expect','central','scans','rom','ram','nvram']);
    for (const key of Object.keys(c)) if (!fields.has(key)) bad(key);
    const source = pathIn(root, c.source);
    if (!languages[ext(source)] || ext(source) === 'h') bad('source');
    if (!Array.isArray(c.targets) || c.targets.length < 1 || c.targets.length > 2
        || !c.targets.every(cpu => cpus.includes(cpu))
        || new Set(c.targets.map(cpu => cpu.split('_')[0])).size !== c.targets.length) bad('targets');
    if (ext(source) === 'rules' && (c.targets.length !== 1 || c.targets[0] !== 'risc_1')) bad('targets for BASIC');
    for (const key of ['include','dataPacks','modules'] as const) {
        const items = c[key];
        if (items === undefined) continue;
        if (!Array.isArray(items) || items.length > 32) bad(key);
        for (const item of items) pathIn(root, item);
    }
    for (const key of ['inputs','parameters','expect','libraries'] as const) {
        const map = c[key];
        if (map === undefined) continue;
        if (!map || typeof map !== 'object' || Array.isArray(map) || Object.keys(map).length > 512) bad(key);
        for (const [name, value] of Object.entries(map)) {
            if (!name || /[\s=\0]/.test(name)) bad(key);
            if (key === 'libraries') pathIn(root, value);
            else if (!Number.isFinite(value)) bad(key);
        }
    }
    if (c.central !== undefined && typeof c.central !== 'boolean') bad('central');
    for (const [key, max] of Object.entries({ scans: 16, rom: 262144, ram: 655360, nvram: 8192 })) {
        const n = c[key as 'scans'|'rom'|'ram'|'nvram'];
        if (n !== undefined && (!Number.isInteger(n) || n < (key === 'nvram' ? 0 : 1) || n > max)) bad(key);
    }
    return c;
}

export function project(file: string, workspace: string | undefined, fallback: Cpu, override?: string): Project {
    const configPath = locate(file, workspace);
    const folder = configPath ? dirname(configPath) : dirname(file);
    const language = ext(file);
    if (!configPath && language === 'h') throw new Error('Open a C entry file or create mi-plc.json first.');
    if (configPath && statSync(configPath).size > 65536) bad('size');
    const config: Config = configPath ? parseConfig(override ?? readFileSync(configPath, 'utf8'), folder) : {
        source: basename(file),
        targets: [language === 'rules' ? 'risc_1'
            : language === 'mcasm' && !fallback.startsWith('cisc') ? 'cisc_2'
            : language === 'mrasm' && !fallback.startsWith('risc') ? 'risc_2' : fallback],
        include: language === 'c' && existsSync(join(folder, 'include')) ? ['include'] : [],
    };
    const entry = pathIn(folder, config.source);
    if (config.targets.some(cpu => ext(entry) === 'mcasm' && !cpu.startsWith('cisc')
            || ext(entry) === 'mrasm' && !cpu.startsWith('risc'))) bad('assembly CPU family');
    const stem = parse(entry).name;
    return { folder, file: configPath, entry, output: join(folder, 'build', stem + '.mirm'), config };
}

export function invocation(p: Project, action: Action, cpu = p.config.targets[0]): Invocation {
    const config = p.config;
    const input = action === 'disasm' ? p.output : p.entry;
    const multi = ['build', 'check', 'test', 'simulate'].includes(action);
    const args = [action, input, '--cpu', multi ? config.targets.join(',') : cpu];
    if (config.central) args.push('--central');
    for (const key of ['ram','rom','nvram'] as const) {
        if (config[key] !== undefined) args.push('--' + key, String(config[key]));
    }
    if (action !== 'disasm') {
        for (const path of config.include ?? []) args.push('-I', pathIn(p.folder, path));
        for (const path of config.dataPacks ?? []) args.push('--pack', pathIn(p.folder, path));
        if (action === 'headers') return { cwd: p.folder, target: cpu, input, args };
        for (const path of config.modules ?? []) {
            const isa = ext(path);
            if (!['mrasm', 'mcasm'].includes(isa)) bad('assembly module');
            if (!multi && (isa === 'mrasm') !== cpu.startsWith('risc')) continue;
            args.push('--module', pathIn(p.folder, path));
        }
        for (const [name, path] of Object.entries(config.libraries ?? {})) args.push('--lib', name + '=' + pathIn(p.folder, path));
        for (const [name, value] of Object.entries(config.parameters ?? {})) args.push('--param', name + '=' + value);
    }
    if (action === 'simulate' || action === 'test') {
        args.push('--scans', String(config.scans ?? 1));
        for (const [k, v] of Object.entries(config.inputs ?? {})) args.push('--input', k + '=' + v);
        if (action === 'test') for (const [k, v] of Object.entries(config.expect ?? {})) args.push('--expect', k + '=' + v);
    }
    if (action === 'build') {
        args.push('-o', p.output);
        if (config.targets.length === 1) args.push('--map', p.output.replace(/\.mirm$/, '.map'));
    }
    return { cwd: p.folder, target: cpu, input, args };
}

export function javaBin(configured: string): string {
    if (configured.trim()) return configured.trim();
    return process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
}

export function isMiC(file: string, root?: string): boolean {
    return /\.mi\.[ch]$/i.test(file) || (/\.[ch]$/i.test(file) && !!locate(file, root));
}
