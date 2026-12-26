# Industrial Continuum PLC

Write and test controller programs for the [Industrial Continuum (InCon) Minecraft mod](https://github.com/MuXue1230-owo/IndustrialContinuum) (formerly ModernIndustry) in VS Code. Simulate a flooded mine, check that the pump starts, and build a binary ROM image for the controller in your world.

The extension includes the MI PLC compiler and `miplcstd.h`. Compilation, diagnostics and simulation run locally. You need **Java 21 or later**. You can test a program without launching Minecraft.

[Chinese guide](https://github.com/MuXue1230-owo/IndustrialContinuum-PLC-VSCode/blob/main/README.zh-CN.md) · [Example programs](https://github.com/MuXue1230-owo/IndustrialContinuum/tree/main/mi-plc/examples) · [Report an issue](https://github.com/MuXue1230-owo/IndustrialContinuum-PLC-VSCode/issues)

## Run your first pump test

1. [Install Industrial Continuum PLC](https://marketplace.visualstudio.com/items?itemName=MuXue1230-owo.modernindustry-plc) and open a trusted project folder in VS Code.
2. Open the Command Palette and run **Industrial Continuum: Create PLC Project**. Choose **C · miplcstd.h**, pick a project folder and open `main.c`.
3. Run **Test Program**. The example sets `rig.FLOODED` to `1` and expects `drain.RUN` to be `1`. Change both values to `0` in `mi-plc.json`, save and run the test again to check that the pump stops.
4. Run **Build ROM** to write `build/main.mirm`. Check the controller hardware and device bindings in Minecraft before you flash the ROM. Offline tests use simulated signals and leave your world untouched.

The C template reads the sensor name from `include/plant.h`. The pump runs only while that input is valid and the pit is flooded.

```c
#!MI-PLC 2
#@language c
#@target plc
#@bind rig : mi:mining_rig
#@bind drain : pump
#include <miplcstd.h>
#include "plant.h"

void scan(void) {
    bool flooded = mi_valid(FLOOD_SENSOR) && mi_read_bool(FLOOD_SENSOR);
    mi_write_bool("drain.RUN", flooded);
}
```

## Choose a CPU

Use **Select CPU Targets** to pick up to one model per architecture. RISC supports `risc_1`, `risc_2` and `risc_3`. CISC supports `cisc_2` and `cisc_3`.

| `targets` in `mi-plc.json` | Contents of `build/main.mirm` |
| --- | --- |
| `["risc_2"]` | RISC machine code |
| `["cisc_2"]` | CISC machine code |
| `["risc_2", "cisc_2"]` | Separate RISC and CISC code sections in one image |

With two targets, **Simulate Scan** and **Test Program** run on both CPUs. A single-target build also writes a symbol map to `build/main.map`. Loading a single-target ROM on the other architecture triggers `POST_04_ARCH_MISMATCH`.

Use **Show Generated Assembly** to inspect the compiler output and **Disassemble ROM** to inspect an existing image. Hover over the status bar item for ROM usage, code size, scan timing, peak stack use and power.

## Test a factory controller BIOS

1. In **Create PLC Project**, choose **BIOS · C · SRAM** in a new folder. Open `boot.c` and run **Test Program**. Each target starts once. With 65,536 bytes of SRAM, the firmware prints `SRAM OK` and returns `POST=HANDOFF`.
2. Change `ram` to `32768` in `mi-plc.json`. The original test should fail with `@HOLD` equal to 64. Set `expect` to `{"@HOLD":64,"@VIDEO":0,"@TTY_BYTES":9}` to check this path. The ninth byte is the newline. Restore the original settings before building a bootable ROM.
3. Run **Build ROM**. In Minecraft, fit a blank chip in **B** on a stopped factory controller. Open **BIOS**, drag in `build/boot.mirm` and confirm the target. Keep the source folder for future edits. Removing the B chip while stopped restores the built-in console.

For the register display, choose **BIOS · RISC ASM** or **BIOS · CISC ASM** and select the installed CPU. The template includes the scrolling routine and font. Hover over `SVC #24` or `INT 24` to see how the firmware installs the display entry. The test checks `@VIDEO=1`. Build and import `build/diagnostic.mirm` into B. The editor tests a cold start with an empty main socket. Use the [CLI](https://github.com/MuXue1230-owo/IndustrialContinuum/tree/main/mi-plc) for tests with a main or rescue image.

## Use local and shared C headers

A C project starts with a `mi-plc.json` file like this one.

```json
{
  "source": "main.c",
  "targets": ["risc_2", "cisc_2"],
  "include": ["include"],
  "dataPacks": [],
  "scans": 2,
  "inputs": { "rig.FLOODED": 1 },
  "expect": { "drain.RUN": 1 }
}
```

| Include directive | Where the header comes from |
| --- | --- |
| `#include <miplcstd.h>` | The bundled controller library |
| `#include "plant.h"` | The project's `include/plant.h` |
| `#include <factory:pumps.h>` | `data/factory/mi/plc_include/pumps.h` in a configured data pack |

To use the same headers as your server, copy its data pack into your project and set `"dataPacks": ["packs/factory.zip"]`. A pack directory works too. Headers inside ZIP files open read-only. Diagnostics follow unsaved header edits. Save your files before building.

Use `modules` for external assembly files, `libraries` for program libraries and `parameters` for overrides. Dual-target projects can list both `.mrasm` and `.mcasm` files. Each target links only the modules for its architecture.

## Languages and editor commands

| Language | Files |
| --- | --- |
| Structured Text, Ladder Diagram, Function Block Diagram, Sequential Function Chart | `.st`, `.ld`, `.fbd`, `.sfc` |
| RISC and CISC assembly | `.mrasm`, `.mcasm` |
| Mixed PLC programs | `.mipl`, `.miplc` |
| BASIC controller rules | `.rules` |
| MI C | `.mi.c`, `.mi.h`, or `.c` and `.h` inside an MI PLC project |

- Choose **Use MI C for This File** to switch a standalone C file to MI C.
- Press **F12** to go to a definition or open a header. **Shift+F12** finds references. **Format Document** formats the active file.
- Choose **Terminal → Run Task** to build, check, simulate or test a project. An untrusted workspace offers only static language features.
- Set `miPlc.java` to the Java executable if VS Code cannot find it. Use `miPlc.cliJar` for a compatible local compiler and `miPlc.locale` for the language of hints and diagnostic explanations.

## Install offline or build from source

Download the VSIX from [GitHub Releases](https://github.com/MuXue1230-owo/IndustrialContinuum-PLC-VSCode/releases) or a successful [CI build](https://github.com/MuXue1230-owo/IndustrialContinuum-PLC-VSCode/actions/workflows/ci.yml), then run **Extensions: Install from VSIX**.

Use Node.js 24, Java 21 and the [Industrial Continuum](https://github.com/MuXue1230-owo/IndustrialContinuum) revision in [sdk.lock.json](sdk.lock.json). Build `:mi-plc:cliJar` in that checkout and point `MI_SOURCE_DIR` at its root. Then run `npm ci`, `npm run check`, `npm test`, `npm run test:editor` and `npm run package`. Set `MI_VSCODE` to an existing VS Code executable to use it for the isolated extension tests. The VSIX is written to `build/industrial-continuum-plc.vsix`.

The extension and bundled MI PLC compiler are distributed under [LGPL-3.0-only](LICENSE). See [COPYING](COPYING) and the third-party notices inside the VSIX.
