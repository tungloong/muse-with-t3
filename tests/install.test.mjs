import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizeManifest } from "../dev.mjs";
import {
  installation,
  prefersLocal,
  installMessage,
  projectInstallation,
  withInstallWorkspace,
} from "../install.mjs";
import { selectTag, tagFor } from "../version.mjs";

function setup(t) {
  const tmp = mkdtempSync(join(tmpdir(), "Muse install test "));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const home = join(tmp, "测试 current");
  const target = installation(home);
  function dist(id) {
    const folder = join(tmp, "build " + id);
    const files = [
      "epub-preview.html",
      "assets/app.js",
      "assets/app.css",
      "muse-logo.svg",
      "muse-header.webp",
      "muse-defaults/light/avatar.jpg",
      "muse-defaults/light/idle.mp4",
      "muse-defaults/dark/avatar.jpg",
      "muse-defaults/dark/idle.mp4",
    ];
    for (const file of files) {
      const path = join(folder, file);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, id);
    }
    writeFileSync(
      join(folder, "index.html"),
      '<link rel="stylesheet" href="/assets/app.css"><script type="module" src="/assets/app.js"></script>',
    );
    mkdirSync(join(folder, ".vite"), { recursive: true });
    writeFileSync(
      join(folder, ".vite/manifest.json"),
      JSON.stringify({
        "index.html": { file: "assets/app.js", dynamicImports: ["sidebar"] },
        "epub-preview.html": { file: "assets/app.js" },
        sidebar: { file: "assets/menu.js" },
        unusedWorker: { file: "assets/removed.js" },
      }),
    );
    writeFileSync(join(folder, "assets/menu.js"), "lazy");
    return folder;
  }
  const content = (path = target.current) => readFileSync(join(path, "assets/app.js"), "utf8");
  return { home, target, dist, content };
}

test("uses the exact version and never guesses between two installations", () => {
  assert.equal(selectTag(undefined, ["0.1.18", "0.1.18"]), "v0.1.18");
  assert.equal(selectTag("0.1.17", ["0.1.18"]), "v0.1.17");
  assert.equal(tagFor("0.1.16-nightly.20261208.5927"), "v0.1.16-nightly.20261208.5927");
  assert.equal(tagFor("v0.1.22-nightly.20270111.8001"), "v0.1.22-nightly.20270111.8001");
  assert.throws(() => selectTag(undefined, []), /--t3/);
  assert.throws(() => selectTag(undefined, ["0.1.18", "0.1.19-nightly.20261226.6833"]), /Multiple/);
  for (const version of [
    "main",
    "0.1.15",
    "0.1.16-nightly.20261208.5905",
    "v0.1.18/../other",
    "0.1.18; echo x",
    "0.1.18-beta",
    "",
    "https://example.com/",
  ])
    assert.throws(() => tagFor(version));
});

test("help, checks on invalid input and missing installations have no side effects", (t) => {
  const { home } = setup(t);
  for (const [args, status] of [
    [["--help"], 0],
    [["--uninstall"], 0],
    [["--test"], 1],
    [["--t3", "main"], 1],
    [["--rollback"], 1],
    [["--check", "--uninstall"], 1],
  ]) {
    const r = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "..", "install.mjs"), "--dir", home, ...args],
      { encoding: "utf8" },
    );
    assert.equal(r.status, status, r.stderr);
    assert(!existsSync(home));
  }
});

test("repeat install is idempotent and only the last revision is kept", (t) => {
  const { home, target, dist, content } = setup(t);
  const a = dist("a"),
    b = dist("b");
  assert.equal(target.install(a, "0.1.16"), "installed");
  assert.equal(target.install(a, "0.1.16"), "unchanged");
  target.install(b, "0.1.17");
  assert.equal(target.install(b, "0.1.17"), "unchanged");
  assert.equal(content(), "b");
  assert.equal(target.status().live.tag, "v0.1.17");
  target.install(dist("c"), "0.1.18");
  assert.equal(content(), "c");
  assert.deepEqual(readdirSync(home), ["current"]);
  target.uninstall();
  assert(!existsSync(home));
  assert.equal(content(a), "a");
  assert.equal(target.uninstall(), false);
});

