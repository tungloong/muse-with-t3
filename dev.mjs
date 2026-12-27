import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { adaptImports, embed, targets } from "./adapt.mjs";
import { prepareAssets } from "./assets.mjs";
import { digests, resolveTag, tagFor } from "./version.mjs";

const project = import.meta.dirname;
const local = join(project, ".local");

export function checkTools() {
  for (const [program, link] of [
    ["vp", "https://viteplus.dev/guide/"],
    ["curl", "https://curl.se/"],
    ["tar", "your system package manager"],
  ]) {
    try {
      execFileSync(program, ["--version"], { stdio: "ignore" });
    } catch {
      throw new Error(`Missing or unusable ${program}. Install it with ${link}, then retry.`);
    }
  }
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function downloadTag(url, part) {
  execFileSync(
    "curl",
    [
      "-q",
      "-fsSL",
      "--proto",
      "=https",
      "--proto-redir",
      "=https",
      "--retry",
      "2",
      "--connect-timeout",
      "25",
      "--max-time",
      "600",
      url,
      "-o",
      part,
    ],
    { stdio: "inherit" },
  );
}

export async function sourceArchive(folder, version, download = downloadTag, records = folder) {
  const tag = tagFor(version);
  const archive = join(folder, tag + ".tar.gz");
  // A first-use checksum must survive disposal of an installer workspace.
  const stamp = join(records, tag + ".tar.gz.sha256");
  const expected =
    digests[tag] ?? (existsSync(stamp) ? readFileSync(stamp, "utf8").trim() : undefined);
  if (expected && existsSync(archive) && (await digest(archive)) === expected) return archive;
  const temp = mkdtempSync(join(folder, "download-"));
  try {
    const part = join(temp, "source.tar.gz");
    const url = "https://codeload.github.com/pingdotgg/t3code/tar.gz/refs/tags/" + tag;
    console.log("Fetching " + url);
    download(url, part);
    const hash = await digest(part);
    if (expected && hash !== expected) throw new Error("T3 archive checksum changed for " + tag);
    if (!expected) {
      // A new upstream release has no digest in this checkout. Record its
      // first HTTPS download so subsequent installations check for changes.
      const entry = "t3code-" + tag.slice(1) + "/package.json";
      const manifest = JSON.parse(
        execFileSync("tar", ["-xOzf", part, entry], { encoding: "utf8" }),
      );
      if (manifest.name !== "@t3tools/monorepo")
        throw new Error("Unexpected T3 archive layout for " + tag);
      writeFileSync(stamp, hash + "\n", { flag: "wx" });
      console.log("First download of " + tag + " (not pre-verified). Cached SHA-256 " + hash);
    }
    renameSync(part, archive);
    return archive;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function extract(archive, root, tag) {
  const marker = join(root, ".mwt-source");
  const ready = existsSync(marker) && readFileSync(marker, "utf8") === tag;
  const files = ready
    ? targets.map((file) => "t3code-" + tag.slice(1) + "/apps/web/src/" + file)
    : [];
  mkdirSync(root, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "--strip-components=1", ...files], {
    cwd: root,
    stdio: "inherit",
  });
  if (!ready) writeFileSync(marker, tag);
}

function typecheck(root, web, env) {
  // Use the native compiler already locked by T3. The shared report package
  // uses Map.groupBy, which needs ES2024 even on releases targeting ES2023.
  const fromT3 = createRequire(join(root, "package.json"));
  const fromEffect = createRequire(fromT3.resolve("@effect/tsgo/package.json"));
  const platform = "@effect/tsgo-" + process.platform + "-" + process.arch;
  const pkg = dirname(fromEffect.resolve(platform + "/package.json"));
  const command = process.platform === "win32" ? "tsc.exe" : "tsc";
  const preferred = join(pkg, "artifacts/typescript/7.1.1-rc", command);
  execFileSync(
    existsSync(preferred) ? preferred : join(pkg, "lib", command),
    [
      "-p",
      "tsconfig.json",
      "--lib",
      "ES2024,DOM,DOM.Iterable,ESNext.Disposable",
      "--noEmit",
      "--singleThreaded",
      "--checkers",
      "1",
    ],
    { cwd: web, env: { ...env, GOMAXPROCS: "2", GOMEMLIMIT: "2GiB" }, stdio: "inherit" },
  );
  console.log("T3 web typecheck passed.");
}

// Worker entries can arrive in any order. Stabilize only the generated manifest
// so installation checks still cover the exact bytes of every installed file.
export function normalizeManifest(dist) {
  const path = join(dist, ".vite/manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"), (_, value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
}

async function execute(root, web, mode, tag, workspace) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const node = manifest.engines?.node;
  const pnpm = manifest.packageManager;
  if (!/^\d+\.\d+\.\d+$/.test(node) || !/^pnpm@\d+\.\d+\.\d+$/.test(pnpm)) {
    throw new Error("Unknown upstream toolchain. Expected exact Node and pnpm versions.");
  }
  const env = { ...process.env };
  // Don't bake a developer's backend, tracing credentials, preview deployment
  // or fork into the user's UI. Desktop supplies its own connection settings.
  for (const key of Object.keys(env)) {
    if (/^(?:VITE_|T3CODE_|VERCEL_|GITHUB_REPOSITORY$)/.test(key)) delete env[key];
  }
  Object.assign(env, {
    APP_VERSION: tag.slice(1),
    VITE_RELEASE_CHANNEL: tag.includes("-nightly.") ? "nightly" : "stable",
    T3CODE_BUNDLED_DEV: "0",
    T3CODE_DEV_WEB_HOST: "127.0.0.1",
    T3CODE_SINGLE_ORIGIN_DEV: "1",
    NODE_OPTIONS: "--max-old-space-size=1280",
    RAYON_NUM_THREADS: "1",
    UV_THREADPOOL_SIZE: "1",
    TOKIO_WORKER_THREADS: "1",
  });
  if (mode !== "dev") env.T3CODE_WEB_SOURCEMAP = "0";
  // Keep Node responsive to Ctrl+C while Vite is running, so the workspace
  // lock is released on a normal stop and a failed build never gets installed.
  async function run(cwd, ...args) {
    // vp launches a separate Node process. Signal our own process group on
    // Unix so that stopping the launcher cannot leave a Vite server behind.
    const group = process.platform !== "win32";
    const child = spawn(
      "vp",
      ["env", "exec", "--node", node, "--package-manager", pnpm, "--", ...args],
      { cwd, env, stdio: "inherit", detached: group },
    );
    let stopped;
    const forward = (signal) => {
      stopped = signal;
      if (!child.pid) return;
      if (!group) {
        child.kill(signal);
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    };
    process.once("SIGINT", forward);
    process.once("SIGTERM", forward);
    try {
      const [code, signal] = await once(child, "close");
      if (stopped && mode === "dev" && args.at(-1) === "dev") return;
      if (stopped || signal || code !== 0)
        throw new Error(`${args.join(" ")} stopped (${stopped || signal || code}).`);
    } finally {
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
    }
  }
  const cli = "node_modules/vite-plus/bin/vp";
  if (!existsSync(join(web, cli)) || !existsSync(join(root, ".mwt-installed"))) {
    console.log("Installing T3 frontend dependencies with Node " + node + " and " + pnpm);
    await run(
      root,
      "pnpm",
      "--filter",
      "@t3tools/web...",
      "--filter",
      "@t3tools/monorepo",
      "--filter",
      "./scripts",
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      "--prefer-offline",
    );
    writeFileSync(join(root, ".mwt-installed"), "ok");
  }
  await prepareAssets(local, web, workspace);
  if (mode === "dev") {
    env.NODE_OPTIONS = "--max-old-space-size=2048";
    await run(web, "node", cli, "dev");
    return;
  }
  console.log("Building the frontend for T3 Code " + tag + "…");
  await run(web, "node", cli, "build", "--logLevel", "warn");
  normalizeManifest(join(web, "dist"));
  if (mode === "test") {
    env.PLAYWRIGHT_BROWSERS_PATH ??= join(local, "browsers");
    typecheck(root, web, env);
    env.NODE_OPTIONS = "--max-old-space-size=2048";
    await run(web, "node", "node_modules/playwright/cli.js", "install", "--only-shell", "chromium");
    await run(web, "node", cli, "test", "run", "src/muse/Muse.browser.test.tsx", "--maxWorkers=1");
    await run(web, "node", join(project, "tests/boot.mjs"));
  }
}

// The installed frontend is never built in place. Separate development from
// build/test workspaces so an update cannot reload a running Vite session.
export async function build(version, mode = "build", workspace = local) {
  const tag = tagFor(version);
  const parent = join(workspace, mode === "dev" ? "dev" : "build");
  mkdirSync(parent, { recursive: true });
  const archive = await sourceArchive(workspace, tag, downloadTag, local);
  const root = join(parent, tag);
  const web = join(root, "apps/web");
  const lock = root + ".lock";
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error("Workspace busy. If a previous command was interrupted, inspect " + lock, {
        cause: error,
      });
    throw error;
  }
  try {
    extract(archive, root, tag);
    embed(web);
    cpSync(join(project, "overlay"), root, { recursive: true });
    adaptImports(root);
    await execute(root, web, mode, tag, workspace);
    const dist = join(web, "dist");
    if (mode === "build" && !existsSync(join(dist, "index.html")))
      throw new Error("Missing frontend index.html");
    return dist;
  } finally {
    rmdirSync(lock);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { values } = parseArgs({
      options: {
        dev: { type: "boolean" },
        test: { type: "boolean" },
        build: { type: "boolean" },
        t3: { type: "string" },
        help: { type: "boolean" },
      },
    });
    const modes = ["dev", "build", "test"].filter((m) => values[m]);
    if (modes.length > 1) throw new Error("Choose only one of --dev, --build or --test.");
    if (values.help) {
      console.log(
        "node dev.mjs [--dev | --build | --test] [--t3 VERSION]\nFor a persistent installation, use node install.mjs.",
      );
    } else {
      const tag = resolveTag(values.t3);
      const mode = modes[0] ?? "dev";
      checkTools();
      console.log("muse-with-t3 • " + tag + " • " + mode);
      if (mode === "test")
        execFileSync(
          process.execPath,
          ["--test", "tests/compatibility.test.mjs", "tests/install.test.mjs"],
          { cwd: project, stdio: "inherit" },
        );
      const dist = await build(tag, mode);
      if (mode === "build") console.log("Built " + dist);
    }
  } catch (error) {
    console.error("muse-with-t3:", error.message);
    process.exitCode = 1;
  }
}
