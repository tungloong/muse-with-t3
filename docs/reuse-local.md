# Local installation on macOS

[简体中文](#macos-免构建安装)

On macOS arm64, `node install.mjs` defaults to local Web client reuse for signed T3 Code **0.1.16 and later** (stable and Nightly). The installer verifies the macOS signature, arm64 architecture, bundle version, signed ASAR integrity and runtime prerequisites before writing anything. Both the isolated test document and the public login page passed in background Electron on `0.1.16`, `0.1.17`, `0.1.18` and `0.1.19-nightly.20261228.6952` (in addition to earlier signed-in desktop acceptance on `0.1.19-nightly.20261228.6911` and public login acceptance on `0.1.19-nightly.20261228.6924`). Later T3 releases are attempted automatically through the same integrity and runtime checks, which do not guarantee future runtime compatibility if upstream router, DOM or `desktopBridge` conventions change. Run native arm64 Node.js 20.11+ with macOS's built-in `curl`, `plutil` and `codesign`. Pre-`0.1.16` Nightlies (`0.1.16-nightly.*`) and other platforms keep the source build.

In a reviewed checkout, save drafts and note any other custom frontend path. Use the same options for checks, installation and subsequent updates.

```sh
node install.mjs --check
node install.mjs
```

- To require local reuse explicitly, append `--reuse-local`. To select a specific application bundle when multiple versions are installed, append `--app "/Applications/T3 Code (Nightly).app"`. To enforce a target version, append `--t3 <version>`.
- The installer verifies the desktop read-only and copies the matching Web resources into a private staging area. It fetches checksum-pinned public Muse artwork, about 219 KB. The browser prepares the transparent thumbnail with Canvas. No T3 source, compiler, npm dependencies or Python environment are needed for this mode.
- In **View → Use Custom Frontend…**, select the printed folder and choose **Trust and Use** only if you trust the code. A custom frontend has desktop privileges. The installer never selects it for you. With `--dir /absolute/path`, use its `current/` subdirectory and repeat that same `--dir` for every command.
- To update after upgrading T3 or pulling changes, rerun `node install.mjs --check` and `node install.mjs` with the same `--dir` (and `--app`/`--t3` if used). A changed installation reloads automatically. A mismatched build or failed verification stops before touching `dist/`. If the desktop itself changes, the copied frontend does not update with it. Choose **View → Restore Bundled Frontend** before changing desktop versions or if the window goes blank. Select a previous third-party frontend again by its recorded path.
- For a source build (or if a newer desktop build fails local checks), run `node install.mjs --from-source --check` and then `node install.mjs --from-source`, with the current desktop version and same directory options. This needs Vite+, `tar` and the usual build prerequisites. Expect a large download. Local mode never initiates it automatically.
- After restoring the bundled frontend, remove the managed installation with `node install.mjs --uninstall`. T3 keeps your browser profiles.

## macOS 免构建安装

在 macOS arm64 上，签名版 T3 Code **0.1.16 及更高版本**（含正式版与后续 Nightly）默认通过 `node install.mjs` 复用本机前端。安装器会先校验签名、arm64 架构、版本号、ASAR 完整性和运行时前提，全部通过后才会写入产物。新版无 AST 白名单实现已在 `0.1.16`、`0.1.17`、`0.1.18` 与 `0.1.19-nightly.20261228.6952` 上均通过后台 Electron 隔离测试页与公开登录页实测（此外早期版本已在 `0.1.19-nightly.20261228.6911` 通过真实登录态桌面验收）。后续版本会按同一套完整性与前提检查自动尝试免构建，但不保证所有未来上游路由、DOM 或 `desktopBridge` 变动都能兼容。需要原生 arm64 Node.js 20.11+ 和系统自带的 `curl`、`plutil`、`codesign`。更早的 `0.1.16-nightly.*` 以及其他平台继续使用源码构建。

检查仓库代码，保存草稿并记下正在使用的其他前端路径。在仓库根目录执行以下两条命令，后续更新沿用相同参数即可。

```sh
node install.mjs --check
node install.mjs
```

- 需要显式锁定本机复用时，可加 `--reuse-local`。本机同时装有多个版本时，可加 `--app "/Applications/T3 Code (Nightly).app"` 指定应用包。可加 `--t3 <版本号>` 锁定目标版本。
- 安装器只读核验应用包，将对应的 Web 资源复制到独立暂存区，下载约 219 KB 的公开 Muse 素材并核验摘要。透明头像由浏览器 Canvas 生成。此模式无需下载 T3 源码、编译器、npm 依赖或 Python 环境。
- 打开 **View → Use Custom Frontend…**，选择打印出的目录，确认信任后点击 **Trust and Use**。自定义前端有桌面权限，安装器不会代为启用。若使用 `--dir /绝对路径`，选择其下的 `current/`，后续所有命令都沿用这个 `--dir`。
- T3 升级或拉取更新后，重新执行 `node install.mjs --check` 和 `node install.mjs`（沿用原有的 `--dir`、`--app` 或 `--t3`）。内容变化会自动重载。版本不匹配或校验失败时停止安装，不会破坏已有 `dist/`。桌面升级不会同步更新复制出的前端。升级桌面前或遇到白屏时，选 **View → Restore Bundled Frontend**。恢复其他第三方前端时，重新选择之前记下的目录。
- 明确需要源码构建（或未来版本未通过本地接口检测）时，依次执行 `node install.mjs --from-source --check` 和 `node install.mjs --from-source`，沿用目录参数并指定当前桌面版本。该路径需要 Vite+、`tar` 等原构建工具并可能产生较大下载。免构建模式不会自动转入这条路径。
- 恢复内置前端后用 `node install.mjs --uninstall` 卸载。T3 的浏览器配置会保留。

## Maintenance and verification

The installer verifies the macOS signature, Mach-O architecture, both version fields, signed ASAR header and hashes of all extracted resources, plus a lightweight check for the `index.html` entry point, Vite manifest and runtime hooks (`__TSR_ROUTER__`, `buildRouteTree`, `setRoutes`, `/_chat`, `sidebar-content`, `sidebar-group`, `getPreviewConfig`). It does not parse T3's minified bundles with an AST parser or maintain a private-export fingerprint whitelist.

At runtime, `muse/desktop.js` operates purely across T3's public preload bridge (`window.desktopBridge`), the local environment's `/api/auth/session` (`preview:operate` scope check) and `/.well-known/t3/environment`, runtime TanStack router attachment (`window.__TSR_ROUTER__`), and standard DOM/CSS theme variables. It mounts its own lightweight DOM sidebar entry, workspace header, layout menu and persistent `<webview>` host alongside T3 without importing T3's internal React or component chunks.

免构建路径读取签名包中的 ASAR 摘要并逐文件核验，再对入口、manifest 及运行时挂点做轻量检查，不再内置 AST 解析器或混淆导出指纹白名单。运行期 `muse/desktop.js` 仅通过公开的 `window.desktopBridge`、本地服务端 `/api/auth/session` 的 `preview:operate` 权限核验、运行时路由 `window.__TSR_ROUTER__` 和 DOM/CSS 主题变量工作，避免随上游分包或压缩变化而失效。前提不满足时安装直接停止，不会自动下载源码。

Edit the TypeScript logic under `overlay/apps/web/src/muse/` (`botCache.ts`, `bot.ts`, `layout.ts`, `profile.ts`, `messages.ts`) and regenerate `reuse/core.js` with Node 22.13+ (or `.local/tools` TypeScript on Node 20). Node installation never invokes this developer command.

```sh
node reuse/generate.mjs
node --test tests/*.test.mjs
```

### Background tests

The upgrade test takes absolute paths to two or more signed bundles in order. It uses a disposable installation and never launches T3. The browser test takes installed Web directories and requires Chrome Headless Shell and Playwright. It uses an isolated, simulated desktop bridge and serves the public MP4 from the first directory. Keep the standard public artwork for this test. No saved profiles are opened.

后台升级测试按顺序接收两个以上签名应用路径，使用临时安装目录，不启动 T3。无窗口浏览器测试接收已安装的 Web 目录，首个目录须含默认公开素材。它使用模拟桌面桥和官方 MP4，无法证明真实账号的动态同步。

```sh
node tests/upgrade.mjs "/path/to/T3 Code (Beta).app" "/path/to/T3 Code (Nightly).app"
npm install --prefix .local/tools --ignore-scripts --no-audit --no-fund playwright@1.58.2
HEADLESS_SHELL=/path/to/chrome-headless-shell node tests/headless.mjs /path/to/current
```

### Desktop tests for matching signed bundles

On a dedicated macOS test desktop with Node 22+ the following commands open a real window. They use a cloned Test.app, temporary user directories, test-only loopback debugging, and a mock keychain. The first run uses a synthetic Muse document for reproducibility. The second contacts Muse and expects an interactive public login screen. Neither signs in. Pass the same `--app /absolute/path.app` to the installer and to both tests when testing a different bundle. Avoid running them while someone is working at the display.

以下两次实测会打开真实窗口，可能抢占焦点。请仅在独立的 macOS 测试桌面运行，使用 Node 22+。首次在隔离 WebView 中模拟聊天，第二次访问真实登录页，两次都不登录。若测试其他应用包，在安装命令及两次测试命令上都加同一个 `--app /绝对路径.app`。

```sh
node install.mjs --reuse-local --dir "$PWD/.local/smoke"
node tests/desktop.mjs "$PWD/.local/smoke" --allow-window
node tests/desktop.mjs "$PWD/.local/smoke" --allow-window --live
node install.mjs --uninstall --dir "$PWD/.local/smoke"
```
