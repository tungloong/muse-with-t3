import { createHash } from "node:crypto";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build, checkTools } from "./dev.mjs";
import { minimumLocalVersion, supportsLocal } from "./reuse/archive.mjs";
import { assemble, localArchive, extensionFiles } from "./reuse/install.mjs";
import { macVersion, resolveTag, tagFor } from "./version.mjs";

const marker = ".muse-with-t3.json";
const files = [
  "index.html",
  "epub-preview.html",
  "muse-logo.svg",
  ...["light", "dark"].flatMap((mode) => [
    "muse-defaults/" + mode + "/avatar.jpg",
    "muse-defaults/" + mode + "/idle.mp4",
  ]),
];

function directory(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("Expected a real directory at " + path);
  return true;
}

// Protect unknown files, including edits inside an otherwise managed folder.
// The digest identifies a local copy, not the identity of a publisher.
export function inspectBuild(folder, { allowLegacy = false } = {}) {
  const hash = createHash("sha256");
  const seen = new Set();
  function walk(relative) {
    const dir = join(folder, relative);
    for (const name of readdirSync(dir).toSorted()) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      const file = relative ? relative + "/" + name : name;
      if (stat.isDirectory()) {
        hash.update(JSON.stringify([file, "dir"]));
        walk(file);
        continue;
      }
      if (!stat.isFile()) throw new Error("Unsupported link or special file in " + path);
      if (name === ".DS_Store" || file === marker) continue;
      if (stat.size > 0) seen.add(file);
      hash.update(JSON.stringify([file, stat.size])).update(readFileSync(path));
    }
  }
  if (!directory(folder)) throw new Error("Frontend folder not found: " + folder);
  walk("");
  if (seen.has("muse/desktop.js") || (!allowLegacy && seen.has("muse-header.jpg"))) {
    for (const name of extensionFiles)
      if (!seen.has(name)) throw new Error("Missing extension: " + name);
    if (
      readFileSync(join(folder, "muse/desktop.js"), "utf8").includes("./bindings.js") &&
      !seen.has("muse/bindings.js")
    )
      throw new Error("Missing extension: muse/bindings.js");
    if (!readFileSync(join(folder, "index.html"), "utf8").includes('src="/muse/desktop.js"'))
      throw new Error("Missing Muse entry point");
  } else if (!allowLegacy && !seen.has("muse-header.webp"))
    throw new Error("Missing frontend file: muse-header.webp");
  for (const file of files) if (!seen.has(file)) throw new Error("Missing frontend file: " + file);
  const html = readFileSync(join(folder, "index.html"), "utf8");
  const refs = Array.from(html.matchAll(/(?:src|href)=["']\/?(assets\/[^"']+)["']/g), (m) => m[1]);
  if (!refs.some((name) => name.endsWith(".js")) || refs.some((name) => !seen.has(name))) {
    throw new Error("Incomplete frontend: check the scripts and styles referenced by index.html");
  }
  // Upstream prunes unused workers after Vite generates its manifest.
  // Only require chunks reachable from the two actual HTML entries.
  const manifest = JSON.parse(readFileSync(join(folder, ".vite/manifest.json"), "utf8"));
  const visit = new Set(["index.html", "epub-preview.html"]);
  for (const key of visit) {
    const chunk = manifest[key];
    if (!chunk || !seen.has(chunk.file) || chunk.css?.some((file) => !seen.has(file))) {
      throw new Error("Missing build dependency for " + key);
    }
    for (const dependency of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])])
      visit.add(dependency);
  }
  return hash.digest("hex");
}

function readVersion(folder) {
  if (!directory(folder)) return;
  const path = join(folder, marker);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
    throw new Error("Unmanaged folder: " + folder);
  const record = JSON.parse(readFileSync(path, "utf8"));
  if (
    record.format !== 1 ||
    record.tag !== tagFor(record.tag) ||
    // Older verified installs predate the separate static header image.
    inspectBuild(folder, { allowLegacy: true }) !== record.digest
  ) {
    throw new Error("Modified or incomplete installation. Preserve your files and check " + folder);
  }
  return {
    ...record,
    reuse: lstatSync(join(folder, "muse/desktop.js"), { throwIfNoEntry: false })?.isFile() === true,
  };
}

// Keep T3's watched folder stable across upstream versions. Only the private
// transaction directory belongs to the installer, never the entire checkout.
export function projectInstallation(root = import.meta.dirname) {
  const local = join(root, ".local");
  return installation(join(local, "install"), join(root, "dist"), local);
}

