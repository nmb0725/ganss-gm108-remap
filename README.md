# GANSS GM108 改键工具 / GM108 Remap Tool

[![Author](https://img.shields.io/badge/author-NMB-7c3aed)](https://github.com/nmb0725)
[![Release](https://img.shields.io/github/v/release/nmb0725/ganss-gm108-remap?color=2f6fed)](https://github.com/nmb0725/ganss-gm108-remap/releases)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-0891b2)
![Keyboard](https://img.shields.io/badge/keyboard-GANSS%20GM108-059669)
[![License](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

**中文** | [English](#english)

---

## 中文

**GANSS GM108** 机械键盘的开源跨平台改键与宏配置工具，基于 Electron + `node-hid` 构建，免安装、不常驻后台。所有键位与宏配置直接写入键盘固件（SONiX SN32F240B），断电或更换电脑后依然生效。

**为什么做这个工具**：官方原厂配置软件仅提供 Windows 版本，无法在 macOS 上安装或运行；Mac 用户拿到这把键盘后只能依赖有限的 Fn 盲操，无法自定义改键、录宏或禁用按键。本工具补齐了这一缺口——**Windows 与 macOS 拥有完全一致的界面与功能**，配置保存在键盘内部，跨平台插上即用。

> ⚠️ 本工具通过 USB HID 向键盘固件写入配置。虽然内置多重安全熔断，但修改固件配置始终存在风险，首次使用前请先阅读[故障与救援](#故障与救援)。本项目与 GANSS 官方无关。

<p align="center">
  <img src="docs/screenshots/keymap-dark.png" alt="GANSS GM108 Remap 按键映射主界面（深色主题）" width="900" />
</p>

### 界面预览

| 浅色主题 & macOS 键帽标识 (`⌘/⌥`) | 宏库编辑器 | 实时按键测试器 |
| :---: | :---: | :---: |
| <img src="docs/screenshots/keymap-light-mac.png" alt="浅色主题与 macOS 键帽标识" width="300" /> | <img src="docs/screenshots/macro-editor.png" alt="宏库编辑器界面" width="300" /> | <img src="docs/screenshots/key-tester.png" alt="按键测试器界面" width="300" /> |

### 核心功能

#### 按键映射与跨平台体验
- **全功能键位映射**：按 GM108 真实 108 键布局点选，支持设为默认 / 键盘功能 / 鼠标 / 宏 / 连击（1~3 键序列）/ 多媒体 / 系统快捷键与硬件电源键（Windows、macOS 快捷键及休眠、关机、唤醒）/ 禁用；改过的键按功能自动着色。
- **单键直绑组合键**：可将一个键直接映射为 `Ctrl+A`、`Win+Shift+S`、`Cmd+Shift+4` 等组合键（原厂老软件在单键映射中不支持组合键，只能用宏变通；已实机验证可用）。
- **macOS 专属适配**：内置屏幕亮度、推出、调度中心（Mission Control）、启动台（Launchpad）、地球键 🌐（切换输入法）以及 Spotlight、截图、锁屏等常用 Mac 快捷键，并支持顶栏一键切换 `Win/Alt` 与 `⌘/⌥` 键帽标识。
- **场景模板、互换与清单**：内置 macOS 适配、开发者（`Caps → Esc` / HHKB）、游戏防误触模板；支持任意两键一键互换、已改键清单跳转定位以及配置档差异对比。

#### 宏库与配置管理
- **全功能宏库**：支持录制按键与可选鼠标点击/滚轮，支持选中行后插入、拖拽排序、`+ 组合键` 自动展开、克隆宏，以及批量延时调整（统一 / `0.5×` / `2×` / 清尾延时）与独立导入导出（自动重映射冲突槽位或替换）。宏存放在键盘内部供所有配置档共用，容量上限 47 块（约 2544 B 数据池，实测可读可写）。
- **配置档、配置包与 `.gkdb` 导入**：支持配置档的新建、复制、保存、另存为、删除与 JSON 导入导出；支持打包导出/导入包含关联宏的**配置包**，并支持直接从官方老软件 `GamingKeyboard.gkdb` 数据库导入配置档（含批量另存）与宏库。

#### 安全机制与辅助工具
- **从键盘读取**：一键回读键盘当前实际生效的键位与宏库（`04 10` / `04 14`），在换电脑或用别的软件改过键盘后快速同步本地视图与基准，读取过程带 32-bit 校验和验证。
- **草稿先行与熔断保护**：界面修改均先进入草稿，点「写入到键盘」前先预览完整变更清单，支持写入后只读回读校验，并在写入期间拦截关闭窗口。写入前探测心跳，会话中任意一步应答异常立即熔断中止；中断后自动标记键盘状态为未知，下次写入自动执行全量下发。
- **一键还原与只读体检**：顶栏支持强制恢复出厂默认（可选是否清空宏库）；帮助页内置**只读设备体检**与 GM108 V1.16 出厂 Fn 快捷键速查表。
- **内置按键测试器 & 双语主题**：切页即可实时检测改键、组合键与 `F13–F19` 触发键码与时间间隔；支持中/英文切换与浅色/深色主题。

### 下载与首次配置

从仓库的 [Releases](https://github.com/nmb0725/ganss-gm108-remap/releases) 页面下载对应系统版本（当前最新：`v0.3.1`）：
- **Windows**：`*-portable.exe`（绿色单文件免安装）
- **macOS**：`*-mac-arm64.zip`（Apple Silicon）或 `*-mac-x64.zip`（Intel）

#### macOS 首次运行设置（避免报错 `0xE00002C1`）

1. **移除下载隔离属性**（从 GitHub 下载的 zip 解压后需执行）：
   ```bash
   xattr -dr com.apple.quarantine "/Applications/GANSS GM108 Remap.app"
   ```
2. **授权「输入监控」（Input Monitoring）**：
   - macOS 13 及以后：**系统设置 → 隐私与安全性 → 输入监控**
   - macOS 12 及更早：**系统偏好设置 → 安全性与隐私 → 隐私 → 输入监控**
   - 点击 `+` 添加并勾选 `GANSS GM108 Remap`，然后**完全退出本工具再重新打开**（权限变更需重启进程才生效）。
   > 原因：写入键位段使用的 `usagePage 1 / usage 6` 键盘接口正由系统键盘驱动占用，打开该接口属于特权操作。CI 产物为 ad-hoc 签名，重新打包或覆盖安装后需重新勾选一次。

### 使用流程

1. 关闭 GANSS 官方老配置软件（它会独占键盘设备），插好键盘并打开本工具，确认顶栏显示绿色的「GANSS GM108 已连接」。
2. 若键盘此前用别的软件或另一台电脑改过键，建议先点顶栏**「从键盘读取」**拉回当前实机键位与宏库。
3. 在「按键映射」页点击键盘上的键，在右侧面板选择目标功能后点「应用到草稿」；需要宏时可先切到「宏库」页录制或编辑并保存。
4. 确认底部「待下发变更 N 处」无误后，点击右下角**「写入到键盘」**并确认。**写入期间请勿拔线或按键**，状态栏会显示耗时秒数。
5. 写入完成后可切到「按键测试」页验证新键位；如需恢复出厂键位，点顶栏**「一键还原」**。

### 故障与救援

- **检测不到设备**：关闭官方老配置软件后重新插拔 USB。
- **写入中止（红字熔断提示）**：拔插 USB，确认键盘能正常打字后再重试；若反复失败请勿强行反复写入。熔断机制会大幅降低写坏风险，但不能保证百分之百零风险。
- **键盘完全无反应（所有按键与指示灯全灭）**：需开壳通过主板 **K3-BOOT** 触点进入刷固件模式，再用**官方**刷写工具重刷固件（完整图文步骤见应用内「帮助 / 救援」页）：
  - 官方刷写工具已随仓库提供：[`firmware/GM108_Keyboard_V1.16_0304_firmware.exe`](firmware/GM108_Keyboard_V1.16_0304_firmware.exe)（原版 OEM 工具，版权归 GANSS / SONiX 所有；`firmware/extracted/` 内保留提取的固件镜像供救援与研究），**建议另行备份**。
  - 原厂老配置软件安装包（`GM108.Keyboard.V1.01.000n.exe`，约 22 MB）不随源码库分发，可在 [Releases](https://github.com/nmb0725/ganss-gm108-remap/releases) 附件下载。
  - ⚠️ **严禁用第三方烧录器直接刷入 `.bin` 文件**：官方刷写流程包含传输加密，第三方直刷会导致变砖。

### 开发、构建与发布

本地开发与打包需要 Node.js（含 npm）：

```bash
cd app
npm install
npm test                         # 离线单元测试，不连接真实键盘
npm start                        # 本地启动 Electron 开发界面
npm run dist                     # 打包 Windows 便携版 (app/dist/*-portable.exe)
npm run dist:local               # 本机调试打包（跳过签名与资源写入，免下 winCodeSign）
npm run dist:mac                 # 打包 macOS arm64 + x64 目录产物
```

> - **Windows 沙箱说明**：部分 Windows 环境下 Chromium 沙箱无法启动会导致闪退，因此本工具仅在 Windows 端启用 `--no-sandbox`（界面仅加载本地文件且开启了上下文隔离，风险极低）；macOS / Linux 保持沙箱开启。
> - **国内网络镜像**：若下载 Electron 二进制受阻，可设置环境变量 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。
> - **云端发布（无需本地编译跨平台包）**：推送与 `app/package.json` 版本一致的 tag 即可触发 `.github/workflows/release.yml` 自动构建并发布 Windows / macOS 产物（发版前也可手动触发 `Build macOS app` workflow 预览产物）：
>   ```bash
>   cd app && npm version 0.3.2 --no-git-tag-version && cd ..
>   git commit -am "release: 0.3.2" && git push
>   git tag v0.3.2 && git push --tags
>   ```

### 工作原理

键盘主控为 **SONiX SN32F240B**（ARM Cortex-M0），所有配置均通过 USB HID Feature Report 写入：

- **命令通道**：`VID_0C45&PID_8006` 的 `mi_00` 键盘接口（macOS 下为 `IOUSBHostInterface@0`，`usagePage 1 / usage 6`，64 字节 Feature Report `0x00`）。
- **安全写会话**：`04 ab` 握手 → 随机挑战块 → `04 02` 状态 → 段头 `04 <段号>`（含块数）→ `N×64 B` 数据块 → `04 02` 收尾，会话前后均执行 `04 18` 心跳探测，每一步均校验应答。
- **键位段（写 `04 11` / 读 `04 10`）**：共 640 字节，每格 4 字节位于 `格号 × 4`；改键为 `02 <修饰位> <HID usage> 00`，禁用为 `05 03 00 00`，宏绑定为 `06 <槽> <模式> <次数>`，系统电源为 `04 <01关机/02休眠/04唤醒> 00 00`。
- **宏库段（写 `04 15` / 读 `04 14`）**：100 槽指针表与宏数据区，每步 4 字节（按键 / 鼠标 / 延时），段长随宏内容动态变化。
- **逆向与验证**：协议通过对官方老软件抓包逆向得出，各类编码均逐字节比对实测；[`probe/`](probe/) 目录保留了逆向与抓包脚本（如基于 Frida 的 `cap.js`）供学习参考。

### 作者与许可

- **作者**：NMB ([@nmb0725](https://github.com/nmb0725))
- **许可**：[MIT](LICENSE)

---

## English

An open-source, cross-platform key remapping and macro configuration tool for the **GANSS GM108** mechanical keyboard, built on Electron + `node-hid`. No installation and no background daemon. Changes are written directly to the keyboard firmware (SONiX SN32F240B) and persist across reboots and computers.

**Why this exists**: the official configuration software is Windows-only and cannot run on macOS at all, leaving Mac users stuck with built-in Fn shortcuts without key remapping, macro recording, or key disabling. This tool closes that gap with **identical UI and features on Windows and macOS**—everything lives inside the keyboard so configurations behave identically across machines.

> ⚠️ This tool writes configuration directly to the keyboard firmware over USB HID. Despite built-in safety circuit-breakers, firmware writes always carry risk. Read [Troubleshooting & Recovery](#troubleshooting--recovery) first. Not affiliated with GANSS.

<p align="center">
  <img src="docs/screenshots/keymap-dark.png" alt="GANSS GM108 Remap Keymap Dark Theme" width="900" />
</p>

### Screenshots

| Light Theme & macOS Labels (`⌘/⌥`) | Macro Library Editor | Live Key Tester |
| :---: | :---: | :---: |
| <img src="docs/screenshots/keymap-light-mac.png" alt="Light Theme with macOS Keycap Labels" width="300" /> | <img src="docs/screenshots/macro-editor.png" alt="Macro Library Editor" width="300" /> | <img src="docs/screenshots/key-tester.png" alt="Live Key Tester" width="300" /> |

### Features

#### Key Mapping & Cross-Platform Support
- **Complete 108-key remapping**: click keys on a true-to-life GM108 layout to assign Default, Key/Combo (with Ctrl/Alt/Shift/Win), Mouse, Macro, Sequence (1–3 keys), Media, Windows/macOS Shortcuts & Hardware Power keys (Sleep/Power/Wake), or Disable. Modified keys are color-coded by action.
- **Direct combo mapping**: bind a single key directly to combos like `Ctrl+A`, `Win+Shift+S`, or `Cmd+Shift+4` (not supported in the legacy software's single-key remap; hardware-verified).
- **macOS keys & keycap labels**: built-in support for display brightness, Eject, Mission Control, Launchpad, Globe 🌐, Spotlight, screenshots, and lock screen, plus a top-bar toggle between `Win/Alt` and `⌘/⌥` keycap labels.
- **Presets, Key Swap & Diff**: one-click templates (macOS, Developer `Caps → Esc` / HHKB, Gaming), instant two-key swap, full modified-keys overview with jump-to-key, and profile diffing.

#### Macros & Profile Management
- **Full-featured Macro Library**: record keystrokes and optional mouse clicks/wheel, drag-and-drop reorder, insert after selected row, auto-expand `+ Combo`, clone macros, batch delay tools (`Set All` / `0.5×` / `2×` / `Trim Tail`), and export/import with conflict remapping or replacement. Macros live on the keyboard and are shared across all profiles (up to 47 blocks / ~2544 B pool, read+write verified).
- **Profiles, Bundles & `.gkdb` Import**: create, clone, save, save-as, delete, and export/import JSON profiles; export/import **Bundles** (profile + referenced macros); and import profiles (with batch save) and macros directly from legacy `GamingKeyboard.gkdb` databases.

#### Safety & Diagnostics
- **Read from keyboard**: pull the currently active keymap and macros straight from the keyboard (`04 10` / `04 14`) with 32-bit checksum verification—ideal after switching computers or using another tool.
- **Draft workflow & circuit-breaker**: edits stay in a local draft until you click **Write to Keyboard**, which previews every pending change, optionally performs readback verification, and blocks window close while writing. Heartbeat probes and strict reply checks abort immediately on any anomaly, marking the baseline unknown for a full write next time.
- **One-click restore & Read-Only Diagnostics**: force-reset all remaps/disables back to factory defaults (optionally clearing macros), inspect device info/checksums read-only, and look up V1.16 factory Fn shortcuts in Help.
- **Built-in Key Tester & Themes**: verify remaps, combos, and `F13–F19` timings live inside the app; switch between English/Chinese and Light/Dark themes.

### Download & Setup

Download prebuilt binaries from [Releases](https://github.com/nmb0725/ganss-gm108-remap/releases) (latest: `v0.3.1`):
- **Windows**: `*-portable.exe`
- **macOS**: `*-mac-arm64.zip` (Apple Silicon) or `*-mac-x64.zip` (Intel)

#### macOS First-Run Setup (fixes `0xE00002C1`)

1. **Remove quarantine attribute** on downloaded zips:
   ```bash
   xattr -dr com.apple.quarantine "/Applications/GANSS GM108 Remap.app"
   ```
2. **Grant Input Monitoring permission**:
   - macOS 13+: **System Settings → Privacy & Security → Input Monitoring**
   - macOS 12 and earlier: **System Preferences → Security & Privacy → Privacy → Input Monitoring**
   - Add and check `GANSS GM108 Remap`, then **quit the app completely and reopen it** (permissions only apply to a fresh process).
   > Why: writing keymaps accesses the `usagePage 1 / usage 6` keyboard HID interface owned by the OS keyboard driver, which requires Input Monitoring. CI builds use ad-hoc signatures, so reinstalling/rebuilding may require re-ticking the checkbox.

### Workflow

1. Close the legacy GANSS software (it holds the device exclusively), connect the keyboard, and open the app. The top bar should show a green **"GANSS GM108 connected"** badge.
2. If the keyboard was previously configured elsewhere, click **Read from KB** in the top bar first to sync active remaps and macros.
3. On the **Keymap** tab, click any key, configure its action on the right panel, and click **Apply to Draft** (create macros on the **Macros** tab as needed).
4. Review pending changes in the bottom bar, then click **Write to Keyboard** and confirm. **Do not unplug or press keys while writing.**
5. Verify output live on the **Key Tester** tab, or click **One-Click Restore** in the top bar to revert to factory defaults.

### Troubleshooting & Recovery

- **Device not detected**: close the legacy GANSS software and replug USB.
- **Write aborted (red circuit-breaker message)**: replug USB, verify the keyboard types normally, and retry without forcing repeated writes.
- **Keyboard completely unresponsive (all keys and LEDs dead)**: open the case, enter bootloader mode via the **K3-BOOT** pads near the spacebar, and reflash with the **official** tool (detailed steps are inside the in-app **Help / Recovery** modal):
  - Official flasher included in this repo: [`firmware/GM108_Keyboard_V1.16_0304_firmware.exe`](firmware/GM108_Keyboard_V1.16_0304_firmware.exe) (OEM tool © GANSS / SONiX; `firmware/extracted/` holds extracted firmware images for research). Keep a separate backup.
  - The 22 MB legacy Windows installer (`GM108.Keyboard.V1.01.000n.exe`) is available as a release asset on [Releases](https://github.com/nmb0725/ganss-gm108-remap/releases).
  - ⚠️ **Never flash a `.bin` file with a third-party programmer**: the official flasher uses transfer encryption, and third-party flashing will brick the keyboard.

### Development, Build & Release

Requires Node.js (with npm):

```bash
cd app
npm install
npm test                         # offline unit tests (does not touch the keyboard)
npm start                        # run Electron app locally
npm run dist                     # build Windows portable executable
npm run dist:local               # local debug build (skips signing/resource editing)
npm run dist:mac                 # build macOS arm64 + x64 app bundles
```

> - **Windows sandbox note**: Chromium's sandbox fails to start on some Windows setups, so `--no-sandbox` is applied on Windows only (UI loads local files exclusively with `contextIsolation: true`); macOS and Linux retain the sandbox.
> - **Release via GitHub Actions**: push a tag matching `app/package.json` to trigger `.github/workflows/release.yml` (or run `Build macOS app` manually for artifact-only builds):
>   ```bash
>   cd app && npm version 0.3.2 --no-git-tag-version && cd ..
>   git commit -am "release: 0.3.2" && git push
>   git tag v0.3.2 && git push --tags
>   ```

### How It Works

The keyboard runs on a **SONiX SN32F240B** (ARM Cortex-M0). Configuration is transferred via USB HID Feature Reports:

- **Interface**: `mi_00` keyboard interface of `VID_0C45&PID_8006` (`IOUSBHostInterface@0` on macOS, `usagePage 1 / usage 6`, 64-byte Feature Report `0x00`).
- **Write session**: `04 ab` handshake → random challenge block → `04 02` status → section header `04 <section>` (block count) → `N×64 B` data blocks → `04 02`, bracketed by `04 18` heartbeats with strict per-step reply validation.
- **Keymap section (`04 11` write / `04 10` read)**: 640 bytes, 4 bytes per cell at `cell × 4`. Remap = `02 <mod> <HID usage> 00`, disable = `05 03 00 00`, macro binding = `06 <slot> <mode> <loop>`, system power = `04 <01 power/02 sleep/04 wake> 00 00`.
- **Macro section (`04 15` write / `04 14` read)**: 100-slot pointer table plus variable-length 4-byte step records (key / mouse / delay).
- **Reverse-engineered protocol**: verified byte-for-byte against official software USB captures; [`probe/`](probe/) preserves capture and analysis scripts (such as Frida-based `cap.js`).

### Author & License

- **Author**: NMB ([@nmb0725](https://github.com/nmb0725))
- **License**: [MIT](LICENSE)
