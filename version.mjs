import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Archived inputs for repeatable builds, including the first desktop Nightly.
// Future published tags are fetched by exact name, never from a moving branch.
export const digests = {
  "v0.1.16-nightly.20261208.5927":
    "5193fdb8454fe0e3fdd0c63a0d6cb4b22e345e45d2137dbf8c333e997cb47d2c",
  "v0.1.16": "420cd72c3da43248364146d874b0e537da1f7a6cb2173c6d98a9dad488e0cf1d",
  "v0.1.17": "e30678dde4d3831b7133cf6e26f00b3b90298a079a415601725c13644d5cfbd2",
  "v0.1.18": "45d356f07dbad7db6ab1e25adcba296fa3895f819643e7ef7a8f619396209a90",
  "v0.1.18-nightly.20261225.6774":
    "9573b5d2be6ffc2397d2723f1ad704ece07289dfd941584e0b6e27efe20b8326",
  "v0.1.19-nightly.20261226.6833":
    "ca399b271d56153d9b1f3c5bb900026698510b3ffc690bbf8c0d9865579d8848",
};

function parseVersion(input) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-nightly\.(\d{8})\.(\d+))?$/.exec(
    input.trim(),
  );
  if (!match) throw new Error("Expected a T3 release version, for example --t3 0.1.18");
  const [, major, minor, patch, date, build] = match;
  return {
    tag: "v" + match[0].replace(/^v/, ""),
    major: +major,
    minor: +minor,
    patch: +patch,
    date: date ? +date : null,
    build: date ? +build : null,
  };
}

export function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  if (a.date === null && b.date === null) return 0;
  if (a.date === null) return 1;
  if (b.date === null) return -1;
  return a.date !== b.date ? a.date - b.date : a.build - b.build;
}

export function tagFor(input) {
  const parsed = parseVersion(input);
  if (compareVersions(parsed.tag, "0.1.16-nightly.20261208.5927") < 0) {
    throw new Error(
      "This desktop version predates Custom Frontend. T3 Code 0.1.16 or later is required.",
    );
  }
  return parsed.tag;
}

export function selectTag(override, installed) {
  if (override !== undefined) return tagFor(override);
  const versions = [...new Set(installed)];
  if (versions.length === 1) return tagFor(versions[0]);
  const reason = versions.length
    ? "Multiple T3 versions found (" + versions.join(", ") + ")."
    : "Could not identify T3 Code Desktop.";
  throw new Error(reason + " Use --t3 <version> with the desktop version shown in About T3 Code.");
}

export function macDesktops() {
  let processes = [];
  try {
    processes = execFileSync("/bin/ps", ["-axo", "comm="], { encoding: "utf8" }).split("\n");
  } catch {
    /* Fall back to the installed bundles. */
  }
  const bundles = processes
    .map(
      (line) =>
        line
          .trim()
          .match(
            /^(\/.*\/T3 Code(?: \((?:Nightly|Beta)\))?\.app)\/Contents\/MacOS\/T3 Code(?: \((?:Nightly|Beta)\))?$/,
          )?.[1],
    )
    .filter(Boolean);
  if (!bundles.length) {
    for (const folder of ["/Applications", join(homedir(), "Applications")]) {
      for (const name of ["T3 Code", "T3 Code (Beta)", "T3 Code (Nightly)"]) {
        const app = join(folder, name + ".app");
        if (existsSync(app)) bundles.push(app);
      }
    }
  }
  return [...new Set(bundles)].map((app) => ({ app, version: macVersion(app) }));
}

export function macVersion(app) {
  if (process.platform !== "darwin") throw new Error("Local reuse requires macOS.");
  return execFileSync(
    "/usr/bin/plutil",
    ["-extract", "CFBundleShortVersionString", "raw", join(app, "Contents", "Info.plist")],
    { encoding: "utf8" },
  ).trim();
}

export function resolveTag(override) {
  return selectTag(
    override,
    override === undefined && process.platform === "darwin"
      ? macDesktops().map(({ version }) => version)
      : [],
  );
}