test("worker key order does not reload the frontend but import order still matters", (t) => {
  const { target, dist } = setup(t);
  const build = dist("a");
  const path = join(build, ".vite/manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  const worker = { isWorker: true, imports: ["second", "first"], file: "assets/worker.js" };
  const tag = "0.1.19-nightly.20261226.6833";
  writeFileSync(path, JSON.stringify({ worker, ...manifest }));
  normalizeManifest(build);
  assert.equal(target.install(build, tag), "installed");
  const index = join(target.current, "index.html");
  const inode = statSync(index).ino;

  const reordered = {
    ...manifest,
    worker: { file: worker.file, imports: worker.imports, isWorker: true },
  };
  writeFileSync(path, JSON.stringify(reordered));
  normalizeManifest(build);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), reordered);
  assert.equal(target.install(build, tag), "unchanged");
  assert.equal(statSync(index).ino, inode);

  reordered.worker.imports.reverse();
  writeFileSync(path, JSON.stringify(reordered));
  normalizeManifest(build);
  assert.equal(target.install(build, tag), "updated");
  // Only generated output is normalized. Local edits must still fail verification.
  writeFileSync(join(target.current, ".vite/manifest.json"), JSON.stringify(reordered));
  assert.throws(() => target.install(build, tag), /Modified/);
});

test("only first installs ask users to enable the folder and trust the frontend", (t) => {
  const { target, dist, home } = setup(t);
  const a = dist("a");
  const first = installMessage(target.install(a, "0.1.16"), target.current);
  assert.match(first, /Use Custom Frontend/);
  assert.match(first, /Trust and Use/);
  const check = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "..", "install.mjs"), "--dir", home, "--check", "--t3", "0.1.17"],
    { encoding: "utf8" },
  );
  assert.match(check.stdout, /Save drafts before updating/);
  assert.equal(target.status().live.tag, "v0.1.16");
  const next = dist("b");
  const updated = installMessage(target.install(next, "0.1.17"), target.current);
  assert.match(updated, /reloads automatically/);
  const same = installMessage(target.install(next, "0.1.17"), target.current);
  assert.match(same, /Already up to date/);
  assert.doesNotMatch(same, /reloads automatically/);
  for (const message of [updated, same]) assert.doesNotMatch(message, /Use Custom Frontend|Trust/);
  for (const message of [first, updated, same]) {
    assert(message.includes(target.current));
    assert.match(message, /avatar above the thread list/);
  }
});

test("a failed restore leaves the old frontend and the recovery path intact", (t) => {
  const { home, target, dist, content } = setup(t);
  target.install(dist("a"), "0.1.16");
  const busy = join(target.current, "busy");
  function move(from, to) {
    if (to === target.current) {
      mkdirSync(target.current);
      writeFileSync(busy, "unrelated");
      throw new Error("switch blocked");
    }
    renameSync(from, to);
  }
  assert.throws(() => target.install(dist("b"), "0.1.17", move), /Restore interrupted.*stage-/);
  const lock = join(home, ".installing");
  const [stage] = readdirSync(lock);
  assert.throws(() => target.install(dist("c"), "0.1.18"), /interrupted/);
  assert.equal(content(join(lock, stage, "replaced")), "a");
  assert.equal(readFileSync(busy, "utf8"), "unrelated");
});

test("cleanup failures neither undo a switch nor hide the original error", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { home, target, dist, content } = setup(t);
  target.install(dist("a"), "0.1.16");
  const lock = join(home, ".installing");
  const note = join(lock, "unknown");
  function move(from, to) {
    writeFileSync(note, "keep");
    renameSync(from, to);
  }
  assert.equal(target.install(dist("b"), "0.1.17", move), "updated");
  assert.equal(content(), "b");
  assert.equal(readFileSync(note, "utf8"), "keep");
  assert.equal(warn.mock.calls[0].arguments[1], lock);
  rmSync(lock, { recursive: true });
  assert.throws(
    () =>
      target.install(dist("c"), "0.1.18", () => {
        writeFileSync(note, "keep");
        throw new Error("busy");
      }),
    /busy/,
  );
  assert.equal(content(), "b");
  assert.equal(readFileSync(note, "utf8"), "keep");
  assert.equal(warn.mock.callCount(), 2);
});

test("a failed update restores the active build after any failed rename", (t) => {
  const { home, target, dist, content } = setup(t);
  target.install(dist("a"), "0.1.16");
  target.install(dist("b"), "0.1.17");
  const update = dist("c");
  for (const failure of [1, 2]) {
    let count = 0;
    function move(from, to) {
      if (++count === failure) throw new Error("target busy");
      renameSync(from, to);
    }
    assert.throws(() => target.install(update, "0.1.18", move), /target busy/);
    assert.equal(content(), "b");
    assert.deepEqual(readdirSync(home), ["current"]);
  }
});

