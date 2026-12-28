import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "./vendor/acorn/acorn.mjs";

// These fingerprints check compatibility. The macOS signature and signed ASAR
// metadata authenticate the input. Never execute a bundle in the installer.
export function declarations(source) {
  const { body } = parse(source, { sourceType: "module", ecmaVersion: "latest" });
  const definitions = new Map(),
    names = new Map();
  for (const item of body) {
    if (item.type === "FunctionDeclaration" || item.type === "ClassDeclaration")
      definitions.set(item.id.name, item);
    if (item.type === "VariableDeclaration")
      for (const decl of item.declarations) {
        if (decl.id.type === "Identifier") definitions.set(decl.id.name, decl);
      }
    if (item.type === "ExportNamedDeclaration" && !item.source)
      for (const spec of item.specifiers) {
        if (spec.exported.type === "Identifier") names.set(spec.exported.name, spec.local.name);
      }
  }
  // Rename identifiers in encounter order, keeping repeated references,
  // property names, literals (including scopes), operators and control flow.
  const cache = new Map();
  function shape(name) {
    if (cache.has(name)) return cache.get(name);
    const node = definitions.get(name);
    if (!node) return;
    const ids = new Map(),
      pieces = [];
    let offset = node.start;
    function visit(n, keep = false) {
      if (n.type === "Identifier") {
        if (!keep && n.start >= offset) {
          if (!ids.has(n.name)) ids.set(n.name, ids.size);
          pieces.push(source.slice(offset, n.start), ids.get(n.name));
          offset = n.end;
        }
        return;
      }
      for (const [key, child] of Object.entries(n)) {
        if (child?.type) visit(child, (key === "property" || key === "key") && !n.computed);
        if (Array.isArray(child)) for (const x of child) if (x?.type) visit(x);
      }
    }
    visit(node);
    pieces.push(source.slice(offset, node.end));
    const result = {
      hash: createHash("sha256").update(JSON.stringify(pieces)).digest("hex"),
      refs: [...ids.keys()],
    };
    cache.set(name, result);
    return result;
  }
  return { names, shape };
}

// Paths select referenced declarations, e.g. hook -> session selector ->
// permission check. Resolving just the wrapper confuses grant with denial.
export function resolveExports(source, contracts) {
  const { names, shape } = declarations(source);
  const candidates = new Map();
  for (const [alias, local] of names) {
    const key = shape(local)?.hash;
    if (!key) continue;
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key).push({ alias, local });
  }
  const result = {};
  for (const [name, [hash, ...checks]] of Object.entries(contracts)) {
    const matches = (candidates.get(hash) ?? []).filter(({ local }) =>
      checks.every(([path, digest]) => {
        const dependency = path.reduce((id, position) => shape(id)?.refs[position], local);
        return shape(dependency)?.hash === digest;
      }),
    );
    if (matches.length !== 1)
      throw new Error("Incompatible T3 export: " + name + " (" + matches.length + " matches)");
    result[name] = matches[0].alias;
  }
  return result;
}

const contracts = JSON.parse(readFileSync(new URL("./contracts.json", import.meta.url), "utf8"));
export function clientContract() {
  const chunks = new Map();
  let html;
  return {
    collect(path, bytes) {
      if (path === "index.html") html = bytes.toString();
      if (!/^assets\/[\w$-]+\.js$/.test(path)) return;
      const group =
        /^assets\/(ownerWindow|main|ServerBrowserSurface|WorkspacePageHeader|WorkspaceBreadcrumb|maximize)-[\w-]{8}\.js$/.exec(
          path,
        )?.[1] ??
        (bytes.includes("acquireActivity:") && bytes.includes("fittedSourceContent")
          ? "browser"
          : null);
      if (!group) return;
      if (chunks.has(group)) throw new Error("Ambiguous T3 client module: " + group);
      chunks.set(group, { path, source: bytes.toString() });
    },
    resolve() {
      const entry = html?.match(
        /<script type="module" crossorigin src="\/assets\/index-[\w-]{8}\.js"><\/script>/g,
      );
      if (entry?.length !== 1 || html.includes("/muse/"))
        throw new Error("Unexpected T3 entry point.");
      const main = chunks.get("main")?.source ?? "";
      for (const needle of [
        "__TSR_ROUTER__",
        "sidebar-content",
        "sidebar-group",
        "sidebar-thread-search-results",
        "/_chat",
        "buildRouteTree",
        "setRoutes",
      ]) {
        if (!main.includes(needle)) throw new Error("Missing T3 integration point: " + needle);
      }
      if (!/\.getPreviewConfig\([\w$]+,[\w$]+,[\w$]+\)/.test(main))
        throw new Error("Unexpected T3 preview bridge.");
      const code = [];
      for (const [group, expected] of Object.entries(contracts)) {
        const chunk = chunks.get(group);
        if (!chunk) throw new Error("Missing T3 client module: " + group);
        const resolved = resolveExports(chunk.source, expected);
        const bindings = Object.entries(resolved).map(([name, alias]) => alias + " as " + name);
        code.push("export { " + bindings.join(", ") + ' } from "/' + chunk.path + '";');
      }
      return { anchor: entry[0], bindings: code.join("\n") + "\n" };
    },
  };
}
