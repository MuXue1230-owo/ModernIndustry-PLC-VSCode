import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { URI } from 'vscode-uri';
import { ext, languages, Project } from './project';

export interface Unit { uri: string; path: string; text: string; language: string; name?: string }
export interface Sources {
    files: Map<string, Unit>;
    headers: Map<string, Unit>;
}

export function fileUri(file: string) { return URI.file(file).toString(); }
export function key(file: string) { return process.platform === 'win32' ? file.toLowerCase() : file; }
export function content(file: string, open: Map<string, Unit>): Unit {
    const document = open.get(key(file));
    if (document) return document;
    if (statSync(file).size > 1024 * 1024) throw new Error('MI file exceeds 1 MiB: ' + basename(file));
    return { uri: fileUri(file), path: file, language: languages[ext(file)], text: readFileSync(file, 'utf8') };
}

export function sources(p: Project, entry: Unit, open: Map<string, Unit>, headerList: string): Sources {
    const files = new Map<string,Unit>([[entry.uri, entry]]);
    const headers = new Map<string,Unit>();
    for (const item of [...p.config.modules ?? [], ...Object.values(p.config.libraries ?? {})]) {
        try {
            const module = content(resolve(p.folder, item), open);
            files.set(module.uri, module);
        } catch { /* The compiler reports missing modules. */ }
    }
    for (const line of headerList.split(/\r?\n/)) {
        const [name, kind, path64, source64] = line.split('\t');
        if (source64 === undefined || !['sdk', 'file', 'pack'].includes(kind)) continue;
        const path = Buffer.from(path64, 'base64').toString();
        const text = Buffer.from(source64, 'base64').toString();
        const identity = createHash('sha256').update(p.entry).update('\0').update(name).update('\0')
            .update(text).digest('hex').slice(0, 20);
        const uri = kind === 'file' ? open.get(key(path))?.uri ?? fileUri(path)
            : URI.from({ scheme: 'miplc-header', authority: kind, path: '/' + identity + '/' + name.replace(':','/') }).toString();
        const unit = { name, path, uri, text, language: 'mi-c' };
        headers.set(name, unit);
        files.set(uri, unit);
    }
    return { files, headers };
}

export function resolveHeader(headers: Map<string,Unit>, origin: string | undefined, name: string, quoted: boolean) {
    if (name.includes(':') || headers.get(name)?.uri.startsWith('miplc-header://sdk/')) return headers.get(name);
    if (!origin) return headers.get(name);
    const ns = origin.indexOf(':');
    if (quoted) {
        const sibling = origin.slice(0, Math.max(ns, origin.lastIndexOf('/')) + 1) + name;
        if (headers.has(sibling)) return headers.get(sibling);
    }
    return headers.get(origin.slice(0, ns + 1) + name);
}

export function diagnosticFile(p: Project, group: Sources, path: string): Unit | undefined {
    return [...group.files.values()].find(s => s.path && key(s.path) === key(path))
        ?? group.headers.get(path) ?? [...group.files.values()].find(s => key(s.path) === key(join(p.folder, path)));
}
