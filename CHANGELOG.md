# Changelog

## 0.2.0 (2026-12-26)

- Renamed display branding and repository to **Industrial Continuum PLC** (`MuXue1230-owo/IndustrialContinuum-PLC-VSCode`), while keeping Marketplace extension ID `MuXue1230-owo.modernindustry-plc` for seamless in-place updates.
- Updated bundled `mi-plc-cli.jar`, target C headers (`miplcstd.h`), and examples to **Industrial Continuum `v0.8.0`** (`6e75c030`), adding support for 16 MHz dynamic clocks, `MI_CPU_RATED`, 256 MiB paged SRAM / MMU / IOMMU / DMA registers, and 640 × 360 GBR888 displays.
- Added automated `release.yml` (attested GitHub Release + VS Code Marketplace / optional Open VSX publishing) and `sync-sdk.yml` (cross-repo SDK sync PR workflow triggered by Industrial Continuum releases).

## 0.1.3 (2026-12-19)

- Initial release as ModernIndustry PLC (`0.1.3`).
