import { ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { basename, dirname } from 'node:path';
import { Invocation, Settings } from './project';

const VERSION = 'mi-editor-1';
const LIMIT = 1024 * 1024;
export interface Issue {
    severity: string; file: string; line: number; column: number; end: number; code: string; detail: string;
}
export interface Result { code: number; stdout: string; stderr: string; issues: Issue[] }
export type Overlay = [string, string];

function encode(input: string, files: Overlay[], flags: string[]): Buffer {
    const fields = [VERSION, input, String(files.length), ...files.flat(), ...flags];
    if (files.length > 128 || fields.some(s => s.includes('\0'))) throw new Error('Invalid MI editor input');
    const data = Buffer.from(fields.join('\0'));
    if (data.length > LIMIT) throw new Error('Editor request exceeds 1 MiB');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, data]);
}

function decode(packet: Buffer): Result {
    const [version, code, stdout, stderr, ...items] = packet.toString().split('\0');
    if (version !== VERSION || items.length % 7 || !['0','1','2'].includes(code)) {
        throw new Error('MI editor protocol mismatch. Check miPlc.cliJar.');
    }
    const issues: Issue[] = [];
    for (let i = 0; i < items.length; i += 7) {
        const [severity, file, line, col, end, name, detail] = items.slice(i, i + 7);
        issues.push({ severity, file, line: +line, column: +col, end: +end, code: name, detail });
    }
    return { code: Number(code), stdout, stderr, issues };
}

/** One local JVM, one request at a time. Superseded requests are dropped before entering the pipe. */
export class Compiler {
    private child?: ChildProcessWithoutNullStreams;
    private tail: Promise<unknown> = Promise.resolve();
    private disposed = false;
    constructor(private readonly settings: Pick<Settings, 'java' | 'jar'>) {}

    request(source: string, overlays: Overlay[], invocation: Invocation, obsolete = () => false): Promise<Result | undefined> {
        const queued = this.tail.then(() => {
            if (this.disposed || obsolete()) return;
            return this.send(encode(source, overlays, invocation.args));
        });
        this.tail = queued.catch(() => {});
        return queued;
    }

    private send(payload: Buffer): Promise<Result> {
        const { java, jar } = this.settings;
        let child = this.child;
        if (!child || child.killed || child.exitCode !== null) {
            child = spawn(java, ['-Xmx256m', '-Dfile.encoding=UTF-8', '-jar', basename(jar), 'editor'], {
                cwd: dirname(jar), windowsHide: true, stdio: 'pipe', shell: false,
            });
            this.child = child;
            child.once('close', () => { if (this.child === child) this.child = undefined; });
        }
        const process = child;
        return new Promise((resolve, reject) => {
            let bytes = Buffer.alloc(0);
            let errors = '';
            const timeout = setTimeout(() => fail(new Error('MI compiler check timed out')), 30000);
            const cleanup = () => {
                clearTimeout(timeout);
                process.off('error', fail);
                process.off('close', closed);
                process.stdin.off('error', fail);
                process.stdout.off('data', receive);
                process.stderr.off('data', stderr);
            };
            const fail = (error: Error) => {
                cleanup();
                process.kill();
                reject(error);
            };
            const closed = () => fail(new Error(errors.trim() || 'MI compiler closed. Use Java 21 or later.'));
            const stderr = (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-1024); };
            const receive = (chunk: Buffer) => {
                bytes = Buffer.concat([bytes, chunk]);
                if (bytes.length < 4) return;
                const n = bytes.readUInt32BE();
                if (!n || n > LIMIT || bytes.length > n + 4) return fail(new Error('Invalid MI compiler reply'));
                if (bytes.length !== n + 4) return;
                cleanup();
                try { resolve(decode(bytes.subarray(4))); }
                catch (error) { fail(error as Error); }
            };
            process.once('error', fail);
            process.once('close', closed);
            process.stdin.once('error', fail);
            process.stdout.on('data', receive);
            process.stderr.on('data', stderr);
            process.stdin.write(payload);
        });
    }

    dispose(): void {
        this.disposed = true;
        this.child?.kill();
        this.child = undefined;
    }
}

export function execute(settings: Pick<Settings,'java'|'jar'>, job: Invocation, signal?: AbortSignal): Promise<Result> {
    return new Promise((resolve, reject) => {
        if (job.args.some(value => value.includes('\0'))) throw new Error('Invalid MI argument');
        const request = Buffer.from(job.args.join('\0'), 'utf8');
        if (request.length > LIMIT) throw new Error('Editor command exceeds 1 MiB');
        const process = execFile(settings.java, ['-Dfile.encoding=UTF-8', '-jar', basename(settings.jar), 'editor-run'],
            { cwd: dirname(settings.jar), windowsHide: true, timeout: 60000, maxBuffer: 8388608, encoding: 'utf8', signal },
            (error, stdout, stderr) => {
                if (error && (typeof error.code !== 'number' || error.killed)) return reject(error);
                resolve({ code: Number(error?.code || 0), stdout, stderr, issues: [] });
            });
        process.stdin?.on('error', reject);
        process.stdin?.end(request);
    });
}

export function metrics(output: string): string {
    const sections = output.split(/(?=^\w+ MIRM=)/m);
    return sections.flatMap(section => {
        const bios = section.match(/^(\w+) MIRM=(\d+) B TEXT=(\d+) B user=\d+ B BIOS cycles=(\d+)(?:\/(\d+))? hold=(-?\d+) video=(\w+)/m);
        if (bios) {
            const [, sku, bytes, text, cycles, limit, hold, video] = bios;
            return [sku.toUpperCase(), 'BIOS', bytes + ' B ROM', text + ' B TEXT',
                (limit ? cycles + '/' + limit : cycles) + ' cyc',
                hold === '0' ? 'HANDOFF' : 'HOLD ' + hold, 'video ' + video].join(' · ');
        }
        const summary = section.match(/^(\w+) MIRM=(\d+) B TEXT=(\d+) B user=(\d+) B .*scan=(\d+) tick budget=(\d+)/m);
        if (!summary) return [];
        const [, sku, bytes, text, , period, budget] = summary;
        const scans = [...section.matchAll(/scan=\d+ cycles=(\d+)\/(\d+) stack=(\d+) B power=([\d.]+) W/g)];
        const peak = section.match(/peakStack=(\d+)/)?.[1];
        const line = [sku.toUpperCase(), bytes + ' B ROM', text + ' B TEXT', period + ' t'];
        if (scans.length) {
            const last = scans[scans.length - 1];
            line.push(last[1] + '/' + last[2] + ' cyc', (peak ?? last[3]) + ' B stack', last[4] + ' W');
        } else line.push(budget + ' cyc');
        return line.join(' · ');
    }).join('   ');
}
