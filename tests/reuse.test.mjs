import { clientContract, declarations, resolveExports } from "../reuse/contracts.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { desktopArchive, extract, minimumLocalVersion, supportsLocal } from "../reuse/archive.mjs";
import { stamp } from "../reuse/generate.mjs";
import { overlay } from "../reuse/overlay.js";

const hash = (b) => createHash("sha256").update(b).digest("hex");
const sampleBuild = {
  tag: "v0.2.0-nightly.20270201.9001",
  commit: "1be7e267b443",
};
function fixture(t, buildInfo = sampleBuild) {
  const root = mkdtempSync(join(tmpdir(), "muse-asar-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const asar = join(root, "app.asar");
  const dest = join(root, "out");
  const packed = [];
  function file(data, unpacked = false) {
    const item = { size: data.length, integrity: { algorithm: "SHA256", hash: hash(data) } };
    if (unpacked) return { ...item, unpacked };
    item.offset = String(packed.join("").length);
    packed.push(data);
    return item;
  }
  const version = buildInfo.tag.slice(1);
  const pkg = file(
    JSON.stringify({
      name: "t3code",
      version,
      buildVersion: version,
      t3codeCommitHash: buildInfo.commit,
    }),
  );
  const tree = {
    "index.html": file("entry"),
    "lib.js": file("export {}"),
    "worker.wasm": file("raw", true),
  };
  const dir = join(asar + ".unpacked", "apps/server/dist/client");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "worker.wasm"), "raw");
  function write() {
    const files = ["apps", "server", "dist", "client"].reduceRight(
      (files, key) => ({ [key]: { files } }),
      tree,
    );
    const raw = Buffer.from(JSON.stringify({ files: { "package.json": pkg, ...files } }));
    const h = Buffer.alloc(16);
    [4, raw.length + 8, raw.length + 4, raw.length].forEach((n, i) => h.writeUInt32LE(n, i * 4));
    writeFileSync(asar, Buffer.concat([h, raw, Buffer.from(packed.join(""))]));
    return { ...buildInfo, header: hash(raw) };
  }
  return { tree, dir, dest, asar, file, write };
}
test("copies packed + unpacked bytes and checks tag, commit and header", (t) => {
  const { dest, asar, write } = fixture(t);
  const build = write();
  for (const bad of [{ header: "" }, { tag: "v0.1.18" }, { commit: "different" }])
    assert.throws(() => extract(asar, dest, { ...build, ...bad }), /damaged/);
  assert.throws(() => extract(asar, dest), /damaged/);
  assert(!existsSync(dest));
  extract(asar, dest, build);
  assert.equal(readFileSync(join(dest, "worker.wasm"), "utf8"), "raw");
  assert.equal(readFileSync(join(dest, "lib.js"), "utf8"), "export {}");
});
for (const [label, mutate] of Object.entries({
  traversal: ({ tree }) => (tree["../bad"] = tree["lib.js"]),
  link: ({ tree }) => (tree.link = { link: "lib.js" }),
  bounds: ({ tree }) => (tree["lib.js"].offset = "888888888888"),
  checksum: ({ tree }) => (tree["lib.js"].integrity.hash = ""),
  truncated: ({ dir }) => writeFileSync(join(dir, "worker.wasm"), "x"),
  symlink: ({ dir }) => {
    const path = join(dir, "worker.wasm");
    rmSync(path);
    symlinkSync("/dev/null", path);
  },
}))
  test("rejects " + label, (t) => {
    const f = fixture(t);
    mutate(f);
    assert.throws(() => extract(f.asar, f.dest, f.write()), /damaged/);
    assert(!existsSync(join(f.dest, "../bad")));
  });
