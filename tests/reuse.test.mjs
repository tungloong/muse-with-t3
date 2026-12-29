import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { desktopArchive, extract, minimumLocalVersion, supportsLocal } from "../reuse/archive.mjs";
import { createCore } from "../reuse/core.js";
import {
  attachRouter,
  createAccessController,
  createStore,
  hasPreviewOperateScope,
  parseProfileBinding,
  resolveBrowserDefaults,
} from "../reuse/desktop.js";
import { stamp } from "../reuse/generate.mjs";
import { inspectClient } from "../reuse/install.mjs";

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
    ["--reuse-local", "--t3", "0.1.16-nightly.20261208.5927"],
    ["--reuse-local", "--t3", "0.1.16", "--app", "/Applications/Unknown.app"],
    ["--reuse-local", "--t3", "0.1.17", "--app", "/Applications/Unknown.app"],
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
      "0.1.16-nightly.20261208.5927",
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

test("minimum version gate allows 0.1.16+ and blocks older bundles before touching disk", () => {
  assert.equal(minimumLocalVersion, "0.1.16");
  assert.equal(supportsLocal("v0.1.16-nightly.20261208.5927", "darwin", "arm64"), false);
  assert.equal(supportsLocal("v0.1.16", "darwin", "arm64"), true);
  assert.equal(supportsLocal("v0.1.17", "darwin", "arm64"), true);
  assert.equal(supportsLocal("v0.1.18-nightly.20261225.6774", "darwin", "arm64"), true);
  assert.equal(supportsLocal("v0.1.18", "darwin", "arm64"), true);
  assert.equal(supportsLocal("v0.2.0", "darwin", "arm64"), true);
  assert.throws(
    () => desktopArchive("/Applications/Nonexistent.app", "v0.1.16-nightly.20261208.5927"),
    /local reuse requires macOS arm64 T3 Code 0\.1\.16 or later/,
  );
});

test("runtime prerequisite check accepts valid bundles and rejects missing hooks before writing dist", (t) => {
  const f = fixture(t, { tag: "v0.3.0", commit: "abcdef012345" });
  const entry = '<script type="module" crossorigin src="/assets/index-12345678.js"></script>';
  f.tree["index.html"] = f.file(entry);
  f.tree[".vite"] = {
    files: {
      "manifest.json": f.file(
        JSON.stringify({
          "index.html": { file: "assets/index-12345678.js" },
          "epub-preview.html": { file: "assets/epub-12345678.js" },
        }),
      ),
    },
  };
  f.tree.assets = {
    files: {
      "index-12345678.js": f.file("import('./chunk-a.js')"),
      "chunk-a.js": f.file("__TSR_ROUTER__ buildRouteTree setRoutes /_chat sidebar-content sidebar-group"),
    },
  };
  const missingPreview = inspectClient();
  const commit = extract(f.asar, undefined, f.write(), missingPreview.collect);
  assert.equal(commit, "abcdef012345");
  assert.throws(() => missingPreview.resolve(), /Missing T3 runtime hook: getPreviewConfig/);
  assert(!existsSync(f.dest));

  f.tree.assets.files["chunk-b.js"] = f.file("desktopBridge.preview.getPreviewConfig(a,b,c)");
  const valid = inspectClient();
  extract(f.asar, undefined, f.write(), valid.collect);
  assert.deepEqual(valid.resolve(), { anchor: entry });

  const alreadyPatched = inspectClient();
  alreadyPatched.collect("index.html", Buffer.from(entry + '<script src="/muse/desktop.js"></script>'));
  assert.throws(() => alreadyPatched.resolve(), /entry point/);
});

test("generated pure-logic core module matches the editable TypeScript source", () => {
  const js = readFileSync(join(import.meta.dirname, "../reuse/core.js"), "utf8");
  assert(js.includes("Core SHA-256 " + stamp), "Regenerate with node reuse/generate.mjs");
  const core = createCore({
    create: createStore,
    randomUUID: () => "id",
    useLocale: () => "zh-CN",
  });
  assert.equal(core.useMuseMessages().museLayout, "Muse 布局");
});

test("preview:operate scope check matches T3 session rules without weakening authorization", () => {
  assert.equal(hasPreviewOperateScope(null), false);
  assert.equal(hasPreviewOperateScope({ authenticated: false, permissions: ["preview:operate"] }), false);
  assert.equal(hasPreviewOperateScope({ authenticated: true, permissions: ["preview:operate"] }), true);
  assert.equal(hasPreviewOperateScope({ authenticated: true, permissions: ["orchestration:operate"] }), false);
  assert.equal(hasPreviewOperateScope({ authenticated: true, scopes: ["preview:operate"] }), true);
  assert.equal(hasPreviewOperateScope({ authenticated: true, scopes: ["orchestration:operate"] }), true);
  assert.equal(
    hasPreviewOperateScope({
      authenticated: true,
      scopes: ["orchestration:operate"],
      auth: { serverUpdateScope: "environment:maintain" },
    }),
    false,
  );
  assert.equal(hasPreviewOperateScope({ authenticated: true, scopes: ["orchestration:read"] }), false);
});

