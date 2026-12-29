import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { compareVersions } from "../version.mjs";

// Verified baseline for local Web client reuse on macOS arm64.
// Stable and Nightly builds from 0.1.16 onward are verified against their
// macOS signature, sealed Info.plist ASAR digest, and runtime prerequisites
// before any install occurs.
export const minimumLocalVersion = "0.1.16";

export function supportsLocal(tag, platform = process.platform, arch = process.arch) {
  return (
    platform === "darwin" && arch === "arm64" && compareVersions(tag, minimumLocalVersion) >= 0
  );
}
function requireValid(ok, where) {
  if (!ok) throw new Error("Unsupported or damaged T3 bundle: " + where);
}

function regular(root, path) {
  let file = root;
  for (const name of path.split("/")) {
    file = join(file, name);
    requireValid(!lstatSync(file).isSymbolicLink(), file);
  }
  requireValid(lstatSync(file).isFile(), file);
  return file;
}

function read(fd, offset, size) {
  requireValid(
    Number.isSafeInteger(offset) && offset >= 0 && offset + size <= fstatSync(fd).size,
    "offset",
  );
  const data = Buffer.alloc(size);
  let n = 0;
  while (n < size) {
    const count = readSync(fd, data, n, size - n, offset + n);
    requireValid(count > 0, "truncated file");
    n += count;
  }
  return data;
}
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function extract(asar, dest, build, collect) {
  requireValid(build?.tag && build?.header, "build metadata");
  const fd = openSync(asar, "r");
  try {
    const head = read(fd, 0, 16);
    const length = head.readUInt32LE(12);
    const base = head.readUInt32LE(4) + 8;
    requireValid(
      head.readUInt32LE(0) === 4 &&
        length <= 16 * 1024 * 1024 &&
        head.readUInt32LE(8) + 12 === base &&
        16 + length <= base &&
        base < 20 + length,
      "ASAR header",
    );
    const raw = read(fd, 16, length);
    requireValid(sha(raw) === build.header, "unknown ASAR header");
    const root = JSON.parse(raw);
    let total = 0;
    function entry(node, path) {
      const { size, integrity } = node;
      requireValid(
        !("link" in node) &&
          Number.isSafeInteger(size) &&
          size >= 0 &&
          size <= 128 * 1024 * 1024 &&
          (total += size) <= 512 * 1024 * 1024,
        path,
      );
      let data;
      if (node.unpacked === true) {
        const file = regular(dirname(asar), "app.asar.unpacked/" + path);
        const external = openSync(file, "r");
        try {
          requireValid(fstatSync(external).size === size, path);
          data = read(external, 0, size);
        } finally {
          closeSync(external);
        }
      } else {
        requireValid(typeof node.offset === "string" && /^\d+$/.test(node.offset), path);
        data = read(fd, base + Number(node.offset), size);
      }
      requireValid(integrity?.algorithm === "SHA256" && sha(data) === integrity.hash, path);
      return data;
    }
    const pkg = JSON.parse(entry(root.files["package.json"], "package.json"));
    requireValid(
      pkg.name === "t3code" &&
        "v" + pkg.version === build.tag &&
        pkg.version === pkg.buildVersion &&
        /^[0-9a-f]{12}$/.test(pkg.t3codeCommitHash) &&
        (!build.commit || pkg.t3codeCommitHash === build.commit),
      "package.json",
    );
    const prefix = "apps/server/dist/client";
    let tree = root;
    for (const name of prefix.split("/")) {
      tree = tree.files?.[name];
      requireValid(tree?.files && !tree.link, prefix);
    }
    if (dest) mkdirSync(dest);
    function walk(node, path) {
      requireValid(node && !("link" in node), path);
      if (node.files) {
        for (const [name, child] of Object.entries(node.files)) {
          requireValid(name && !/[\\/\0:]/.test(name) && name !== "." && name !== "..", name);
          walk(child, path ? path + "/" + name : name);
        }
      } else {
        const bytes = entry(node, prefix + "/" + path);
        collect?.(path, bytes);
        if (!dest) return;
        const file = join(dest, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, bytes, { flag: "wx" });
      }
    }
    walk(tree, "");
    return pkg.t3codeCommitHash;
  } finally {
    closeSync(fd);
  }
}

export function desktopArchive(app, tag) {
  requireValid(
    supportsLocal(tag),
    `local reuse requires macOS arm64 T3 Code ${minimumLocalVersion} or later`,
  );
  requireValid(lstatSync(app).isDirectory(), app);
  const plist = regular(app, "Contents/Info.plist");
  for (const key of ["CFBundleVersion", "CFBundleShortVersionString"]) {
    const version = execFileSync("/usr/bin/plutil", ["-extract", key, "raw", plist], {
      encoding: "utf8",
    }).trim();
    requireValid("v" + version === tag, key + " " + version + " does not match " + tag);
  }
  execFileSync("/usr/bin/codesign", [
    "--verify",
    "--strict",
    '-R=anchor apple generic and certificate leaf[subject.OU] = "ARK85ZXQ4Z" and identifier "com.t3tools.t3code"',
    app,
  ]);
  const file = regular(app, "Contents/Resources/app.asar");
  const binary = execFileSync("/usr/bin/plutil", ["-extract", "CFBundleExecutable", "raw", plist], {
    encoding: "utf8",
  }).trim();
  requireValid(/^T3 Code(?: \((?:Nightly|Beta)\))?$/.test(binary), "executable");
  const fd = openSync(regular(app, "Contents/MacOS/" + binary), "r");
  try {
    const mach = read(fd, 0, 8);
    requireValid(
      mach.readUInt32LE(0) === 0xfeedfacf && mach.readUInt32LE(4) === 0x0100000c,
      "expected arm64 Mach-O",
    );
  } finally {
    closeSync(fd);
  }
  const integrity = JSON.parse(
    execFileSync("/usr/bin/plutil", [
      "-extract",
      "ElectronAsarIntegrity",
      "json",
      "-o",
      "-",
      plist,
    ]),
  )["Resources/app.asar"];
  requireValid(
    integrity?.algorithm === "SHA256" && /^[a-f0-9]{64}$/.test(integrity.hash),
    "ASAR integrity",
  );
  return { file, build: { tag, header: integrity.hash } };
}
