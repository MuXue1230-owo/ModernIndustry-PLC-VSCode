import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Config, Cpu } from './project';

export const templates = {
    c: 'C · miplcstd.h', st: 'ST', mrasm: 'RISC ASM', mcasm: 'CISC ASM',
    ld: 'LD', fbd: 'FBD', sfc: 'SFC', mipl: 'LD + ST', rules: 'BASIC',
    bios_c: 'BIOS · C · SRAM', bios_risc: 'BIOS · RISC ASM', bios_cisc: 'BIOS · CISC ASM',
};

type Template = keyof typeof templates;
export function templateEntry(id: Template) {
    if (id === 'bios_c') return 'boot.c';
    if (id === 'bios_cisc') return 'diagnostic.mcasm';
    if (id === 'bios_risc') return 'diagnostic.mrasm';
    return 'main.' + id;
}

export function template(id: Template, sdk: string, targets?: Cpu[]) {
    const entry = templateEntry(id);
    const files = new Map<string, string>();
    const example = (name: string) => readFileSync(join(sdk, 'examples', name), 'utf8').replaceAll('\r\n', '\n');
    if (id === 'bios_c' || id === 'bios_cisc' || id === 'bios_risc') {
        const config: Config = {
            source: entry, targets: targets ?? (id === 'bios_c' ? ['risc_2','cisc_2'] : id === 'bios_cisc' ? ['cisc_2'] : ['risc_2']),
            central: true, rom: 16384, ram: 65536,
            expect: { '@HOLD': 0, '@VIDEO': id === 'bios_c' ? 0 : 1 },
        };
        const variant = id === 'bios_cisc' && config.targets[0] === 'cisc_3' ? 'diagnostic32.mcasm' : entry;
        files.set(entry, example(variant));
        files.set('mi-plc.json', JSON.stringify(config, null, 2) + '\n');
        return { config, entry, files };
    }
    const config: Config = { source: entry, targets: targets ?? (id === 'rules' ? ['risc_1'] : id === 'mrasm'
        ? ['risc_2'] : id === 'mcasm' ? ['cisc_2'] : ['risc_2','cisc_2']), scans: 2,
        inputs: { 'rig.FLOODED': 1 }, expect: { 'drain.RUN': 1 } };
    const bind = '#!MI-PLC 2\n#@bind rig : mi:mining_rig\n#@bind drain : pump\n\n';
    const examples = {
        ld: '[rig.FLOODED] -> (drain.RUN)',
        mipl: '[rig.FLOODED] -> (wet)\ndrain.RUN := wet;',
        fbd: 'wet := TON(IN := rig.FLOODED <> 0, PT := 1)\ndrain.RUN := wet.Q;',
        sfc: 'STEP Idle INITIAL : drain.RUN := 0\nSTEP Pump : drain.RUN := 1\n'
            + 'TRANS Idle -> Pump : rig.FLOODED <> 0\nTRANS Pump -> Idle : rig.FLOODED = 0',
    };
    let source: string;
    if (id === 'rules') {
        source = '如果 液位 > 3 则 启动 泵 否则 停止 泵\n';
        config.inputs = { '液位': 4 };
        config.expect = { '泵.RUN': 1 };
    } else if (id in examples) {
        source = bind + examples[id as keyof typeof examples] + '\n';
        if (id === 'fbd') config.scans = 5; // TON preset 1 s with the default four-tick scan.
    } else {
        source = example('drain.' + id);
        if (id === 'c') {
            config.include = ['include'];
            config.dataPacks = [];
            files.set('include/plant.h', '#pragma once\n#define FLOOD_SENSOR "rig.FLOODED"\n');
            source = source.replace('#include <miplcstd.h>', '#include <miplcstd.h>\n#include "plant.h"')
                .replaceAll('"rig.FLOODED"', 'FLOOD_SENSOR');
        }
    }
    files.set(entry, source);
    files.set('mi-plc.json', JSON.stringify(config, null, 2) + '\n');
    return { config, entry, files };
}