test("browser defaults and profile binding parser preserve persistent isolation rules", () => {
  const base = resolveBrowserDefaults(null);
  assert.equal(base.profileId, "default");
  assert.deepEqual(
    base.profiles.map((p) => [p.id, p.kind]),
    [
      ["default", "persistent"],
      ["incognito", "incognito"],
    ],
  );
  const custom = resolveBrowserDefaults({
    browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
    browserDefaultProfileId: "work",
  });
  assert.equal(custom.profileId, "work");
  assert.equal(
    resolveBrowserDefaults({ browserDefaultProfileId: "incognito" }).profileId,
    "default",
  );
  assert.deepEqual(
    parseProfileBinding(JSON.stringify({ environmentId: "env-1", profileId: "work" })),
    { environmentId: "env-1", profileId: "work" },
  );
  for (const bad of [
    null,
    "",
    "{",
    JSON.stringify({ environmentId: "", profileId: "work" }),
    JSON.stringify({ environmentId: " env-1", profileId: "work" }),
    JSON.stringify({ environmentId: "env-1", profileId: "bad\nctrl" }),
    JSON.stringify({ environmentId: "env-1", profileId: "x".repeat(65) }),
    JSON.stringify(["env-1", "work"]),
  ]) {
    assert.equal(parseProfileBinding(bad), null, String(bad));
  }
});

test("access controller enforces hydration, environment, permission, token refresh and profile gates", async () => {
  const core = createCore({ create: createStore, randomUUID: () => "id", useLocale: () => "en" });
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };

  let enabled = true;
  let hostEnvId = "env-here";
  let serverEnvId = "env-here";
  let token = "tok-1";
  let sessionBody = { authenticated: true, permissions: ["preview:operate"] };
  let requireFreshToken = false;
  let settings = {
    browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
    browserDefaultProfileId: "work",
  };

  const bridge = {
    getLocalEnvironmentEnabled: () => enabled,
    getLocalEnvironmentBootstraps: () => [
      { id: "primary", httpBaseUrl: "http://127.0.0.1:9999", runningDistro: null },
    ],
    getHostEnvironmentId: async () => hostEnvId,
    getLocalEnvironmentBearerToken: async (rejected) => {
      if (rejected === "tok-1") {
        token = "tok-2";
      }
      return token;
    },
    getClientSettings: async () => settings,
    preview: { sharesLoopback: async () => true },
  };
  const fetchImpl = async (url, init) => {
    if (url.endsWith("/.well-known/t3/environment")) {
      return { ok: true, status: 200, json: async () => ({ environmentId: serverEnvId }) };
    }
    if (url.endsWith("/api/auth/session")) {
      if (requireFreshToken && init?.headers?.Authorization !== "Bearer tok-2") {
        return { ok: false, status: 401, json: async () => null };
      }
      return { ok: true, status: 200, json: async () => sessionBody };
    }
    return { ok: false, status: 404, json: async () => null };
  };

  const ctrl = createAccessController({ bridge, fetchImpl, storage, profileFor: core.profileFor });
  // Before hydration, nothing is ready or bound.
  assert.equal(ctrl.snapshot().ready, false);
  assert.equal(ctrl.snapshot().profile, undefined);

  // Hydrate with 401 token rotation recovery.
  requireFreshToken = true;
  await ctrl.refresh();
  assert.equal(ctrl.snapshot().ready, true);
  assert.equal(ctrl.snapshot().tunnel, false);
  // Still unbound until user explicitly visits /muse (opt-in only on visit).
  assert.equal(ctrl.snapshot().profile, undefined);
  assert.equal(storage.getItem("muse-with-t3:profile:v1"), null);

  // Opt-in binds persistent default profile "work".
  ctrl.optInIfUnbound();
  assert.equal(ctrl.snapshot().profile?.id, "work");
  assert.deepEqual(JSON.parse(storage.getItem("muse-with-t3:profile:v1")), {
    environmentId: "env-here",
    profileId: "work",
  });

  // Changing default profile later must NOT silently switch the remembered binding.
  settings = {
    browserProfiles: [
      { id: "work", name: "Work", kind: "persistent" },
      { id: "other", name: "Other", kind: "persistent" },
    ],
    browserDefaultProfileId: "other",
  };
  await ctrl.refresh();
  assert.equal(ctrl.snapshot().profile?.id, "work");
  assert.equal(ctrl.snapshot().defaultProfile?.id, "other");

  // Removing the remembered profile blocks mounting until explicit chooseDefault().
  settings = {
    browserProfiles: [{ id: "other", name: "Other", kind: "persistent" }],
    browserDefaultProfileId: "other",
  };
  await ctrl.refresh();
  assert.equal(ctrl.snapshot().profile, undefined);
  ctrl.chooseDefault();
  assert.equal(ctrl.snapshot().profile?.id, "other");

  // Revoking preview:operate marks denied and clears active profile.
  sessionBody = { authenticated: true, permissions: ["orchestration:read"] };
  await ctrl.refresh();
  assert.equal(ctrl.snapshot().denied, true);
  assert.equal(ctrl.snapshot().profile, undefined);

  // Host vs server environmentId mismatch fails closed.
  sessionBody = { authenticated: true, permissions: ["preview:operate"] };
  serverEnvId = "env-different";
  await ctrl.refresh();
  assert.equal(ctrl.snapshot().ready, false);
  assert.equal(ctrl.snapshot().profile, undefined);

  // Local environment disabled fails closed cleanly.
  serverEnvId = "env-here";
  enabled = false;
  await ctrl.refresh();
  assert.equal(ctrl.snapshot().hydrated, true);
  assert.equal(ctrl.snapshot().environmentId, null);
  assert.equal(ctrl.snapshot().profile, undefined);
  ctrl.dispose();
});

