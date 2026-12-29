# muse-with-t3

**写代码时，Muse 就在身边。** · [English](README.md)

muse-with-t3 v0.2 通过 [T3 Code 桌面版](https://t3.codes/download)的 [Custom Frontend（自定义前端）](https://t3.codes/docs/custom-frontends) 内嵌 [Muse](https://muse.ai/) 网页。

![从 T3 Code Nightly 的编程线程进入 Muse 旁聊，再回到原线程](docs/images/muse-tour.webp)

点击线程列表上方的动态头像，进入 Muse 主聊天或旁聊。想继续写代码时，点回原来的线程即可。

「布局」会记住「导航」和「智能助手状态」的选择。「保持显示聊天面板」与 Muse 网页的同名选项同步。取消固定后，面板可能仍会显示，点击面板外部即可收起。Muse 网页宽度达到 1024 像素时才能固定。「收起全部」会关闭这三项。

**macOS arm64** · 在签名版 T3 Code `0.1.16` 及更高版本（含正式版与后续 Nightly）上，`node install.mjs` 通过应用包完整性与运行时前提校验后默认[复用本机前端](docs/reuse-local.md#macos-免构建安装)。更早的 `0.1.16-nightly.*` 与其他平台沿用源码构建。后续新版本不保证全部兼容；若复用校验失败，安装会停止且不改动 `dist/`，可改用 `--from-source` 从源码构建（也可显式传 `--reuse-local` 强制走本机复用）。

## 交给 Agent 安装

复制下面这句话发给你的 Agent：

```
请按照 https://github.com/tungloong/muse-with-t3 的 README 安装 muse-with-t3，完成后告诉我如何在 T3 中启用。
```

自定义前端可以读取文件和对话、运行命令。T3 一次只能加载一个自定义前端。切换前请保存草稿，记下当前前端的路径或地址。

<details>
<summary>Agent 安装指南</summary>

1. 在 T3 Code 桌面版所在的电脑上，复用已有仓库或克隆 `https://github.com/tungloong/muse-with-t3`。检查源码和本地改动，运行 `node install.mjs --check`。非 macOS 或无法自动识别时，给检查和安装命令都加上 `--t3`，后接 **About T3 Code** 中的完整版本号。
2. 已安装时先提醒用户保存草稿。运行 `node install.mjs`，沿用检查时的版本和目录参数。确认命令成功且输出目录含 `index.html`。失败时说明失败步骤和恢复办法。
3. 交付该目录的绝对路径和下方启用步骤。同一路径已启用时，说明下方的更新行为即可。

</details>

<details>
<summary>自己安装</summary>

需要 T3 Code 桌面版 0.1.16+、Node.js 20.11+ 和 `curl`。源码构建另需 [Vite+](https://viteplus.dev/guide/)（`vp`）、`tar` 和几 GB 临时空间。

非 macOS、识别失败或检测到多个版本时，给下面两条 `node` 命令都加上 `--t3`，后接 **About T3 Code** 中的完整版本号，例如 `--t3 0.1.18`。

```sh
git clone https://github.com/tungloong/muse-with-t3
cd muse-with-t3
node install.mjs --check
node install.mjs
```

检查命令会显示所选方式。源码构建会下载对应版本的 T3 和依赖。复用本机前端失败时安装停止，不会自动下载源码。两种方式都无需常驻服务器。

</details>

## 在 T3 Code 中启用

1. 首次启用或更换目录时，打开 **View → Use Custom Frontend…**，选择安装器打印的目录（默认为 `dist/`）。
2. 确认信任源码后，点击 **Trust and Use**。
3. 点击 Muse 头像，按需登录。Muse 使用 T3 默认的持久浏览器配置。

## 更新与恢复

- **更新** · 保存草稿，在干净的克隆中运行 `git pull --ff-only`，检查变更后按桌面版的版本号重新运行安装命令。如果 T3 已启用该目录，无需重新选择。仅当构建有变化时，T3 才会自动重载。
- **恢复** · 选择 **View → Restore Bundled Frontend**，即使窗口空白也可使用。若 T3 升级后出现兼容问题，先恢复自带前端，再按新版本重新构建。
- **卸载** · 先恢复自带前端，再运行 `node install.mjs --uninstall` 或删除仓库。T3 会保留浏览器数据。

如果用 `--dir` 指定了独立安装目录，后续命令请沿用同一绝对路径。T3 加载其中的 `current/` 目录。

## 隐私

Muse 网页可能在后台加载。扩展在本地保存浏览器配置标识和显示偏好，缓存 Muse 名称、头像及动画。刷新或重启 T3 前请先保存草稿。

## 开发

```sh
node --test tests/*.test.mjs
node dev.mjs --test
node dev.mjs --dev
```

## 许可

[MIT](LICENSE) 适用于本项目的接入代码。T3 Code 和 Muse 保留各自的授权与品牌权利。本项目与 T3 Code 官方（T3 Tools）和 Muse 官方（Meta）均无关联。
