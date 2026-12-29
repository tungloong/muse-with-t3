# muse-with-t3

**Your Muse, right where you code.** · [简体中文](README.zh-CN.md)

muse-with-t3 v0.2 embeds the [Muse](https://muse.ai/) website in [T3 Code Desktop](https://t3.codes/download) through its [Custom Frontend](https://t3.codes/docs/custom-frontends) feature.

![From a coding thread in T3 Code Nightly to a Muse side chat and back](docs/images/muse-tour.webp)

Click the animated avatar above the thread list to open Muse. Switch between the main chat and side chats, then click your coding thread to get back to work.

**Layout** remembers **Navigation** and **Bot status**. **Keep chat panel visible** follows the same setting in Muse. Turning it off unpins the panel, which can stay open until you click outside it. Pinning requires at least 1024 pixels of space for the Muse page. **Collapse all** turns all three off.

**macOS arm64** · On signed T3 Code `0.1.16` and later (stable and Nightly), `node install.mjs` [reuses the local Web client](docs/reuse-local.md) by default after bundle integrity and runtime prerequisite checks pass. Older pre-`0.1.16` Nightlies and other platforms build from source. Future desktop releases are not guaranteed to stay compatible; if local checks fail, installation stops without modifying `dist/` and you can pass `--from-source` (or `--reuse-local` to require local reuse).

## Install with an agent

Copy this message and send it to your agent:

```
Please follow the README at https://github.com/tungloong/muse-with-t3 to install muse-with-t3, then tell me how to enable it in T3.
```

A custom frontend can read files and conversations and run commands. T3 loads one custom frontend at a time. Save drafts and note your current frontend path or URL before switching.

<details>
<summary>Instructions for the agent</summary>

1. On the T3 desktop machine, use an existing clone or clone `https://github.com/tungloong/muse-with-t3`. Review the source and local changes. Run `node install.mjs --check`. Outside macOS or if detection is inconclusive, use the exact version from **About T3 Code** with `--t3` for both commands.
2. If already installed, remind the user to save drafts first. Run `node install.mjs` with the same version and directory options. Check for success and `index.html` in the output folder. If installation fails, report the failed step and how to recover.
3. Give the user the absolute folder path and the activation steps below. If T3 already uses this folder, explain the update behavior instead.

</details>

<details>
<summary>Install manually</summary>

Use T3 Code Desktop 0.1.16+, Node.js 20.11+ and `curl`. Source builds also need [Vite+](https://viteplus.dev/guide/) (`vp`), `tar` and a few GB of temporary space.

Outside macOS or if detection fails or finds multiple versions, append `--t3` followed by the exact version from **About T3 Code** to both `node` commands below (for example, `--t3 0.1.18`).

```sh
git clone https://github.com/tungloong/muse-with-t3
cd muse-with-t3
node install.mjs --check
node install.mjs
```

The check prints the selected method. Source builds download T3 and its build dependencies. On local reuse failure, installation stops before any source download. Neither method needs a background server.

</details>

## Enable in T3 Code

1. On first use or when changing folders, open **View → Use Custom Frontend…** and select the folder the installer printed (`dist/` by default).
2. If you trust the source, click **Trust and Use**.
3. Click the Muse avatar and sign in if prompted. Muse uses T3’s default persistent browser profile.

## Update or restore

- **Update** · Save drafts. In a clean clone, run `git pull --ff-only`, review the changes and rerun the installer for your desktop version. If T3 already uses this folder, you don’t need to select it again. T3 reloads only when the build changes.
- **Restore** · Choose **View → Restore Bundled Frontend**. This works even if the window is blank. If a T3 upgrade breaks compatibility, restore first, then rebuild for the new version.
- **Uninstall** · Restore the bundled frontend before running `node install.mjs --uninstall` or deleting the clone. T3 keeps your browser data.

If you chose a separate location with `--dir`, use the same absolute path for every command. Select its `current/` subfolder in T3.

## Privacy

The Muse website may load in the background. The integration stores your browser profile ID and display preferences locally and caches your Muse name, avatar and animation. Save drafts before reloading or restarting T3.

## Development

```sh
node --test tests/*.test.mjs
node dev.mjs --test
node dev.mjs --dev
```

## License

[MIT](LICENSE) covers the integration code. T3 Code and Muse retain their own licenses and brand rights. This project is not affiliated with T3 Tools (T3 Code) or Meta (Muse).
