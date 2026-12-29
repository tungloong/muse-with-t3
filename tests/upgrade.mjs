// CLI-only test. Supply two or more signed desktop bundles in upgrade order.
// No desktop process is started. The installer downloads the public artwork.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, cpSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { installation } from "../install.mjs";
import { macVersion, tagFor } from "../version.mjs";
import { desktopArchive, extract } from "../reuse/archive.mjs";

const apps = process.argv
  .slice(2)
  .map((path) => ({ path: resolve(path), tag: tagFor(macVersion(resolve(path))) }));
assert(
  apps.length >= 2 && new Set(apps.map((a) => a.tag)).size === apps.length,
  "Provide at least two different desktop versions.",
);
const scratch = mkdtempSync(join(tmpdir(), "muse-versions-"));
const home = join(scratch, "install");
const target = installation(home);
const args = ({ path, tag }) => ["--reuse-local", "--app", path, "--t3", tag];
function run(label, flags, expected = 0) {
  const start = performance.now();
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../install.mjs"), "--dir", home, ...flags],
    { encoding: "utf8" },
  );
  console.log(label, Math.round(performance.now() - start), "ms", status);
  assert.equal(status, expected, stderr);
  assert.doesNotMatch(stdout, /Fetching |Source build/);
  return stdout + stderr;
}
try {
  for (const [i, app] of apps.entries()) {
    const result = run(app.tag, args(app));
    assert.match(result, i ? /Frontend updated/ : /Frontend installed/);
    const live = target.status().live;
    assert(live.reuse);
    assert.equal(live.tag, app.tag);
    const { file, build } = desktopArchive(app.path, app.tag);
    let total = 0,
      code = 0;
    extract(file, undefined, build, (path, bytes) => {
      total++;
      if (path === "index.html") return;
      assert(bytes.equals(readFileSync(join(target.current, path))), path);
      if (/\.(m?js|css)$/.test(path)) code++;
    });
    console.log(app.tag, total, "original files,", code, "unaltered JS/CSS modules");
    if (i === 0)
      cpSync(target.current, join(scratch, "first"), {
        recursive: true,
        filter: (f) => !f.endsWith(".muse-with-t3.json"),
      });
    const wrong = apps[(i + 1) % apps.length].tag;
    assert.match(run("mismatch", args({ ...app, tag: wrong }), 1), /does not match/);
    assert.equal(target.status().live.digest, live.digest);
  }
  const latest = apps.at(-1);
  const before = target.status().live.digest;
  assert.match(run("repeat", args(latest)), /Already up to date/);
  assert.match(
    run("implicit source switch", ["--t3", "0.1.16-nightly.20261208.5927"], 1),
    /--from-source/,
  );
  assert.throws(
    () =>
      target.install(join(scratch, "first"), apps[0].tag, (from, to) => {
        if (to === target.current) throw new Error("interrupted switch");
        renameSync(from, to);
      }),
    /interrupted switch/,
  );
  assert.equal(target.status().live.digest, before);
  run("rollback", args(apps[0]));
  assert.equal(target.status().live.tag, apps[0].tag);
  run("restore", args(latest));
  assert.equal(target.status().live.digest, before);
  run("uninstall", ["--uninstall"]);
  assert(!existsSync(target.current));
  console.log("PASS");
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