export function installation(home, current = join(home, "current"), local) {
  // Recognize verified leftovers from pre-release installers during migration only.
  const legacy = join(home, "previous");
  const allowed = local ? ["previous", ".DS_Store"] : ["current", "previous", ".DS_Store"];
  const lock = join(home, ".installing");
  function status(locked = false) {
    if (local) directory(local);
    if (directory(home)) {
      for (const name of readdirSync(home)) {
        if (locked && name === ".installing") continue;
        if (name === ".installing")
          throw new Error("Another operation is active or was interrupted. Check " + lock);
        if (!allowed.includes(name))
          throw new Error("Refusing to manage unrelated files in " + home);
      }
    }
    const live = readVersion(current);
    const hasLegacy = Boolean(readVersion(legacy));
    if (hasLegacy && !live)
      throw new Error("No active installation. Check the files in " + legacy);
    return { live, hasLegacy };
  }

  function change(operation, move = renameSync) {
    if (local) directory(local);
    if (!directory(home)) mkdirSync(home, { recursive: true, mode: 0o700 });
    try {
      mkdirSync(lock, { mode: 0o700 });
    } catch (error) {
      if (error.code === "EEXIST")
        throw new Error("Another operation is active or was interrupted. Check " + lock, {
          cause: error,
        });
      throw error;
    }
    // Only delete our staging directory recursively. Never take over a
    // pre-existing lock or discard backups after an unsuccessful restore.
    let stage;
    const undo = [];
    function rename(from, to) {
      move(from, to);
      undo.push(() => renameSync(to, from));
    }
    function release() {
      try {
        if (stage) rmSync(stage, { recursive: true, maxRetries: 3 });
        rmdirSync(lock);
      } catch (error) {
        console.warn("Cleanup incomplete. Check", lock, error.message);
      }
    }
    let result;
    try {
      const { live, hasLegacy } = status(true);
      stage = mkdtempSync(join(lock, "stage-"));
      if (hasLegacy) rename(legacy, join(stage, "legacy"));
      result = operation(live, rename, stage);
    } catch (error) {
      try {
        for (const restore of undo.reverse()) restore();
      } catch (recovery) {
        throw new Error(
          `Restore interrupted, keep ${stage} for recovery. ${error.message} / ${recovery.message}`,
          { cause: recovery },
        );
      }
      release();
      throw error;
    }
    release();
    return result;
  }

  return {
    current,
    status: () => ({ live: status().live }),
    install(dist, version, move) {
      const tag = tagFor(version);
      const digest = inspectBuild(dist);
      return change((live, rename, stage) => {
        if (live?.digest === digest && live.tag === tag) return "unchanged";
        const next = join(stage, "next");
        cpSync(dist, next, { recursive: true, errorOnExist: true, force: false });
        if (inspectBuild(next) !== digest) throw new Error("Build changed during installation.");
        writeFileSync(join(next, marker), JSON.stringify({ format: 1, tag, digest }), {
          flag: "wx",
        });
        if (live) rename(current, join(stage, "replaced"));
        rename(next, current);
        return live ? "updated" : "installed";
      }, move);
    },
    uninstall() {
      if (!status().live) return false;
      const removed = change((live, rename, stage) => {
        if (!live) return false;
        rename(current, join(stage, "current"));
        return true;
      });
      try {
        if (readdirSync(home).length === 0) rmdirSync(home);
      } catch (error) {
        console.warn("Could not remove empty installation directory:", home, error.message);
      }
      return removed;
    },
  };
}

