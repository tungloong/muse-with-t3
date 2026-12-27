// Transform only the upstream files copied into the build workspace. An
// ambiguous insertion point is a compatibility error, never a fuzzy match.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const targets = ["components/Sidebar.tsx", "index.css", "AppRoot.tsx"];

function once(text, anchor, replacement, file) {
  if (text.split(anchor).length !== 2) {
    throw new Error(
      `Unsupported T3 layout in ${file}: expected one ${anchor.trim().split("\n")[0]}`,
    );
  }
  return text.replace(anchor, () => replacement);
}

export function embed(web) {
  const [sidebar, style, root] = targets;
  const read = (file) => readFileSync(join(web, "src", file), "utf8");
  let s = read(sidebar),
    css = read(style),
    r = read(root);
  if (s.includes("<MuseEntry") || r.includes("<MuseBrowserHost")) {
    throw new Error("Already adapted. Start with a clean T3 checkout.");
  }

  // Before recent searches were added, the sidebar only had a search/no-search toggle.
  const visible = s.includes("const showThreadList =") ? "showThreadList" : "!isSearchingThreads";
  if (!s.includes("const isSearchingThreads =")) throw new Error("Unknown T3 sidebar search API");
  const imp = 'import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";';
  const slot =
    '          </SidebarGroup>\n        }\n      >\n        <SidebarGroup className="flex-1" role="presentation">';
  s = once(s, imp, imp + '\nimport { MuseEntry } from "../muse/MuseEntry";', sidebar);
  s = once(s, slot, `            {${visible} ? <MuseEntry /> : null}\n` + slot, sidebar);

  const router = 'import { RouterProvider } from "@tanstack/react-router";';
  const browser = "        <RouterProvider router={router} />\n        <ElectronBrowserHost />";
  r = once(r, router, router + '\nimport { MuseBrowserHost } from "./muse/MuseBrowser";', root);
  r = once(
    r,
    browser,
    browser.replace(
      "<ElectronBrowserHost />",
      "<MuseBrowserHost />\n        <ElectronBrowserHost />",
    ),
    root,
  );
  css = once(
    css,
    '@import "tailwindcss";',
    '@import "tailwindcss" source(none);\n@source "./**/*.{ts,tsx}";',
    style,
  );
  for (const [file, text] of [
    [sidebar, s],
    [root, r],
    [style, css],
  ]) {
    writeFileSync(join(web, "src", file), text);
  }
}

// T3 0.1.16/17 exported these contracts through a barrel. New releases
// expose each module separately. Only rewrite imports in our own overlay.
export function adaptImports(checkout) {
  const pkg = JSON.parse(readFileSync(join(checkout, "packages/contracts/package.json"), "utf8"));
  const modules = ["auth", "baseSchemas", "browserProfile", "settings"];
  if (modules.every((m) => pkg.exports?.["./" + m])) return;
  if (!pkg.exports?.["."]) throw new Error("Unknown T3 contracts package");
  const exports = readFileSync(join(checkout, "packages/contracts/src/index.ts"), "utf8");
  if (!modules.every((m) => exports.includes('export * from "./' + m + '.ts"'))) {
    throw new Error("Unsupported T3 contracts API");
  }
  for (const file of ["MuseBrowser.tsx", "profile.ts", "Muse.browser.test.tsx"]) {
    const path = join(checkout, "apps/web/src/muse", file);
    const text = readFileSync(path, "utf8");
    writeFileSync(
      path,
      text.replace(
        /"@t3tools\/contracts\/(auth|baseSchemas|browserProfile|settings)"/g,
        '"@t3tools/contracts"',
      ),
    );
  }
}