test("refuses conflicting options and unsupported desktops before fetching anything", (t) => {
  const { dest } = fixture(t);
  for (const args of [
    ["--reuse-local", "--from-source"],
    ["--from-source", "--app", "/Applications/T3 Code.app"],
    ["--app", "relative.app"],
    ["--uninstall", "--app", "/Applications/T3 Code.app"],
    ["--reuse-local", "--uninstall"],
    ["--reuse-local", "--t3", "0.1.17"],
    ["--reuse-local", "--t3", "0.1.18-nightly.20261225.6774"],
    ["--reuse-local", "--t3", "0.1.18", "--app", "/Applications/Unknown.app"],
    ["--app", "/Applications/Unknown.app", "--t3", "0.1.19"],
  ]) {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../install.mjs"), "--dir", dest, ...args],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert(!result.stdout.includes("Fetching"));
    assert(!existsSync(dest));
  }
  const belowMin = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, "../install.mjs"),
      "--dir",
      dest,
      "--reuse-local",
      "--t3",
      "0.1.17",
      "--check",
    ],
    { encoding: "utf8" },
  );
  assert.equal(belowMin.status, 1);
  assert.match(belowMin.stderr, /--from-source/);
  assert(!belowMin.stdout.includes("Fetching"));
  assert(!existsSync(dest));
  if (process.platform === "darwin" && process.arch === "arm64") {
    const futureMissing = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../install.mjs"),
        "--dir",
        dest,
        "--t3",
        "0.9.0-nightly.20270601.9999",
        "--check",
      ],
      { encoding: "utf8" },
    );
    assert.equal(futureMissing.status, 1);
    assert.match(futureMissing.stdout, /Checking local macOS arm64 client/);
    assert.match(futureMissing.stderr, /--from-source/);
    assert(!futureMissing.stdout.includes("Source build"));
    assert(!existsSync(dest));
  }
});

test("minimum version gate allows 0.1.18+ and blocks older bundles before touching disk", () => {
  assert.equal(minimumLocalVersion, "0.1.18");
  assert.equal(supportsLocal("v0.1.17", "darwin", "arm64"), false);
  assert.equal(supportsLocal("v0.1.18-nightly.20261225.6774", "darwin", "arm64"), false);
  assert.equal(supportsLocal("v0.1.18", "darwin", "arm64"), true);
  assert.equal(supportsLocal("v0.2.0", "darwin", "arm64"), true);
  assert.throws(
    () => desktopArchive("/Applications/Nonexistent.app", "v0.1.17"),
    /local reuse requires macOS arm64 T3 Code 0\.1\.18 or later/,
  );
  assert.throws(
    () => desktopArchive("/Applications/Nonexistent.app", "v0.1.18-nightly.20261225.6774"),
    /local reuse requires macOS arm64 T3 Code 0\.1\.18 or later/,
  );
});

test("future version with missing internal interfaces is rejected before writing dist", (t) => {
  const f = fixture(t, { tag: "v0.3.0", commit: "abcdef012345" });
  f.tree["index.html"] = f.file(
    '<script type="module" crossorigin src="/assets/index-12345678.js"></script>',
  );
  f.tree.assets = {
    files: {
      "main-abcdefgh.js": f.file(
        "__TSR_ROUTER__ sidebar-content sidebar-group sidebar-thread-search-results /_chat buildRouteTree setRoutes x.getPreviewConfig(a,b,c)",
      ),
    },
  };
  const build = f.write();
  const probe = clientContract();
  const commit = extract(f.asar, undefined, build, probe.collect);
  assert.equal(commit, "abcdef012345");
  assert.throws(() => probe.resolve(), /Missing T3 client module/);
  assert(!existsSync(f.dest));
});
test("precompiled overlay matches the editable source", () => {
  const js = readFileSync(join(import.meta.dirname, "../reuse/overlay.js"), "utf8");
  assert(js.includes("Overlay SHA-256 " + stamp), "Regenerate with node reuse/generate.mjs");
  assert(js.includes("const headerURL = useHeaderURL()"));
  assert(!js.includes("muse-header.webp"));
});
test("permission, hydration, environment and profile gates precede preview creation", () => {
  const profile = { id: "work", kind: "persistent" };
  let choice = null,
    granted = true,
    hydrated = true,
    chosen;
  function create(init) {
    let state = init();
    return Object.assign((selector = (x) => x) => selector(state), { getState: () => state });
  }
  const identity = (x) => x;
  const env = {
    React: {
      createElement: (type, props, ...children) =>
        typeof type === "function" && type.name === "BoundBrowser"
          ? type()
          : { type, props, children },
    },
    create,
    Schema: { NullOr: identity, Struct: identity, Literals: identity },
    toggleVariants: identity,
    useAtomValue: () => "here",
    useClientSettingsHydrated: () => hydrated,
    useEnvironmentScope: () => granted,
    useBrowserDefaults: () => ({ profiles: [profile], profileId: "work" }),
    isElectron: true,
    useLocalStorage: (key, d) =>
      key.includes("profile") ? [choice, (x) => (chosen = x)] : [d, () => {}],
    useLocale: () => "zh",
    useEnvironmentScopeDenied: () => !granted,
    useEffect: (fn) => fn(),
  };
  const { MuseBrowserHost: host, MuseWorkspace: workspace } = overlay(env);
  assert.equal(host(), null);
  assert.equal(chosen, undefined);
  workspace();
  assert.deepEqual(chosen, { environmentId: "here", profileId: "work" });
  choice = chosen;
  assert.equal(host().props.profileId, "work");
  granted = false;
  assert.equal(host(), null);
  assert.match(JSON.stringify(workspace()), /浏览器预览权限/);
  granted = true;
  hydrated = false;
  assert.equal(host(), null);
  hydrated = true;
  for (const bad of [{ profileId: "missing" }, { environmentId: "other" }]) {
    choice = { ...chosen, ...bad };
    assert.equal(host(), null);
    assert.match(JSON.stringify(workspace()), /原来的浏览器配置/);
  }
  choice = chosen;
  profile.kind = "incognito";
  assert.equal(host(), null);
});

