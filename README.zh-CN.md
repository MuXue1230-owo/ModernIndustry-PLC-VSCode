# Industrial Continuum PLC

[English](README.md)

在 VS Code 里编写控制程序，先在本地模拟信号，再生成 [Industrial Continuum（InCon）](https://github.com/MuXue1230-owo/IndustrialContinuum)（原名 ModernIndustry）控制器的 MIRM 二进制镜像。扩展自带 MI PLC 编译器和 `miplcstd.h`。编译、模拟和代码检查都在本机完成。

## 试跑一台泵

1. 安装 Java 21 或更高版本。在 [VS Code 扩展市场](https://marketplace.visualstudio.com/items?itemName=MuXue1230-owo.modernindustry-plc) 点 **Install**，或运行 `code --install-extension MuXue1230-owo.modernindustry-plc`（保留原扩展 ID 以便老用户平滑更新）。离线安装可从 [GitHub Releases](https://github.com/MuXue1230-owo/IndustrialContinuum-PLC-VSCode/releases) 或 [Actions](https://github.com/MuXue1230-owo/IndustrialContinuum-PLC-VSCode/actions/workflows/ci.yml) 下载 VSIX，用 VS Code 的 **从 VSIX 安装**。
2. 打开一个你信任的目录，执行 **Industrial Continuum · 新建 PLC 项目**，选 C，选择项目目录。打开 `main.c`。
3. 执行 **测试程序**。模板给 `rig.FLOODED` 输入 1，检查 `drain.RUN` 是否为 1。把 `mi-plc.json` 的输入和预期输出都改成 0，保存后重测。状态栏悬停可查看目标、ROM、代码长度、扫描周期、栈峰值和功率。
4. 执行 **编译 ROM**，得到 `build/main.mirm`。**查看目标汇编** 显示源码生成的指令，**反汇编 ROM** 则读取已经编译的镜像。烧录和运行前在游戏里核对绑定与硬件。离线模拟只检查控制逻辑，不会操作世界里的方块。

## 选 CPU

**选择目标 CPU** 支持 `risc_1`、`risc_2`、`risc_3`、`cisc_2`、`cisc_3`。每种架构最多选一款。

| `targets` | 生成的 ROM |
|---|---|
| `["risc_2"]` | RISC 机器码和单目标符号表 `build/main.map` |
| `["cisc_2"]` | CISC 机器码和单目标符号表 |
| `["risc_2","cisc_2"]` | 一个包含两个独立代码段的镜像，模拟和测试分别跑两颗 CPU |

单目标镜像装到另一架构时会触发 `POST_04_ARCH_MISMATCH`。想分开保存时，为每个目标使用独立项目目录，或在 [CLI](https://github.com/MuXue1230-owo/IndustrialContinuum/tree/main/mi-plc) 里指定不同的输出文件名。

## 试启动一片工厂中控 BIOS

1. 在空目录新建项目，选 **BIOS · C · SRAM**。打开 `boot.c`，执行 **测试程序**。两个目标各自启动一次。装有 65,536 字节 SRAM 时，程序打印 `SRAM OK`，返回 `POST=HANDOFF`。
2. 把 `mi-plc.json` 中的 `ram` 改成 `32768`，再跑一次。原来的断言会失败，`@HOLD` 实测为 64。把 `expect` 改为 `{"@HOLD":64,"@VIDEO":0,"@TTY_BYTES":9}` 就能验证这个停机分支。第九个字节是换行符。准备烧录时把参数和断言改回去。
3. 执行 **编译 ROM**。在游戏里停下工厂中控，往 **B 槽** 装一片空白 ROM。打开 **BIOS**，拖入 `build/boot.mirm` 并核对目标。保留项目目录供以后编辑。停机拔下 B 片即可恢复内置控制台。

要看寄存器，选 **BIOS · RISC ASM** 或 **BIOS · CISC ASM**，再选实际安装的 CPU。模板包含滚屏例程和字库。悬停在 `SVC #24` 或 `INT 24` 上可以查看如何设置显示入口。测试应通过 `@VIDEO=1`，生成的 `build/diagnostic.mirm` 也装在 B 槽。编辑器模拟主片为空的冷启动。需要带着主片或恢复片试启动时，使用 [CLI](https://github.com/MuXue1230-owo/IndustrialContinuum/tree/main/mi-plc)。

## C 项目和头文件

```json
{
  "source": "main.c",
  "targets": ["risc_2", "cisc_2"],
  "include": ["include"],
  "dataPacks": ["packs/factory.zip"],
  "scans": 2,
  "inputs": { "rig.FLOODED": 1 },
  "expect": { "drain.RUN": 1 }
}
```

- `#include <miplcstd.h>` 使用内置控制库。按 F12 跳转到函数或头文件。
- `#include "plant.h"` 使用项目的 `include/plant.h`。修改尚未保存的头文件也会触发诊断。编译前请保存相关文件。
- `#include <factory:pumps.h>` 读取数据包里的 `data/factory/mi/plc_include/pumps.h`。把服务器采用的同一份数据包放到项目内，`dataPacks` 可指向文件夹或 ZIP。ZIP 内的头文件只读。没有数据包时删去 `dataPacks` 这一行。
- `modules` 可以列出外部汇编文件。双目标项目同时列出 `.mrasm` 与 `.mcasm`，每个 CPU 只链接自己能执行的模块。`libraries` 指定程序库文件，`parameters` 设置参数。

[控制库用法、设备示例与 CPU 选型](https://github.com/MuXue1230-owo/IndustrialContinuum/blob/main/docs/plc.md)

## 文件与命令

| 程序 | 文件 |
|---|---|
| 结构化文本、梯形图、功能块图、顺序功能图 | `.st`、`.ld`、`.fbd`、`.sfc` |
| RISC、CISC 汇编 | `.mrasm`、`.mcasm` |
| 混合语言、基础控制器 | `.mipl`、`.miplc`、`.rules` |
| MI C | `.mi.c`、`.mi.h`，以及 `mi-plc.json` 所在目录内的 `.c`、`.h` |

单个普通 C 文件可通过 **此文件使用 MI C** 切换。按 Shift+F12 查找引用，按 Shift+Alt+F 格式化。**终端 → 运行任务** 中可以直接执行项目的构建、检查、模拟和测试。未信任的工作区只提供静态语言功能。

找不到 Java 时，把 `miPlc.java` 设为可执行文件绝对路径。用 `miPlc.cliJar` 可选择协议兼容的本地编译器。`miPlc.locale` 控制提示语言。

## Build from source

Use Node.js 24, Java 21 and the [Industrial Continuum](https://github.com/MuXue1230-owo/IndustrialContinuum) revision in [sdk.lock.json](sdk.lock.json). Build `:mi-plc:cliJar` in that checkout and point `MI_SOURCE_DIR` at its root. Then run `npm ci`, `npm run check`, `npm test`, `npm run test:editor` and `npm run package`. Set `MI_VSCODE` to an existing VS Code executable to use it for the isolated extension tests. The VSIX is written to `build/industrial-continuum-plc.vsix`.

The extension and bundled MI PLC compiler are distributed under [LGPL-3.0-only](LICENSE). See [COPYING](COPYING) and the third-party notices inside the VSIX.