test("partial builds, damaged scripts and missing assets never replace the active frontend", (t) => {
  const { target, dist, content } = setup(t);
  target.install(dist("a"), "0.1.16");
  for (const file of [
    "index.html",
    "assets/app.js",
    "assets/app.css",
    "assets/menu.js",
    "muse-header.webp",
    "muse-defaults/dark/idle.mp4",
  ]) {
    const next = dist("partial");
    rmSync(join(next, file));
    assert.throws(() => target.install(next, "0.1.17"), /frontend|dependency/);
    assert.equal(content(), "a");
  }
  assert(!existsSync(join(target.current, "..", "previous")));
});

test("a manifest entry cannot replace a missing or empty EPUB preview page", (t) => {
  const { target, dist, content } = setup(t);
  target.install(dist("a"), "0.1.16");
  const next = dist("b");
  const preview = join(next, "epub-preview.html");
  rmSync(preview);
  assert.throws(() => target.install(next, "0.1.18"), /epub-preview\.html/);
  writeFileSync(preview, "");
  assert.throws(() => target.install(next, "0.1.18"), /epub-preview\.html/);
  assert.equal(content(), "a");
});

test("does not take over an unrelated directory, follow links or delete user files", (t) => {
  const { home, target, dist, content } = setup(t);
  const a = dist("a"),
    b = dist("b");
  mkdirSync(home);
  const other = join(home, "private.txt");
  writeFileSync(other, "unrelated");
  assert.throws(() => target.install(a, "0.1.16"), /unrelated/);
  assert.throws(() => target.uninstall(), /unrelated/);
  assert.equal(readFileSync(other, "utf8"), "unrelated");
  rmSync(other);
  mkdirSync(target.current);
  assert.throws(() => target.uninstall(), /Unmanaged/);
  rmSync(target.current, { recursive: true });
  symlinkSync(a, target.current, "junction");
  assert.throws(() => target.install(b, "0.1.17"), /real directory/);
  assert.equal(content(a), "a");
  rmSync(target.current);
  target.install(a, "0.1.16");
  const mixed = join(target.current, "notes.txt");
  writeFileSync(mixed, "do not overwrite");
  assert.throws(() => target.uninstall(), /Modified/);
  assert.throws(() => target.install(b, "0.1.17"), /Modified/);
  assert.equal(readFileSync(mixed, "utf8"), "do not overwrite");
});

test("refuses a link inside a build and an unfinished transaction", (t) => {
  const { target, dist, home, content } = setup(t);
  const a = dist("a"),
    b = dist("b");
  target.install(a, "0.1.16");
  symlinkSync(a, join(b, "linked"), "junction");
  assert.throws(() => target.install(b, "0.1.17"), /link/);
  mkdirSync(join(home, ".installing"));
  assert.throws(() => target.uninstall(), /interrupted/);
  assert.equal(content(), "a");
});

test("the default target is the checkout dist regardless of working directory", () => {
  assert.equal(projectInstallation().current, join(import.meta.dirname, "..", "dist"));
});

test("project installs keep the watched path stable and leave source and build caches alone", (t) => {
  const { home, dist, content } = setup(t);
  const target = projectInstallation(home);
  const cache = join(home, ".local", "build");
  mkdirSync(cache, { recursive: true });
  const note = join(home, "README.md");
  writeFileSync(note, "source");
  const first = dist("a");
  target.install(first, "0.1.16");
  assert.equal(target.install(first, "0.1.16"), "unchanged");
  assert.equal(content(join(home, "dist")), "a");
  target.install(dist("b"), "0.1.17");
  assert.deepEqual(readdirSync(join(home, ".local/install")), []);
  assert.equal(content(target.current), "b");
  assert.equal(target.uninstall(), true);
  assert(!existsSync(target.current));
  assert(existsSync(cache));
  assert.equal(readFileSync(note, "utf8"), "source");
});

test("project install protects unrelated dist files and linked state directories", (t) => {
  const { home, dist } = setup(t);
  const target = projectInstallation(home);
  const build = dist("a");
  mkdirSync(target.current, { recursive: true });
  const file = join(target.current, "notes");
  writeFileSync(file, "keep");
  assert.throws(() => target.install(build, "0.1.16"), /Unmanaged/);
  assert.throws(() => target.uninstall(), /Unmanaged/);
  assert.equal(readFileSync(file, "utf8"), "keep");
  const other = join(home, "other");
  mkdirSync(other);
  const linked = join(home, ".local");
  renameSync(linked, join(home, "saved"));
  symlinkSync(other, linked, "junction");
  assert.throws(() => target.install(build, "0.1.16"), /real directory/);
  assert.deepEqual(readdirSync(other), []);
});

