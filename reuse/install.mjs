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
const modules = ["desktop.js", "overlay.js", "canvas.js", "entry.css"];
export const extensionFiles = ["muse-header.jpg", ...modules.map((name) => "muse/" + name)];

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
  const { clientContract } = await import("./contracts.mjs");
  const probe = clientContract();
  const commit = extract(file, undefined, build, probe.collect);
  return { file, build: { ...build, commit }, ...probe.resolve() };
}

export async function assemble(archive, workspace) {
  const dist = join(workspace, "public");
  extract(archive.file, dist, archive.build);
  const file = join(dist, "index.html");
  const html = readFileSync(file, "utf8");
  const { anchor, bindings } = archive;
  if (html.split(anchor).length !== 2 || html.includes("/muse/"))
    throw new Error("Unexpected T3 entry point.");
  mkdirSync(join(dist, "muse"));
  for (const name of modules)
    copyFileSync(join(import.meta.dirname, name), join(dist, "muse", name));
  writeFileSync(join(dist, "muse/bindings.js"), bindings, { flag: "wx" });
  await prepareAssets(join(project, ".local"), workspace, workspace, { canvas: true });
  const injection =
    '<link rel="stylesheet" href="/muse/entry.css"><script type="module" src="/muse/desktop.js"></script>';
  writeFileSync(file, html.replace(anchor, injection + "\n    " + anchor));
  return dist;
}
