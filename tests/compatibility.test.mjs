import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { adaptImports, embed, targets } from "../adapt.mjs";
import { sourceArchive } from "../dev.mjs";

function fixture(t, recent = true) {
  const root = mkdtempSync(join(tmpdir(), "muse-t3-compat-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const write = (rel, value) => {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, value);
  };
  const read = (rel) => readFileSync(join(root, rel), "utf8");
  const web = join(root, "apps/web");
  const [sidebar, css, app] = targets.map((f) => "apps/web/src/" + f);
  write(
    sidebar,
    `import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";
const isSearchingThreads = Boolean(query);
${recent ? "const showThreadList = !isSearchingThreads && !recent;" : ""}
const view = <SidebarContent
    header={
          <SidebarGroup>
            <Search />
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          <Rows />
        </SidebarGroup>
      </SidebarContent>`,
  );
  write(css, '@import "tailwindcss";\n@source "upstream";');
  write(
    app,
    `import { RouterProvider } from "@tanstack/react-router";
const root = <Providers>
        <RouterProvider router={router} />
        <ElectronBrowserHost />
        <OptionalUpstreamFeature />
</Providers>`,
  );
  return { web, read, write, root, app, css, sidebar };
}
for (const recent of [true, false]) {
  test(
    "mounts the entry above threads and the stable guest beside the existing browser " +
      (recent ? "with" : "without") +
      " recent searches",
    (t) => {
      const { web, read, app, css, sidebar } = fixture(t, recent);
      embed(web);
      const match = recent ? "showThreadList" : "!isSearchingThreads";
      assert(read(sidebar).includes("{" + match + " ? <MuseEntry /> : null}"));
      assert(read(app).includes("<MuseBrowserHost />\n        <ElectronBrowserHost />"));
      assert(read(app).includes("<OptionalUpstreamFeature />"));
      assert.match(read(css), /@import "tailwindcss" source\(none\)/);
      assert(read(css).includes('@source "upstream";'));
      assert.throws(() => embed(web), /Already/);
    },
  );
}
test("refuses missing or duplicate insertion points before modifying any file", (t) => {
  const { web, app, sidebar, css, read, write } = fixture(t);
  const originals = [sidebar, app, css].map(read);
  for (const name of [app, css, sidebar]) {
    for (const invalid of ["", read(name).repeat(2)]) {
      write(name, invalid);
      assert.throws(() => embed(web), /Unsupported|Unknown/);
      write(name, originals[[sidebar, app, css].indexOf(name)]);
      assert.deepEqual([sidebar, app, css].map(read), originals);
    }
  }
});
test("adapts legacy contract exports, rejects partial APIs and leaves modern imports alone", (t) => {
  const { root, write, read } = fixture(t);
  const pkg = "packages/contracts/package.json";
  const modules = ["auth", "baseSchemas", "browserProfile", "settings"];
  const imports = modules
    .map((m) => 'import { Value } from "@t3tools/contracts/' + m + '";')
    .join("\n");
  const files = ["MuseBrowser.tsx", "profile.ts", "Muse.browser.test.tsx"].map(
    (f) => "apps/web/src/muse/" + f,
  );
  for (const f of files) write(f, imports);
  write(
    pkg,
    JSON.stringify({
      exports: Object.fromEntries(modules.map((m) => ["./" + m, "./src/" + m + ".ts"])),
    }),
  );
  adaptImports(root);
  for (const f of files) assert.equal(read(f), imports);
  write(pkg, '{"exports":{".":"./src/index.ts"}}');
  write("packages/contracts/src/index.ts", 'export * from "./auth.ts";');
  assert.throws(() => adaptImports(root), /Unsupported/);
  write(
    "packages/contracts/src/index.ts",
    modules.map((m) => 'export * from "./' + m + '.ts";').join("\n"),
  );
  adaptImports(root);
  for (const f of files)
    assert.equal(read(f).match(/"@t3tools\/contracts"/g).length, modules.length);
});

test("a failed transfer or a changed pinned archive cannot enter the cache", async (t) => {
  const { root } = fixture(t);
  const tag = "v0.1.18";
  function badTransfer(url, path) {
    assert.equal(url, "https://codeload.github.com/pingdotgg/t3code/tar.gz/refs/tags/" + tag);
    writeFileSync(path, "invalid");
  }
  await assert.rejects(sourceArchive(root, tag, badTransfer), /checksum/);
  await assert.rejects(
    sourceArchive(root, tag, () => {
      throw new Error("interrupted");
    }),
    /interrupted/,
  );
  assert.throws(() => readFileSync(join(root, tag + ".tar.gz")), /ENOENT/);
});

test("a newly published tag uses an exact URL, records the first valid digest and rechecks the cache", async (t) => {
  const { root, write } = fixture(t);
  const tag = "v0.1.99-nightly.20270228.9901";
  const folder = "t3code-" + tag.slice(1);
  let calls = 0;
  function download(url, path) {
    assert.equal(url.split("/").at(-1), tag);
    calls++;
    execFileSync("tar", ["-czf", path, folder], { cwd: root });
  }
  write(folder + "/package.json", '{"name":"wrong-root"}');
  await assert.rejects(sourceArchive(root, tag, download), /layout/);
  write(folder + "/package.json", '{"name":"@t3tools/monorepo"}');
  const archive = await sourceArchive(root, tag, download);
  assert.equal(await sourceArchive(root, tag, download), archive);
  assert.equal(calls, 2);
  writeFileSync(archive, "damaged");
  await assert.rejects(
    sourceArchive(root, tag, (_, part) => writeFileSync(part, "different")),
    /checksum/,
  );
  assert.equal(readFileSync(archive, "utf8"), "damaged");
});

test("a new tag keeps its checksum after the disposable archive is removed", async (t) => {
  const { root, write } = fixture(t);
  const tag = "v0.1.99-nightly.20270228.9902";
  const folder = "t3code-" + tag.slice(1);
  write(folder + "/package.json", '{"name":"@t3tools/monorepo"}');
  const workspace = mkdtempSync(join(root, "build-"));
  await sourceArchive(
    workspace,
    tag,
    (_, file) => {
      execFileSync("tar", ["-czf", file, folder], { cwd: root });
    },
    root,
  );
  rmSync(workspace, { recursive: true });
  const next = mkdtempSync(join(root, "build-"));
  await assert.rejects(
    sourceArchive(next, tag, (_, file) => writeFileSync(file, "changed"), root),
    /checksum/,
  );
});
