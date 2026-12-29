// Developer-only test. Never open a browser window, an Electron app or a
// persistent user profile. All HTTP responses are supplied from local files.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { createHash } from "node:crypto";
const { chromium } = createRequire(resolve(".local/tools/package.json"))("playwright");
const executablePath = process.env.HEADLESS_SHELL;
assert.equal(
  basename(executablePath ?? ""),
  "chrome-headless-shell",
  "Set HEADLESS_SHELL to Chrome Headless Shell",
);
assert(process.argv.length > 2, "Pass one or more installed frontend directories");
const browser = await chromium.launch({
  headless: true,
  executablePath,
  args: ["--disable-background-networking", "--use-mock-keychain"],
});
const videoHash = "64eea43a4defdeb5db8405954fe881cc48c00bb2ccb66f4527e5d33af9aa2e43";
try {
  for (const path of process.argv.slice(2)) {
    const dist = resolve(path);
    const page = await browser.newPage({ serviceWorkers: "block" });
    await page.route("**/*", (route) => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== "https://test.invalid" && origin !== "https://muse.ai") return route.abort();
      if (pathname === "/")
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><div id="root"></div>',
        });
      if (!/^\/(assets|muse)\/[\w.-]+\.js$/.test(pathname)) return route.abort();
      return route.fulfill({ path: join(dist, pathname) });
    });
    await page.goto("https://test.invalid/");
    const result = await page.evaluate(async () => {
      window.desktopBridge = new Proxy(
        {
          preview: null,
          getSystemLocale: () => "en",
          isCustomFrontend: () => true,
          getRelayTelemetryEnabled: () => false,
        },
        {
          get: (t, p) =>
            p in t ? t[p] : p.startsWith("on") ? () => () => {} : async () => undefined,
        },
      );
      const { attachRouter, createStore } = await import("/muse/desktop.js");
      const { createCore } = await import("/muse/core.js");
      class Route {
        constructor(options) {
          this.options = options;
          this.children = [];
        }
      }
      const parent = new Route({ path: "_chat" });
      const router = {
        routesById: { "/_chat": parent },
        routesByPath: {},
        state: { matches: [] },
        buildRouteTree() {
          const map = { "/_chat": parent };
          for (const child of parent.children) map["/_chat/" + child.options.path] = child;
          return { routesById: map, routesByPath: { "/muse": parent.children[0] } };
        },
        setRoutes(tree) {
          this.routesById = tree.routesById;
          this.routesByPath = tree.routesByPath;
        },
        subscribe() {
          return () => {};
        },
        navigate() {},
      };
      const attached = attachRouter(router);
      const core = createCore({
        create: createStore,
        randomUUID: () => crypto.randomUUID(),
        useLocale: () => "en",
      });
      return {
        attached: Boolean(attached),
        hasMuseRoute: Boolean(router.routesById["/_chat/muse"]),
        layoutLabel: core.useMuseMessages().museLayout,
      };
    });
    assert.equal(result.attached, true);
    assert.equal(result.hasMuseRoute, true);
    assert.equal(result.layoutLabel, "Muse layout");
    console.log(basename(dist), JSON.stringify(result));
    await page.close();
  }
  // Exercise the shipped observer and cache with the pinned public idle loop.
  const dist = resolve(process.argv[2]);
  const data = readFileSync(join(dist, "muse-defaults/light/idle.mp4"));
  assert.equal(createHash("sha256").update(data).digest("hex"), videoHash);
  const code = readFileSync(join(dist, "muse/core.js"), "utf8");
  const p = await browser.newPage({ serviceWorkers: "block" });
  await p.route("**/*", (r) =>
    r.request().url() === "https://muse.ai/"
      ? r.fulfill({
          contentType: "text/html",
          body: `<!doctype html><div data-hatch-avatar-host data-hatch-avatar-display-stage="chat-nav"><button data-hatch-avatar-interaction role="button" aria-label="Fixture">
 <video id="source" data-hatch-avatar-layer data-hatch-avatar-slot="current" muted loop playsinline></video></button><span data-hatch-avatar-accessory="status-pill" aria-label="Fixture">Fixture</span><span data-hatch-connection-status-announcer></span></div>`,
        })
      : r.abort(),
  );
  await p.goto("https://muse.ai/");
  const stats = await p.evaluate(
    async ({ code, bytes }) => {
      const { createCore } = await import(
        URL.createObjectURL(new Blob([code], { type: "text/javascript" }))
      );
      function create(init) {
        let state = init();
        return { getState: () => state, setState: (patch) => Object.assign(state, patch) };
      }
      const { profileBot, watchBotHeader, useMuseBot, botRecord } = createCore({
        create,
        randomUUID: () => crypto.randomUUID(),
        useLocale: () => "en",
      });
      const source = document.querySelector("video");
      source.src = URL.createObjectURL(
        new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], { type: "video/mp4" }),
      );
      await source.play();
      const key = ["fixture", "test"];
      const cache = profileBot(...key);
      const guest = Object.assign(document.createElement("div"), {
        executeJavaScript: async (text) => window.eval(text),
      });
      document.body.append(guest);
      const stop = watchBotHeader(guest, cache);
      const wait = async (fn) => {
        for (let i = 0; i < 150; i++) {
          const v = fn();
          if (v) return v;
          await new Promise((r) => setTimeout(r, 40));
        }
        throw Error("Missing replay state");
      };
      const live = await wait(() => useMuseBot.getState().bot?.animation);
      const mirror = document.createElement("video");
      mirror.muted = true;
      mirror.loop = live.loop;
      mirror.src = live.url;
      document.body.append(mirror);
      mirror.currentTime = live.time;
      await mirror.play();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 80;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      const samples = new Set();
      const initial = mirror.currentTime;
      let maxDrift = 0;
      for (let k = 0; k < 42; k++) {
        await new Promise((r) => setTimeout(r, 100));
        const delta = Math.abs(source.currentTime - mirror.currentTime);
        maxDrift = Math.max(maxDrift, Math.min(delta, source.duration - delta));
        context.drawImage(mirror, 0, 0, 80, 80);
        samples.add(canvas.toDataURL());
      }
      await wait(() => useMuseBot.getState().cached?.light?.idle);
      // Crossfade to another real Blob URL. The hidden next layer should not
      // replace the current one and a non-looping clip must not evict Idle.
      const next = source.cloneNode();
      next.dataset.hatchAvatarSlot = "next";
      next.loop = false;
      next.muted = true;
      next.src = URL.createObjectURL(await (await fetch(source.src)).blob());
      source.after(next);
      await next.play();
      const stable = useMuseBot.getState().bot?.animation?.url === live.url;
      source.dataset.hatchAvatarSlot = "previous";
      next.dataset.hatchAvatarSlot = "current";
      await wait(() => useMuseBot.getState().bot?.animation?.loop === false);
      const switched = useMuseBot.getState().bot.animation.url !== live.url;
      stop();
      cache.dispose();
      const record = await botRecord(key);
      const restored = profileBot(...key);
      const url = (await wait(() => useMuseBot.getState().cached?.light?.idle)).url;
      const saved = await (await fetch(url)).arrayBuffer();
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", saved)), (x) =>
        x.toString(16).padStart(2, "0"),
      ).join("");
      const other = await botRecord(["fixture", "other"]);
      await restored.clear();
      const clean = await botRecord(key);
      return {
        stable,
        switched,
        maxDriftMs: Math.round(maxDrift * 1000),
        width: mirror.videoWidth,
        height: mirror.videoHeight,
        loop: live.loop,
        duration: mirror.duration,
        distinctFrames: samples.size,
        advanced: mirror.currentTime !== initial,
        storedSize: record.light.idle.size,
        hash,
        isolated: other === null,
        cleared: clean === null,
      };
    },
    { code, bytes: data.toString("base64") },
  );
  console.log("Public fixture", JSON.stringify(stats));
  assert(
    stats.stable &&
      stats.switched &&
      stats.advanced &&
      stats.loop &&
      stats.distinctFrames > 1 &&
      stats.isolated &&
      stats.cleared,
  );
  assert.equal(stats.hash, videoHash);
  console.log("PASS");
} finally {
  await browser.close();
}