// Only remove the directory created for this invocation. Developer workspaces,
// local artwork and checksums may all coexist under .local.
export async function withInstallWorkspace(local, operation) {
  if (!directory(local)) mkdirSync(local, { recursive: true, mode: 0o700 });
  const workspace = mkdtempSync(join(local, "build-"));
  try {
    return await operation(workspace);
  } finally {
    try {
      rmSync(workspace, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      console.warn("Could not remove temporary build folder:", workspace, error.message);
    }
  }
}

export function installMessage(result, path) {
  const message = {
    installed: `Frontend installed. Save drafts, then select View → Use Custom Frontend…
Choose this folder and confirm Trust and Use only if you trust the source:`,
    updated:
      "Frontend updated. If T3 is using this folder, it reloads automatically. No need to select it again.",
    unchanged: "Already up to date. No files replaced or reload triggered.",
  };
  return `${message[result]}
${path}
Click the avatar above the thread list in T3 to open Muse.`;
}

// Select the installation route by platform, architecture and minimum verified version.
// Actual reuse still requires signature, ASAR integrity and runtime prerequisite checks.
export function prefersLocal(tag, platform = process.platform, arch = process.arch) {
  return supportsLocal(tag, platform, arch);
}

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean" },
      "reuse-local": { type: "boolean" },
      "from-source": { type: "boolean" },
      app: { type: "string" },
      check: { type: "boolean" },
      uninstall: { type: "boolean" },
      t3: { type: "string" },
      dir: { type: "string" },
    },
  });
  if (values.help) {
    console.log(`muse-with-t3 0.2.1 • unofficial custom frontend for T3 Code Desktop

node install.mjs [--t3 VERSION] [--dir PATH]     Install or update
node install.mjs --check [--t3 VERSION]          Inspect T3 and prerequisites
node install.mjs --uninstall                     Remove managed builds after restoring T3

--reuse-local    Require local client reuse on macOS arm64 (${minimumLocalVersion}+, no source build)
--app PATH       Select an absolute macOS .app path for local reuse
--from-source    Explicit source build (large download)

macOS arm64 defaults to local reuse for signed T3 Code ${minimumLocalVersion} and later
(stable and Nightly) after verifying bundle integrity and runtime prerequisites.
Older versions and other platforms default to source builds.
A failed local check never falls back to downloading source automatically.

Default location: ${projectInstallation().current}
--dir PATH uses PATH/current instead.
Use the same --dir for all operations. macOS detects T3 automatically.
Other systems: pass the exact version from About T3 Code.
Only enable code you trust. Custom frontends have full desktop permissions.
This project is independent of T3 Tools and Meta.`);
    return;
  }
  const explicitReuse = values["reuse-local"];
  const source = values["from-source"];
  if (
    (explicitReuse && source) ||
    (values.app !== undefined && (source || !isAbsolute(values.app)))
  )
    throw new Error("Use [--reuse-local] [--app /absolute/path.app] or --from-source.");
  if (
    values.uninstall &&
    (values.check || values.t3 || explicitReuse || source || values.app !== undefined)
  )
    throw new Error("Choose a single operation. See --help.");
  if (values.dir !== undefined && !isAbsolute(values.dir))
    throw new Error("--dir needs an absolute path.");
  const target = values.dir ? installation(resolve(values.dir)) : projectInstallation();
  if (values.uninstall) {
    console.log(
      target.uninstall()
        ? "Removed the local frontend. T3 profiles and your clone are unchanged."
        : "No installation found.",
    );
    return;
  }
  const tag = resolveTag(values.t3 ?? (values.app ? macVersion(values.app) : undefined));
  const { live } = target.status();
  console.log("T3 desktop target:", tag);
  console.log("Install path:", target.current);
  if (live) {
    console.log("Installed:", live.tag);
    console.log(
      "Save drafts before updating. A changed build reloads automatically if active in T3.",
    );
  }
  const reuse = explicitReuse || values.app !== undefined || (!source && prefersLocal(tag));
  if (live?.reuse && !reuse && !source)
    throw new Error(
      `Local reuse is unavailable for ${tag} on ${process.platform} ${process.arch}. Use --from-source to build from source.`,
    );
  try {
    let archive;
    if (reuse) {
      if (!explicitReuse) console.log("Checking local macOS arm64 client for", tag);
      archive = await localArchive(values.app, tag, target.current);
      console.log("Reusing local Web assets:", archive.file, archive.build.commit);
    } else {
      console.log("Source build (may download hundreds of MB).");
      checkTools();
    }
    if (values.check) {
      console.log("Local prerequisites found. No build or installation attempted.");
      return;
    }
    const result = await withInstallWorkspace(
      join(import.meta.dirname, ".local"),
      async (workspace) => {
        const dist = archive
          ? await assemble(archive, workspace)
          : await build(tag, "build", workspace);
        return target.install(dist, tag);
      },
    );
    console.log(installMessage(result, target.current));
  } catch (error) {
    if (!reuse) throw error;
    throw new Error(
      error.message +
        "\nNo automatic fallback. Restore Bundled Frontend if needed. To download and build, run node install.mjs --from-source with the same --dir and --t3.",
      { cause: error },
    );
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error("muse-with-t3:", error.message);
    process.exitCode = 1;
  });
}