test("renamed identifiers and aliases resolve without relying on minified names", () => {
  const source = 'function use(a){return allow(a,"preview:operate")}export{use as before}';
  const same = 'function zz(b){return fn(b,"preview:operate")}export{zz as after}';
  const { shape } = declarations(source);
  const contract = { grant: [shape("use").hash] };
  assert.deepEqual(resolveExports(same, contract), { grant: "after" });
  assert.throws(
    () => resolveExports(same.replace("preview:operate", "settings:write"), contract),
    /0 matches/,
  );
  assert.throws(() => resolveExports(same.replace("fn(b", "!fn(b"), contract), /0 matches/);
  assert.throws(
    () => resolveExports(same.replace("as after", "as after,zz as duplicate"), contract),
    /2 matches/,
  );
});

test("identical wrappers must lead to the intended permission check", () => {
  const source =
    'function check(s){return s.permissions.includes("preview:operate")}function yes(v){return check(v)}function no(v){return deny(v)}export{yes,no}';
  const { shape } = declarations(source);
  const contract = { access: [shape("yes").hash, [[2], shape("check").hash]] };
  assert.deepEqual(resolveExports(source, contract), { access: "yes" });
  assert.throws(
    () => resolveExports(source.replace("permissions", "anything"), contract),
    /0 matches/,
  );
  assert.throws(() => resolveExports(source.replace("deny(v)", "check(v)"), contract), /2 matches/);
});

test("a stale, ambiguous or incompatible entry is refused before assembly", () => {
  const c = clientContract();
  assert.throws(() => c.resolve(), /entry point/);
  c.collect(
    "index.html",
    Buffer.from('<script type="module" crossorigin src="/assets/index-12345678.js"></script>'),
  );
  c.collect("assets/main-abcdefgh.js", Buffer.from("unrelated"));
  assert.throws(() => c.resolve(), /Missing T3/);
  assert.throws(() => c.collect("assets/main-00000000.js", Buffer.from("duplicate")), /Ambiguous/);
});

test("adapter contracts cover every binding and preserve the literal preview scope", () => {
  const contracts = JSON.parse(
    readFileSync(new URL("../reuse/contracts.json", import.meta.url), "utf8"),
  );
  const code = readFileSync(new URL("../reuse/desktop.js", import.meta.url), "utf8");
  const uses = new Set([...code.matchAll(/\bt3\.(\w+)/g)].map((m) => m[1]));
  const all = Object.values(contracts).flatMap((x) => Object.keys(x));
  assert.equal(all.length, 46);
  assert.deepEqual(uses, new Set(all));
  const expected = contracts.ownerWindow.AuthPreviewOperateScope;
  assert.deepEqual(resolveExports("var k=`preview:operate`;export{k}", { scope: expected }), {
    scope: "k",
  });
  assert.throws(
    () => resolveExports("var k=`settings:write`;export{k}", { scope: expected }),
    /0 matches/,
  );
});
