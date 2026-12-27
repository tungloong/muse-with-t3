// Run the actual production chunks in a new, isolated Chromium context. All
// requests are handled locally, including T3's signed-out session response.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { inspectBuild } from "../install.mjs";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";

const web = process.cwd();
const dist = join(web, "dist");
const { chromium } = createRequire(join(web, "package.json"))("playwright");
const origin = "https://frontend.test";
inspectBuild(dist);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.routeWebSocket("**/*", (socket) => socket.close());
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/auth/session")
      return route.fulfill({
        json: {
          authenticated: false,
          auth: {
            policy: "loopback-browser",
            bootstrapMethods: [],
            sessionMethods: [],
            sessionCookieName: "session",
          },
        },
      });
    const path = resolve(
      dist,
      "." + decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname),
    );
    if (path.startsWith(dist + sep) && statSync(path, { throwIfNoEntry: false })?.isFile())
      return route.fulfill({ path });
    if (/\.(js|css|svg|mp4|jpg|webp)$/.test(url.pathname)) errors.push("Missing " + url.pathname);
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(origin + "/#/muse");
  await page
    .getByText("Pair with this environment", { exact: true })
    .first()
    .waitFor({ timeout: 20_000 });
  const dimensions = await page.evaluate(async () => {
    const sizes = [];
    const checkImage = async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      sizes.push(image.naturalWidth);
    };
    await checkImage("/muse-logo.svg");
    await checkImage("/muse-header.webp");
    for (const mode of ["light", "dark"]) {
      const base = "/muse-defaults/" + mode;
      const v = document.createElement("video");
      v.muted = true;
      v.src = base + "/idle.mp4";
      await v.play();
      await checkImage(base + "/avatar.jpg");
      sizes.push(v.videoWidth);
      v.pause();
    }
    return sizes;
  });
  assert(
    dimensions.every((size) => size > 0),
    "Default Muse assets must decode",
  );
  const manifest = JSON.parse(readFileSync(join(dist, ".vite/manifest.json"), "utf8"));
  const chunks = Object.values(manifest)
    .filter((item) => !item.isWorker && item.file.endsWith(".js"))
    .map((item) => item.file);

  assert(
    chunks.some((f) => readFileSync(join(dist, f), "utf8").includes("muse-with-t3:profile:v1")),
    "Missing Muse integration",
  );
  assert.deepEqual(errors, []);
  console.log(
    "Production frontend mounted. Entry dependencies present, both avatar pairs playable.",
  );
} finally {
  await browser.close();
}