test("install cleanup preserves developer builds, downloads and local assets", async (t) => {
  const { home, dist, content } = setup(t);
  const target = projectInstallation(home);
  const local = join(home, ".local");
  const keep = [
    "dev/tag/a",
    "build/tag/b",
    "muse-defaults/dark/idle.mp4",
    "v0.1.16.tar.gz",
    "build-other/note",
  ];
  for (const file of keep) {
    const path = join(local, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "keep");
  }
  const install = async (id) => {
    let tmp;
    const changed = await withInstallWorkspace(local, async (workspace) => {
      tmp = workspace;
      const output = join(workspace, "dist");
      renameSync(dist(id), output);
      mkdirSync(join(workspace, "node_modules"));
      writeFileSync(join(workspace, "source.tar.gz"), "source");
      return target.install(output, "0.1.18");
    });
    assert(!existsSync(tmp));
    return changed;
  };
  assert.equal(await install("a"), "installed");
  assert(!existsSync(join(local, "install/previous")));
  assert.equal(await install("b"), "updated");
  assert.equal(await install("b"), "unchanged");
  assert.equal(content(target.current), "b");
  assert.deepEqual(readdirSync(join(local, "install")), []);
  for (const file of keep) assert.equal(readFileSync(join(local, file), "utf8"), "keep");
});

test("overlapping installs and failed builds only dispose of their own workspace", async (t) => {
  const { home, target, dist, content } = setup(t);
  target.install(dist("a"), "0.1.16");
  const local = join(home, "..", ".local");
  await withInstallWorkspace(local, async (first) => {
    const active = join(first, "working");
    writeFileSync(active, "busy");
    let failed;
    await assert.rejects(
      withInstallWorkspace(local, async (second) => {
        failed = second;
        assert.notEqual(first, second);
        target.install(second, "0.1.17");
      }),
      /Missing frontend/,
    );
    assert(!existsSync(failed));
    assert.equal(readFileSync(active, "utf8"), "busy");
    assert.equal(content(), "a");
  });
  assert.deepEqual(readdirSync(local), []);
  assert.equal(content(), "a");
});

test("upgrades retire verified legacy copies without removing unrelated files", (t) => {
  const { home, target, dist, content } = setup(t);
  const legacy = join(home, "previous");
  const a = dist("a"),
    b = dist("b");
  target.install(a, "0.1.16");
  renameSync(target.current, legacy);
  assert.throws(() => target.install(b, "0.1.17"), /No active/);
  renameSync(legacy, target.current);
  // Simulate an older installer leaving a complete second build.
  cpSync(target.current, legacy, { recursive: true });
  const note = join(legacy, "notes");
  writeFileSync(note, "keep");
  const check = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "..", "install.mjs"), "--dir", home, "--check", "--t3", "0.1.17"],
    { encoding: "utf8" },
  );
  assert.equal(check.status, 1);
  assert.match(check.stderr, /Modified.*previous/);
  assert.throws(() => target.status(), /Modified/);
  assert.throws(() => target.uninstall(), /Modified/);
  assert.throws(() => target.install(b, "0.1.17"), /Modified/);
  assert.equal(content(), "a");
  assert.equal(readFileSync(note, "utf8"), "keep");
  rmSync(note);
  assert.throws(
    () =>
      target.install(b, "0.1.17", (from, to) => {
        if (to === target.current) throw new Error("busy");
        renameSync(from, to);
      }),
    /busy/,
  );
  assert.equal(content(), "a");
  assert.equal(content(legacy), "a");
  target.install(b, "0.1.17");
  assert.equal(content(), "b");
  assert.deepEqual(readdirSync(home), ["current"]);
});