test("attachRouter registers /_chat/muse without React and rolls back on incompatible routers", () => {
  class Route {
    constructor(options) {
      this.options = options;
      this.children = [];
    }
  }
  const parent = new Route({ path: "_chat" });
  let listener;
  const router = {
    routesById: { "/_chat": parent },
    routesByPath: {},
    state: { matches: [{ pathname: "/" }] },
    buildRouteTree() {
      const routesById = { "/_chat": parent };
      const routesByPath = {};
      for (const child of parent.children) {
        routesById["/_chat/" + child.options.path] = child;
        routesByPath["/" + child.options.path] = child;
      }
      return { routesById, routesByPath };
    },
    setRoutes(tree) {
      this.routesById = tree.routesById;
      this.routesByPath = tree.routesByPath;
    },
    subscribe(_event, fn) {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    navigate() {},
  };
  const states = [];
  const handle = attachRouter(router, { onRouteChange: (active) => states.push(active) });
  assert(handle);
  assert.equal(router.routesById["/_chat/muse"].options.component(), null);
  assert.equal(handle.isActive(), false);
  router.state.matches = [{ pathname: "/muse" }];
  listener();
  assert.deepEqual(states, [true]);
  assert.equal(attachRouter(router), null);

  const brokenParent = new Route({ path: "_chat" });
  const broken = {
    routesById: { "/_chat": brokenParent },
    routesByPath: {},
    buildRouteTree: () => ({ routesById: { "/_chat": brokenParent }, routesByPath: {} }),
    setRoutes(tree) {
      this.routesById = tree.routesById;
      this.routesByPath = tree.routesByPath;
    },
  };
  assert.throws(() => attachRouter(broken), /Incompatible router/);
  assert.equal(brokenParent.children.length, 0);
});

test("standalone header and header-icon radio rules match native T3 layout without dual checkmarks", () => {
  const css = readFileSync(join(import.meta.dirname, "../reuse/entry.css"), "utf8");
  const headerBlock = css.match(/\.mwt-header\s*\{[^}]*\}/)?.[0] ?? "";
  assert(!/border-bottom\s*:/.test(headerBlock), "header must not add an extra bottom border");
  assert(
    headerBlock.includes("padding-inline-end: var(--workspace-controls-right"),
    "header right padding must follow --workspace-controls-right directly",
  );
  assert(
    !headerBlock.includes("var(--workspace-gutter-end") || !headerBlock.includes("+ var(--workspace-controls-right"),
    "header right padding must not add --workspace-gutter-end and --workspace-controls-right",
  );
  const control = css.match(/\.mwt-control\s*\{[^}]*\}/)?.[0] ?? "";
  assert(control.includes("min-width: var(--workspace-titlebar-control-size"));
  assert(control.includes("height: var(--workspace-titlebar-control-size"));
  assert(!/\.mwt-menu-item\s+svg\s*\{/.test(css), "generic menu SVG rule must not override radio checkmarks");
  assert(css.includes(".mwt-menu-item svg.mwt-radio-mark"));
  const js = readFileSync(join(import.meta.dirname, "../reuse/desktop.js"), "utf8");
  assert(js.includes("if (checked) radio.append(checkIcon());"));
});
