import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { prepareAssets } from "../assets.mjs";
import { macDesktops, tagFor } from "../version.mjs";
import { desktopArchive, extract, minimumLocalVersion, supportsLocal } from "./archive.mjs";

const project = dirname(import.meta.dirname);
const modules = ["desktop.js", "core.js", "canvas.js", "entry.css"];
export const extensionFiles = ["muse-header.jpg", ...modules.map((name) => "muse/" + name)];

const runtimeMarkers = [
  "__TSR_ROUTER__",
  "buildRouteTree",
  "setRoutes",
  "/_chat",
  "sidebar-content",
  "sidebar-group",
  "getPreviewConfig",
];

// Lightweight structural check without AST or minified-symbol whitelists.
// Authenticity comes from macOS codesign and signed ASAR SHA-256 verification.
export function inspectClient() {
  let html, manifest;
  const seen = new Set();
  const assets = new Set();
  return {
    collect(path, bytes) {
      if (path === "index.html") {
        html = bytes.toString();
        return;
      }
      if (path === ".vite/manifest.json") {
        manifest = JSON.parse(bytes.toString());
        return;
      }
      if (!/^assets\/[\w$-]+\.js$/.test(path)) return;
      assets.add(path);
      if (seen.size === runtimeMarkers.length) return;
      for (const marker of runtimeMarkers) {
        if (!seen.has(marker) && bytes.includes(marker)) seen.add(marker);
      }
    },
    resolve() {
      const entry = html?.match(
        /<script type="module" crossorigin src="\/assets\/index-[\w-]+\.js"><\/script>/g,
      );
      if (entry?.length !== 1 || html.includes("/muse/"))
        throw new Error("Unexpected T3 entry point.");
      if (!manifest?.["index.html"]?.file || !manifest?.["epub-preview.html"]?.file)
        throw new Error("Unexpected T3 manifest.");
      if (!assets.has(manifest["index.html"].file))
        throw new Error("Missing T3 entry module: " + manifest["index.html"].file);
      for (const marker of runtimeMarkers) {
        if (!seen.has(marker)) throw new Error("Missing T3 runtime hook: " + marker);
      }
      return { anchor: entry[0] };
    },
  };
}

export async function localArchive(app, tag, current) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("Local reuse requires macOS arm64.");
  if (!supportsLocal(tag))
    throw new Error(
      `Local reuse requires T3 Code ${minimumLocalVersion} or later (got ${tag}).`,
    );
  if (!app) {
    const matches = macDesktops().filter((item) => tagFor(item.version) === tag);
    if (matches.length !== 1) throw new Error("Expected one matching desktop. Use --app and --t3.");
    app = matches[0].app;
  }
  const bundle = realpathSync(app);
  for (const path of [project, current]) {
    let parent = resolve(path);
    while (!existsSync(parent)) parent = dirname(parent);
    if ((realpathSync(parent) + "/").startsWith(bundle + "/"))
      throw new Error("Keep the installation outside the T3 application.");
  }
  execFileSync("curl", ["--version"], { stdio: "ignore" });
  const { file, build } = desktopArchive(app, tag);
  const probe = inspectClient();
  const commit = extract(file, undefined, build, probe.collect);
  return { file, build: { ...build, commit }, ...probe.resolve() };
}

export async function assemble(archive, workspace) {
  const dist = join(workspace, "public");
  extract(archive.file, dist, archive.build);
  const file = join(dist, "index.html");
  const html = readFileSync(file, "utf8");
  const { anchor } = archive;
  if (html.split(anchor).length !== 2 || html.includes("/muse/"))
    throw new Error("Unexpected T3 entry point.");
  mkdirSync(join(dist, "muse"));
  for (const name of modules)
    copyFileSync(join(import.meta.dirname, name), join(dist, "muse", name));
  await prepareAssets(join(project, ".local"), workspace, workspace, { canvas: true });
  const injection =
    '<link rel="stylesheet" href="/muse/entry.css"><script type="module" src="/muse/desktop.js"></script>';
  writeFileSync(file, html.replace(anchor, injection + "\n    " + anchor));
  return dist;
}