test("source and local installations share ownership, checks and rollback", (t) => {
  const { target, home, dist, content } = setup(t);
  const source = dist("source");
  const local = dist("local");
  rmSync(join(local, "muse-header.webp"));
  writeFileSync(join(local, "muse-header.jpg"), "jpeg");
  mkdirSync(join(local, "muse"));
  for (const name of ["desktop.js", "core.js", "canvas.js", "entry.css"]) {
    writeFileSync(join(local, "muse", name), "module");
  }
  const version = "0.1.19-nightly.20261228.6952";
  target.install(source, "0.1.18");
  assert.throws(() => target.install(local, version), /entry point/);
  assert.equal(content(), "source");
  writeFileSync(join(local, "index.html"), '<script type="module" src="/muse/desktop.js"></script>', {
    flag: "a",
  });
  assert.equal(target.install(local, version), "updated");
  assert.equal(target.status().live.reuse, true);
  assert.equal(target.install(local, version), "unchanged");
  const cli = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, "../install.mjs"),
      "--dir",
      home,
      "--t3",
      "0.1.16-nightly.20261208.5927",
      "--check",
    ],
    { encoding: "utf8" },
  );
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /--from-source/);
  assert.doesNotMatch(cli.stdout, /Fetching|Source build/);
  for (const tag of ["0.1.16", "0.1.17", version]) {
    const fromSource = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../install.mjs"),
        "--dir",
        home,
        "--t3",
        tag,
        "--from-source",
        "--check",
      ],
      { encoding: "utf8" },
    );
    assert.match(fromSource.stdout, /Source build/);
    assert.doesNotMatch(fromSource.stdout, /Checking local|Reusing local/);
  }
  const missingBindings = dist("missing-bindings");
  rmSync(join(missingBindings, "muse-header.webp"));
  writeFileSync(join(missingBindings, "muse-header.jpg"), "jpeg");
  mkdirSync(join(missingBindings, "muse"));
  for (const name of ["core.js", "canvas.js", "entry.css"]) {
    writeFileSync(join(missingBindings, "muse", name), "module");
  }
  writeFileSync(join(missingBindings, "muse/desktop.js"), 'import * as t3 from "./bindings.js";');
  writeFileSync(
    join(missingBindings, "index.html"),
    '<script type="module" src="/muse/desktop.js"></script>',
    { flag: "a" },
  );
  assert.throws(() => target.install(missingBindings, version), /muse\/bindings\.js/);
  assert.equal(content(), "local");
  rmSync(join(local, "muse/core.js"));
  assert.throws(() => target.install(local, version), /Missing extension/);
  assert.equal(content(), "local");
  assert.throws(
    () =>
      target.install(source, version, (from, to) => {
        if (to === target.current) throw new Error("switch failed");
        renameSync(from, to);
      }),
    /switch failed/,
  );
  assert.equal(target.status().live.reuse, true);
  assert.equal(target.install(source, version), "updated");
  assert.equal(target.status().live.reuse, false);
  assert.equal(target.uninstall(), true);
});

test("macOS arm64 defaults to local reuse from 0.1.16 onward without an upper cap", () => {
  for (const tag of [
    "v0.1.16",
    "v0.1.17-nightly.20261220.6100",
    "v0.1.17",
    "v0.1.18-nightly.20261225.6774",
    "v0.1.18",
    "v0.1.19-nightly.20261226.6833",
    "v0.1.19-nightly.20261228.6911",
    "v0.1.19-nightly.20261228.6924",
    "v0.1.19-nightly.20261228.6952",
    "v0.1.19-nightly.20261229.7000",
    "v0.1.19",
    "v0.1.20-nightly.20270110.8000",
    "v0.1.100",
    "v0.2.0-nightly.20270201.9000",
    "v0.2.0",
    "v1.0.0-nightly.20280101.1",
    "v1.0.0",
  ]) {
    assert.equal(prefersLocal(tag, "darwin", "arm64"), true, tag);
  }
  for (const [other, platform, arch] of [
    ["v0.1.16-nightly.20261208.5927", "darwin", "arm64"],
    ["v0.1.16", "win32", "arm64"],
    ["v0.1.16", "linux", "arm64"],
    ["v0.1.16", "darwin", "x64"],
    ["v0.1.17", "win32", "arm64"],
    ["v0.1.17", "linux", "arm64"],
    ["v0.1.17", "darwin", "x64"],
    ["v0.1.18", "win32", "arm64"],
    ["v0.1.18", "linux", "arm64"],
    ["v0.1.18", "darwin", "x64"],
    ["v0.1.19-nightly.20261228.6952", "win32", "arm64"],
    ["v0.1.19-nightly.20261228.6952", "linux", "arm64"],
    ["v0.1.19-nightly.20261228.6952", "darwin", "x64"],
    ["v0.2.0", "darwin", "x64"],
    ["v0.2.0", "linux", "x64"],
  ]) {
    assert.equal(prefersLocal(other, platform, arch), false, `${other} ${platform} ${arch}`);
  }
});
