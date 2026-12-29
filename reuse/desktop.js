// Standalone macOS local-reuse host for muse-with-t3.
// Uses only T3's public desktopBridge preload API, runtime TanStack router
// registration, and DOM/CSS layout boundaries — zero AST/chunk whitelists.
import { createCore } from "./core.js";
import { headerAvatar } from "./canvas.js";

const MUSE_HOME = "https://muse.ai/";
const SURFACE_ID = "browser-surface-muse-with-t3";
const PROFILE_KEY = "muse-with-t3:profile:v1";
const BREADCRUMB_KEY = "muse-with-t3:breadcrumb:v1";
const PROFILE_ID_RE = /^[^\p{Cc}]+$/u;
const BUILTIN_PROFILES = Object.freeze([
  Object.freeze({ id: "default", name: "Default", kind: "persistent" }),
  Object.freeze({ id: "incognito", name: "Incognito", kind: "incognito" }),
]);
const DEFAULT_IDLE = {
  light: { url: "/muse-defaults/light/idle.mp4", loop: true, time: 0 },
  dark: { url: "/muse-defaults/dark/idle.mp4", loop: true, time: 0 },
};

// Exact mirror of T3's session scope predicate for "preview:operate".
export function hasPreviewOperateScope(session) {
  if (!session?.authenticated) return false;
  if (session.permissions !== undefined) {
    return Array.isArray(session.permissions) && session.permissions.includes("preview:operate");
  }
  if (Array.isArray(session.scopes) && session.scopes.includes("preview:operate")) return true;
  if (session.auth?.serverUpdateScope !== undefined) return false;
  return Array.isArray(session.scopes) && session.scopes.includes("orchestration:operate");
}

// Exact mirror of T3's browserDefaults profile resolution.
export function resolveBrowserDefaults(settings) {
  const seen = new Set(BUILTIN_PROFILES.map((item) => item.id));
  const profiles = [...BUILTIN_PROFILES];
  for (const item of Array.isArray(settings?.browserProfiles) ? settings.browserProfiles : []) {
    if (!item || typeof item.id !== "string" || !item.id.trim() || seen.has(item.id)) continue;
    seen.add(item.id);
    profiles.push(item.kind === "persistent" ? item : { ...item, kind: "persistent" });
  }
  const preferred = settings?.browserDefaultProfileId;
  const profileId =
    profiles.find((item) => item.id === preferred && item.kind !== "incognito")?.id ?? "default";
  return { profiles, profileId };
}

function validId(value, maxLength) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value) return false;
  if (maxLength !== undefined && (value.length > maxLength || !PROFILE_ID_RE.test(value)))
    return false;
  return true;
}

export function parseProfileBinding(raw) {
  if (raw == null || raw === "") return null;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      validId(parsed.environmentId) &&
      validId(parsed.profileId, 64)
    ) {
      return { environmentId: parsed.environmentId, profileId: parsed.profileId };
    }
  } catch {
    /* Ignore malformed storage values. */
  }
  return null;
}

export function createStore(init) {
  let state = init();
  const listeners = new Set();
  const store = (selector = (x) => x) => selector(state);
  store.getState = () => state;
  store.setState = (patch) => {
    const next = typeof patch === "function" ? patch(state) : patch;
    if (!next || typeof next !== "object") return;
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  };
  store.subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return store;
}

// Authoritative environment, permission, settings hydration and profile binding gate.
// Fails closed whenever local environment is disabled, session lacks preview:operate,
// settings are unhydrated, or the bound profile no longer exists as persistent.
export function createAccessController({
  bridge,
  fetchImpl = globalThis.fetch,
  storage = globalThis.localStorage,
  profileFor,
  onChange = () => {},
} = {}) {
  let hydrated = false;
  let granted = false;
  let denied = false;
  let environmentId = null;
  let tunnel = false;
  let settingsLanguage = null;
  let defaults = resolveBrowserDefaults(null);
  let choice = readChoice();
  let refreshing = null;
  let retryTimer = null;
  let disposed = false;

  function readChoice() {
    try {
      return parseProfileBinding(storage?.getItem(PROFILE_KEY) ?? null);
    } catch {
      return null;
    }
  }

  function writeChoice(next) {
    choice = next;
    try {
      if (next === null) storage?.removeItem(PROFILE_KEY);
      else storage?.setItem(PROFILE_KEY, JSON.stringify(next));
    } catch {
      /* Storage write failure keeps in-memory binding for this session. */
    }
    onChange();
  }

  async function fetchJson(url, token) {
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetchImpl(url, { headers });
    return { status: response.status, ok: response.ok, body: response.ok ? await response.json() : null };
  }

  async function checkSession(httpBaseUrl, bootstrapToken) {
    let token = (await bridge?.getLocalEnvironmentBearerToken?.().catch(() => null)) || bootstrapToken || null;
    let res = await fetchJson(httpBaseUrl + "/api/auth/session", token);
    if (res.status === 401 && token && bridge?.getLocalEnvironmentBearerToken) {
      const refreshed = await bridge.getLocalEnvironmentBearerToken(token).catch(() => null);
      if (refreshed && refreshed !== token) {
        token = refreshed;
        res = await fetchJson(httpBaseUrl + "/api/auth/session", token);
      }
    }
    return res.ok ? res.body : null;
  }

  async function resolveEnvironmentId(httpBaseUrl, bootstrapToken) {
    const hostId = (await bridge?.getHostEnvironmentId?.().catch(() => null))?.trim() || null;
    let serverId = null;
    if (httpBaseUrl) {
      try {
        const token = (await bridge?.getLocalEnvironmentBearerToken?.().catch(() => null)) || bootstrapToken || null;
        const desc = await fetchJson(httpBaseUrl + "/.well-known/t3/environment", token);
        const candidate = desc.body?.environmentId;
        if (typeof candidate === "string" && candidate.trim()) serverId = candidate.trim();
      } catch {
        /* Host ID remains authoritative when descriptor is unavailable. */
      }
    }
    if (hostId && serverId && hostId !== serverId) return null;
    return hostId || serverId || null;
  }

  function scheduleRetry(delayMs = 400) {
    if (disposed || retryTimer !== null) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void refresh();
    }, delayMs);
  }

  async function refresh() {
    if (disposed) return snapshot();
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        choice = readChoice();
        const settings = await bridge?.getClientSettings?.().catch(() => undefined);
        if (settings !== undefined) {
          defaults = resolveBrowserDefaults(settings);
          settingsLanguage = typeof settings?.language === "string" ? settings.language : null;
        }
        if (bridge?.getLocalEnvironmentEnabled?.() === false) {
          environmentId = null;
          granted = false;
          denied = false;
          hydrated = true;
          onChange();
          return snapshot();
        }
        const bootstraps = bridge?.getLocalEnvironmentBootstraps?.() ?? [];
        const primary = bootstraps.find((item) => item?.id === "primary") ?? null;
        const base = typeof primary?.httpBaseUrl === "string" ? primary.httpBaseUrl.replace(/\/+$/, "") : "";
        if (!base) {
          hydrated = false;
          granted = false;
          denied = false;
          environmentId = null;
          onChange();
          scheduleRetry(350);
          return snapshot();
        }
        const [envId, session] = await Promise.all([
          resolveEnvironmentId(base, primary.bootstrapToken),
          checkSession(base, primary.bootstrapToken).catch(() => null),
        ]);
        if (!envId || session === null) {
          hydrated = false;
          granted = false;
          denied = false;
          environmentId = envId;
          onChange();
          scheduleRetry(500);
          return snapshot();
        }
        let shares = null;
        if (bridge?.preview?.sharesLoopback) {
          shares = await bridge.preview.sharesLoopback(envId).catch(() => null);
        }
        tunnel = shares === null ? Boolean(primary.runningDistro) : shares !== true;
        environmentId = envId;
        granted = hasPreviewOperateScope(session);
        denied = !granted;
        hydrated = settings !== undefined;
        onChange();
        return snapshot();
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  function snapshot() {
    const ready = hydrated && granted && Boolean(environmentId);
    const defaultProfile = ready
      ? defaults.profiles.find((p) => p.kind === "persistent" && p.id === defaults.profileId)
      : undefined;
    const profile = ready ? profileFor(choice, environmentId, defaults.profiles) : undefined;
    return {
      hydrated,
      granted,
      denied,
      ready,
      environmentId,
      tunnel,
      settingsLanguage,
      profiles: defaults.profiles,
      defaultProfile,
      choice,
      profile,
    };
  }

  // Only opt in when the user explicitly visits /muse.
  function optInIfUnbound() {
    const state = snapshot();
    if (!state.choice && state.ready && state.environmentId && state.defaultProfile) {
      writeChoice({ environmentId: state.environmentId, profileId: state.defaultProfile.id });
    }
    return snapshot();
  }

  function chooseDefault() {
    const state = snapshot();
    if (state.ready && state.environmentId && state.defaultProfile) {
      writeChoice({ environmentId: state.environmentId, profileId: state.defaultProfile.id });
    }
    return snapshot();
  }

  function syncStorage() {
    const next = readChoice();
    if (JSON.stringify(next) !== JSON.stringify(choice)) {
      choice = next;
      onChange();
    }
  }

  function dispose() {
    disposed = true;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  return { refresh, snapshot, optInIfUnbound, chooseDefault, syncStorage, dispose };
}

export function attachRouter(router, { onRouteChange } = {}) {
  const parent = router?.routesById?.["/_chat"];
  if (
    !parent?.constructor ||
    !Array.isArray(parent.children) ||
    router.routesByPath?.["/muse"] ||
    typeof router.buildRouteTree !== "function" ||
    typeof router.setRoutes !== "function"
  ) {
    return null;
  }
  // Returning null from the route component lets TanStack Router keep /_chat
  // and its sidebar mounted without importing T3's internal React instance.
  const route = new parent.constructor({
    getParentRoute: () => parent,
    path: "muse",
    component: () => null,
  });
  const children = parent.children;
  try {
    parent.children = [...children, route];
    router.setRoutes(router.buildRouteTree());
    if (router.routesById["/_chat/muse"] !== route) throw new Error("Incompatible router");
  } catch (error) {
    parent.children = children;
    router.setRoutes(router.buildRouteTree());
    throw error;
  }
  const isActive = () =>
    Boolean(router.state?.matches?.some((match) => match?.pathname === "/muse"));
  const unsubscribe = router.subscribe?.("onResolved", () => onRouteChange?.(isActive()));
  return {
    isActive,
    navigate: (options) => router.navigate(options),
    unsubscribe: () => unsubscribe?.(),
  };
}

export function watchRouter(onRouter) {
  if (window.__TSR_ROUTER__) {
    onRouter(window.__TSR_ROUTER__);
    return;
  }
  let current;
  Object.defineProperty(window, "__TSR_ROUTER__", {
    configurable: true,
    enumerable: true,
    get: () => current,
    set(value) {
      current = value;
      if (value && typeof value === "object") {
        Object.defineProperty(window, "__TSR_ROUTER__", {
          configurable: true,
          enumerable: true,
          writable: true,
          value,
        });
        onRouter(value);
      }
    },
  });
}

function svg(attrs, ...paths) {
  const ns = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(ns, "svg");
  el.setAttribute("viewBox", "0 0 24 24");
  el.setAttribute("fill", "none");
  el.setAttribute("stroke", "currentColor");
  el.setAttribute("stroke-width", "2");
  el.setAttribute("stroke-linecap", "round");
  el.setAttribute("stroke-linejoin", "round");
  el.setAttribute("aria-hidden", "true");
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const [tag, pAttrs] of paths) {
    const child = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(pAttrs)) child.setAttribute(k, v);
    el.append(child);
  }
  return el;
}

const columnsIcon = () =>
  svg({}, ["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }], ["path", { d: "M9 3v18M15 3v18" }]);
const refreshIcon = () =>
  svg(
    {},
    ["path", { d: "M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }],
    ["path", { d: "M3 3v5h5" }],
    ["path", { d: "M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" }],
    ["path", { d: "M16 16h5v5" }],
  );
const maximizeIcon = () =>
  svg(
    {},
    ["path", { d: "M8 3H5a2 2 0 0 0-2 2v3" }],
    ["path", { d: "M21 8V5a2 2 0 0 0-2-2h-3" }],
    ["path", { d: "M3 16v3a2 2 0 0 0 2 2h3" }],
    ["path", { d: "M16 21h3a2 2 0 0 0 2-2v-3" }],
  );
const checkIcon = () => svg({ class: "mwt-radio-mark" }, ["path", { d: "M20 6 9 17l-5-5" }]);

function mountDesktop() {
  const bridge = window.desktopBridge;
  let routeHandle = null;
  let active = false;
  let headerURL = "/muse-logo.svg";
  let breadcrumbIcon = readBreadcrumbIcon();
  let menuOpen = false;
  let menuLayout = null;
  let layoutReadToken = 0;

  function readBreadcrumbIcon() {
    try {
      const raw = localStorage.getItem(BREADCRUMB_KEY);
      const parsed = raw ? JSON.parse(raw) : "logo";
      return parsed === "portrait" ? "portrait" : "logo";
    } catch {
      return "logo";
    }
  }

  function setBreadcrumbIcon(next) {
    breadcrumbIcon = next === "portrait" ? "portrait" : "logo";
    try {
      localStorage.setItem(BREADCRUMB_KEY, JSON.stringify(breadcrumbIcon));
    } catch {
      /* Ignore storage failure. */
    }
    renderWorkspace();
    if (menuOpen) renderMenu();
  }

  function getAppearance() {
    return document.documentElement.classList.contains("dark") ? "dark" : "light";
  }

  function getLocale() {
    const htmlLang = document.documentElement.lang?.trim();
    if (htmlLang) return htmlLang;
    const pref = access?.snapshot().settingsLanguage;
    if (pref && pref !== "system") return pref;
    const system = bridge.getPreferredSystemLanguages?.()?.[0] || bridge.getSystemLocale?.();
    return system || navigator.language || "en";
  }

  const core = createCore({
    create: createStore,
    randomUUID: () => crypto.randomUUID(),
    useLocale: getLocale,
  });

  const useGuest = createStore(() => ({
    hostname: "",
    failure: null,
    generation: 0,
    loading: false,
    authenticated: false,
    chat: null,
  }));

  const access = createAccessController({
    bridge,
    fetchImpl: globalThis.fetch.bind(globalThis),
    storage: window.localStorage,
    profileFor: core.profileFor,
    onChange: () => syncAll(),
  });

  void headerAvatar().then((url) => {
    headerURL = url;
    renderWorkspace();
    if (menuOpen) renderMenu();
  });

  // --- Guest WebView lifecycle ---
  const guestHost = document.createElement("div");
  guestHost.id = SURFACE_ID;
  guestHost.className = "mwt-guest-host";
  guestHost.style.visibility = "hidden";
  guestHost.setAttribute("aria-hidden", "true");
  guestHost.inert = true;

  let guestKey = null;
  let guestNode = null;
  let guestCleanup = null;
  let configTimer = null;
  let configRequestId = 0;

  function museGuest() {
    return guestNode?.isConnected ? guestNode : null;
  }

  async function layoutAction(action) {
    const guest = museGuest();
    try {
      if (!guest?.getURL().startsWith(MUSE_HOME)) return null;
      return await guest.executeJavaScript(
        "(" + core.applyMuseLayout.toString() + ")(" + JSON.stringify(action) + ")",
      );
    } catch {
      return null;
    }
  }

  function resetGuest() {
    useGuest.setState((s) => ({
      hostname: "",
      failure: null,
      generation: s.generation + 1,
      loading: false,
      authenticated: false,
      chat: null,
    }));
  }

  function reloadGuest() {
    const guest = museGuest();
    if (guest && !useGuest.getState().failure) {
      try {
        guest.reload();
        return;
      } catch {
        /* Recreate guest below. */
      }
    }
    resetGuest();
  }

  function teardownGuest() {
    configRequestId++;
    if (configTimer !== null) {
      clearTimeout(configTimer);
      configTimer = null;
    }
    guestCleanup?.();
    guestCleanup = null;
    guestNode?.remove();
    guestNode = null;
    guestKey = null;
    guestHost.style.visibility = "hidden";
    guestHost.setAttribute("aria-hidden", "true");
    guestHost.inert = true;
  }

  function attachGuestListeners(guest, environmentId, profileId) {
    const cache = core.profileBot(environmentId, profileId);
    let stopHeader;
    let stopSession;
    let navigation = 0;

    function detach() {
      navigation++;
      stopSession?.();
      stopSession = undefined;
      stopHeader?.();
      stopHeader = undefined;
      core.useMuseBot.setState({ bot: null });
      useGuest.setState({ authenticated: false });
    }

    function updateRoute() {
      try {
        const url = new URL(guest.getURL());
        const muse = url.origin === "https://muse.ai";
        const chat = !muse
          ? null
          : url.pathname === "/"
            ? "main"
            : url.pathname.startsWith("/thread/")
              ? "side"
              : null;
        useGuest.setState({ hostname: url.hostname, chat });
        if (muse && !chat) void layoutAction("restore");
        return muse;
      } catch {
        return false;
      }
    }

    const loading = () => useGuest.setState({ loading: true });
    const loaded = () => useGuest.setState({ loading: false });
    const update = () => {
      detach();
      updateRoute();
    };
    const ready = async () => {
      if (!updateRoute()) return;
      detach();
      const current = navigation;
      const stop = "mwt-stop-session-" + crypto.randomUUID();
      stopSession = () => {
        if (guest.isConnected) {
          void guest.executeJavaScript(`window.dispatchEvent(new Event("${stop}"))`).catch(() => {});
        }
      };
      let previous = "";
      try {
        for (;;) {
          if (current !== navigation) return;
          const args = JSON.stringify([previous, stop]);
          const state = await guest.executeJavaScript(
            `(${core.readMuseSession.toString()})(...${args})`,
          );
          if (current !== navigation || (state !== "chat" && state !== "login")) return;
          previous = state;
          useGuest.setState({ authenticated: state === "chat" });
          if (state === "chat") stopHeader = core.watchBotHeader(guest, cache);
          else {
            stopHeader?.();
            stopHeader = undefined;
            core.useMuseBot.setState({ bot: null });
            void cache.clear();
          }
        }
      } catch {
        /* The next document gets its own observer. */
      }
    };
    const lost = () => {
      detach();
      useGuest.setState({ failure: "page", hostname: "", authenticated: false, loading: false, chat: null });
    };
    const loadFailed = (event) => {
      if (event.isMainFrame && event.errorCode !== -3) lost();
    };

    guest.addEventListener("dom-ready", ready);
    guest.addEventListener("did-start-loading", loading);
    guest.addEventListener("did-stop-loading", loaded);
    guest.addEventListener("did-navigate", update);
    guest.addEventListener("did-navigate-in-page", updateRoute);
    guest.addEventListener("did-fail-load", loadFailed);
    guest.addEventListener("render-process-gone", lost);
    return () => {
      detach();
      cache.dispose();
      guest.removeEventListener("dom-ready", ready);
      guest.removeEventListener("did-start-loading", loading);
      guest.removeEventListener("did-stop-loading", loaded);
      guest.removeEventListener("did-navigate", update);
      guest.removeEventListener("did-navigate-in-page", updateRoute);
      guest.removeEventListener("did-fail-load", loadFailed);
      guest.removeEventListener("render-process-gone", lost);
    };
  }

  let lastEnterKey = "";
  function syncGuest() {
    const state = access.snapshot();
    const { generation, failure, authenticated, chat } = useGuest.getState();
    if (!state.profile || !state.environmentId) {
      if (guestKey !== null) teardownGuest();
      lastEnterKey = "";
      return;
    }
    const nextKey = JSON.stringify([state.environmentId, state.profile.id, generation]);
    if (nextKey !== guestKey) {
      teardownGuest();
      guestKey = nextKey;
      useGuest.setState({ failure: null, hostname: "", authenticated: false, loading: false, chat: null });
      const reqId = ++configRequestId;
      configTimer = setTimeout(() => {
        if (reqId === configRequestId && !guestNode) {
          useGuest.setState({ failure: "config", hostname: "", authenticated: false, loading: false, chat: null });
        }
      }, 12000);
      Promise.resolve()
        .then(() => bridge.preview?.getPreviewConfig(state.environmentId, state.profile.id, state.tunnel))
        .then((config) => {
          if (reqId !== configRequestId || !config?.partition?.startsWith("persist:")) return;
          if (configTimer !== null) {
            clearTimeout(configTimer);
            configTimer = null;
          }
          useGuest.setState({ failure: null });
          if (!guestHost.isConnected) document.body.append(guestHost);
          const webview = document.createElement("webview");
          webview.setAttribute("partition", config.partition);
          if (config.webPreferences) webview.setAttribute("webpreferences", config.webPreferences);
          if (config.preloadUrl) webview.setAttribute("preload", config.preloadUrl);
          webview.setAttribute("src", MUSE_HOME);
          guestHost.replaceChildren(webview);
          guestNode = webview;
          guestCleanup = attachGuestListeners(webview, state.environmentId, state.profile.id);
          positionWorkspaceAndGuest();
        })
        .catch(() => {
          /* Timeout and Retry handle recovery cleanly. */
        });
    }
    const visible = active && !failure && Boolean(guestNode);
    guestHost.style.visibility = visible ? "visible" : "hidden";
    guestHost.setAttribute("aria-hidden", String(!visible));
    guestHost.inert = !visible;
    if (visible && authenticated && chat) {
      const enterKey = `${guestKey}:${chat}`;
      if (enterKey !== lastEnterKey) {
        lastEnterKey = enterKey;
        museGuest()?.dispatchEvent(new Event("mwt-show-chat"));
        void layoutAction("enter");
      }
    } else if (!visible) {
      lastEnterKey = "";
    }
  }

  // --- Sidebar Entry ---
  const entryWrap = document.createElement("div");
  entryWrap.className = "mwt-entry-wrap";
  const entryBtn = document.createElement("button");
  entryBtn.type = "button";
  entryBtn.setAttribute("data-mwt-entry", "");
  const entryPortrait = document.createElement("span");
  entryPortrait.className = "mwt-portrait mwt-portrait-sidebar";
  const entryImg = document.createElement("img");
  entryImg.alt = "";
  entryImg.draggable = false;
  const entryVideo = document.createElement("video");
  entryVideo.setAttribute("aria-hidden", "true");
  entryVideo.muted = true;
  entryVideo.playsInline = true;
  entryVideo.disablePictureInPicture = true;
  entryVideo.hidden = true;
  entryVideo.addEventListener("error", () => {
    entryVideo.hidden = true;
  });
  entryPortrait.append(entryImg, entryVideo);
  const entryLabel = document.createElement("span");
  entryLabel.dir = "auto";
  entryLabel.className = "mwt-entry-name";
  entryBtn.append(entryPortrait, entryLabel);
  entryWrap.append(entryBtn);

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let currentVideoUrl = null;
  let currentAnimation = null;
  let currentFollowing = false;

  function syncEntryVideoPlayback() {
    if (!currentAnimation) {
      entryVideo.pause();
      entryVideo.hidden = true;
      return;
    }
    if (reducedMotion.matches || document.hidden) {
      entryVideo.pause();
      entryVideo.hidden = true;
      return;
    }
    entryVideo.hidden = false;
    void entryVideo.play().catch(() => {
      if (entryVideo.isConnected && entryVideo.paused) entryVideo.hidden = true;
    });
  }

  reducedMotion.addEventListener("change", syncEntryVideoPlayback);
  document.addEventListener("visibilitychange", syncEntryVideoPlayback);

  entryBtn.addEventListener("click", () => {
    const sheet = document.querySelector('[data-sidebar="sidebar"][data-mobile="true"]');
    sheet?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    void routeHandle?.navigate({ to: "/muse" });
  });

  function renderEntry() {
    const { bot, cached } = core.useMuseBot.getState();
    const mode = getAppearance();
    const defaultPortrait = `/muse-defaults/${mode}/avatar.jpg`;
    const saved = !bot || bot.name === cached?.name ? cached : null;
    const preferred = saved?.[mode];
    const other = saved?.[mode === "light" ? "dark" : "light"];
    const live = active || !bot?.appearance || bot.appearance === mode ? bot : null;
    const portrait =
      live?.portrait ??
      preferred?.portrait ??
      bot?.portrait ??
      other?.portrait ??
      saved?.legacy?.portrait ??
      defaultPortrait;
    const animation =
      live?.animation ??
      live?.idle ??
      preferred?.idle ??
      bot?.idle ??
      other?.idle ??
      saved?.legacy?.idle ??
      (portrait === defaultPortrait ? DEFAULT_IDLE[mode] : undefined);
    const following = Boolean(live?.animation);
    const name = bot?.name ?? cached?.name ?? "Muse";

    entryBtn.setAttribute("data-active", String(active));
    if (active) entryBtn.setAttribute("aria-current", "page");
    else entryBtn.removeAttribute("aria-current");
    entryBtn.setAttribute("aria-label", name === "Muse" ? name : `Muse · ${name}`);
    entryBtn.title = name;
    entryLabel.textContent = name;
    if (entryImg.getAttribute("src") !== portrait) entryImg.src = portrait;
    entryVideo.poster = portrait;

    currentAnimation = animation ?? null;
    currentFollowing = following;
    if (!animation) {
      currentVideoUrl = null;
      entryVideo.pause();
      entryVideo.removeAttribute("src");
      entryVideo.hidden = true;
    } else {
      entryVideo.loop = Boolean(animation.loop);
      if (currentVideoUrl !== animation.url) {
        currentVideoUrl = animation.url;
        entryVideo.src = animation.url;
      }
      if (currentFollowing && Number.isFinite(animation.time)) {
        try {
          entryVideo.currentTime = animation.time;
        } catch {
          /* Video metadata may still be loading. */
        }
      }
      syncEntryVideoPlayback();
    }
  }

  let currentSlot = null;
  function syncSidebarMount() {
    const content = document.querySelector('[data-slot="sidebar-content"]');
    const sidebar = content?.closest('[data-sidebar="sidebar"]');
    const search =
      sidebar?.querySelector("input[type=search][role=combobox]") ??
      sidebar?.querySelector("input[type=search]");
    const group = search?.closest('[data-slot="sidebar-group"]');
    const next =
      !content ||
      search?.value.trim() ||
      search?.getAttribute("aria-expanded") === "true" ||
      sidebar?.querySelector("#sidebar-thread-search-results")
        ? null
        : group;
    if (next === currentSlot && (!next || entryWrap.parentElement === next)) return;
    currentSlot = next;
    if (next) {
      if (entryWrap.parentElement !== next) next.append(entryWrap);
      renderEntry();
    } else {
      entryWrap.remove();
    }
  }

  // --- Workspace Shell (<main data-slot="sidebar-inset">) ---
  const workspace = document.createElement("main");
  workspace.setAttribute("data-slot", "sidebar-inset");
  workspace.className = "mwt-workspace";
  workspace.hidden = true;

  const header = document.createElement("header");
  header.className = "mwt-header drag-region";
  header.setAttribute("data-chat-header", "");
  const breadcrumbNav = document.createElement("nav");
  breadcrumbNav.className = "mwt-breadcrumb";
  breadcrumbNav.setAttribute("aria-label", "Muse");
  const breadcrumbList = document.createElement("ol");
  breadcrumbNav.append(breadcrumbList);

  const controls = document.createElement("div");
  controls.className = "mwt-controls";
  controls.setAttribute("data-panel-layout-controls", "");

  const layoutBtn = document.createElement("button");
  layoutBtn.type = "button";
  layoutBtn.setAttribute("aria-haspopup", "menu");
  layoutBtn.setAttribute("aria-expanded", "false");
  layoutBtn.append(columnsIcon());

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  // T3 themes target tooltip triggers inside data-panel-layout-controls.
  for (const button of [layoutBtn, refreshBtn]) {
    button.className = "mwt-control";
    button.dataset.slot = "tooltip-trigger";
  }
  const refreshSvg = refreshIcon();
  refreshBtn.append(refreshSvg);
  refreshBtn.addEventListener("click", reloadGuest);

  controls.append(layoutBtn, refreshBtn);
  header.append(breadcrumbNav, controls);

  const slotEl = document.createElement("div");
  slotEl.className = "mwt-slot";
  const statusEl = document.createElement("div");
  statusEl.className = "mwt-status";
  statusEl.hidden = true;

  workspace.append(header, slotEl, statusEl);

  // --- Layout Menu Popup ---
  const menuEl = document.createElement("div");
  menuEl.className = "mwt-menu";
  menuEl.setAttribute("role", "menu");
  menuEl.hidden = true;

  function closeMenu() {
    if (!menuOpen) return;
    menuOpen = false;
    menuLayout = null;
    menuEl.hidden = true;
    layoutBtn.setAttribute("aria-expanded", "false");
  }

  function openMenu() {
    menuOpen = true;
    menuLayout = null;
    layoutBtn.setAttribute("aria-expanded", "true");
    if (!menuEl.isConnected) document.body.append(menuEl);
    renderMenu();
    menuEl.hidden = false;
    const rect = layoutBtn.getBoundingClientRect();
    menuEl.style.top = `${Math.round(rect.bottom + 6)}px`;
    menuEl.style.left = `${Math.max(
      8,
      Math.min(window.innerWidth - menuEl.offsetWidth - 8, Math.round(rect.right - menuEl.offsetWidth)),
    )}px`;
    const state = access.snapshot();
    const { authenticated, chat, failure } = useGuest.getState();
    if (state.profile && authenticated && chat && !failure) {
      const token = ++layoutReadToken;
      void layoutAction("read").then((layout) => {
        if (menuOpen && token === layoutReadToken) {
          menuLayout = layout;
          renderMenu();
        }
      });
    }
  }

  layoutBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (menuOpen) closeMenu();
    else openMenu();
  });

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!menuOpen) return;
      if (menuEl.contains(event.target) || layoutBtn.contains(event.target)) return;
      closeMenu();
    },
    true,
  );
  document.addEventListener("keydown", (event) => {
    if (menuOpen && event.key === "Escape") {
      event.stopPropagation();
      closeMenu();
      layoutBtn.focus();
    }
  });

  function makeIconImg(kind) {
    if (kind === "portrait") {
      const span = document.createElement("span");
      span.className = "mwt-portrait mwt-portrait-breadcrumb";
      const img = document.createElement("img");
      img.src = headerURL;
      img.alt = "";
      img.draggable = false;
      span.append(img);
      return span;
    }
    const img = document.createElement("img");
    img.src = "/muse-logo.svg";
    img.alt = "";
    img.draggable = false;
    img.className = "mwt-crumb-logo";
    return img;
  }

  function renderMenu() {
    const text = core.useMuseMessages();
    const state = access.snapshot();
    const { authenticated, chat, failure } = useGuest.getState();
    const showChatControls = Boolean(state.profile && authenticated && chat && !failure);
    menuEl.setAttribute("aria-label", text.museLayout);
    menuEl.replaceChildren();

    if (showChatControls) {
      for (const key of ["rail", "chats", "assistant"]) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "mwt-menu-item";
        item.setAttribute("role", "menuitemcheckbox");
        const val = menuLayout?.[key];
        item.setAttribute("aria-checked", String(val === true));
        if (val == null) item.setAttribute("aria-disabled", "true");
        const label = document.createElement("span");
        label.textContent = text[key];
        const toggle = document.createElement("span");
        toggle.className = "mwt-switch";
        toggle.setAttribute("aria-hidden", "true");
        item.append(label, toggle);
        item.addEventListener("click", () => {
          if (item.getAttribute("aria-disabled") === "true") return;
          closeMenu();
          void layoutAction(key);
        });
        menuEl.append(item);
      }
      const sep1 = document.createElement("div");
      sep1.className = "mwt-menu-sep";
      sep1.setAttribute("role", "separator");
      menuEl.append(sep1);

      const collapse = document.createElement("button");
      collapse.type = "button";
      collapse.className = "mwt-menu-item";
      collapse.setAttribute("role", "menuitem");
      if (!menuLayout) collapse.setAttribute("aria-disabled", "true");
      const main = document.createElement("span");
      main.className = "mwt-menu-item-main";
      main.append(maximizeIcon(), document.createTextNode(text.collapseAll));
      collapse.append(main);
      collapse.addEventListener("click", () => {
        if (collapse.getAttribute("aria-disabled") === "true") return;
        closeMenu();
        void layoutAction("focus");
      });
      menuEl.append(collapse);

      const sep2 = document.createElement("div");
      sep2.className = "mwt-menu-sep";
      sep2.setAttribute("role", "separator");
      menuEl.append(sep2);
    }

    const groupLabel = document.createElement("div");
    groupLabel.className = "mwt-menu-label";
    groupLabel.textContent = text.headerIcon;
    menuEl.append(groupLabel);

    const radioGroup = document.createElement("div");
    radioGroup.setAttribute("role", "radiogroup");
    radioGroup.setAttribute("aria-label", text.headerIcon);
    for (const value of ["logo", "portrait"]) {
      const checked = breadcrumbIcon === value;
      const radio = document.createElement("button");
      radio.type = "button";
      radio.className = "mwt-menu-item";
      radio.setAttribute("role", "menuitemradio");
      radio.setAttribute("aria-checked", String(checked));
      const main = document.createElement("span");
      main.className = "mwt-menu-item-main";
      const label = document.createElement("span");
      label.textContent = text[value];
      main.append(makeIconImg(value), label);
      radio.append(main);
      if (checked) radio.append(checkIcon());
      radio.addEventListener("click", () => {
        closeMenu();
        setBreadcrumbIcon(value);
      });
      radioGroup.append(radio);
    }
    menuEl.append(radioGroup);
  }

  function renderWorkspace() {
    if (!workspace.isConnected && active) document.body.append(workspace);
    workspace.hidden = !active;
    if (!active) {
      closeMenu();
      return;
    }
    const text = core.useMuseMessages();
    const state = access.snapshot();
    const { hostname, failure, loading, chat } = useGuest.getState();
    const title = chat ? text[chat] : hostname;

    layoutBtn.setAttribute("aria-label", text.museLayout);
    layoutBtn.title = text.layout;
    refreshBtn.setAttribute("aria-label", text.refreshMuse);
    refreshBtn.title = text.refresh;
    refreshBtn.hidden = !state.profile;
    refreshSvg.classList.toggle("mwt-spin", Boolean(loading));

    breadcrumbList.replaceChildren();
    const rootItem = document.createElement("li");
    rootItem.className = "mwt-crumb-root";
    if (!state.profile) rootItem.setAttribute("aria-current", "page");
    const rootText = document.createElement("span");
    rootText.className = "mwt-crumb-text";
    rootText.textContent = "Muse";
    rootItem.append(makeIconImg(breadcrumbIcon), rootText);
    breadcrumbList.append(rootItem);

    if (state.profile) {
      const sep = document.createElement("li");
      sep.className = "mwt-crumb-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "/";
      const current = document.createElement("li");
      current.className = "mwt-crumb-current";
      current.setAttribute("aria-current", "page");
      const currentText = document.createElement("span");
      currentText.className = "mwt-crumb-text";
      currentText.textContent = failure ? text.failed : title || text.connecting;
      current.append(currentText);
      breadcrumbList.append(sep, current);
    }

    if (state.profile && !failure) {
      slotEl.hidden = false;
      statusEl.hidden = true;
      statusEl.replaceChildren();
    } else {
      slotEl.hidden = true;
      statusEl.hidden = false;
      statusEl.replaceChildren();
      const msg = document.createElement("p");
      if (state.profile) {
        msg.setAttribute("role", "alert");
        msg.textContent = failure === "config" ? text.configTimeout : text.pageError;
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "mwt-btn";
        retry.textContent = text.retry;
        retry.addEventListener("click", () => {
          void access.refresh();
          reloadGuest();
        });
        statusEl.append(msg, retry);
      } else if (state.denied) {
        msg.setAttribute("role", "alert");
        msg.textContent = text.denied;
        statusEl.append(msg);
      } else if (!state.ready || (!state.choice && state.defaultProfile)) {
        msg.setAttribute("role", "status");
        msg.textContent = text.connectingMuse;
        statusEl.append(msg);
      } else if (state.defaultProfile && state.environmentId) {
        msg.setAttribute("role", "alert");
        msg.textContent = text.missingProfile;
        const useDefault = document.createElement("button");
        useDefault.type = "button";
        useDefault.className = "mwt-btn";
        useDefault.textContent = text.useDefault;
        useDefault.addEventListener("click", () => {
          resetGuest();
          access.chooseDefault();
        });
        statusEl.append(msg, useDefault);
      } else {
        msg.setAttribute("role", "alert");
        msg.textContent = text.chooseDefault;
        statusEl.append(msg);
      }
    }
    positionWorkspaceAndGuest();
  }

  let observedWrapper = null;
  let observedGap = null;
  const layoutObserver = new ResizeObserver(() => positionWorkspaceAndGuest());
  layoutObserver.observe(slotEl);

  function positionWorkspaceAndGuest() {
    if (!active) return;
    const wrapper = document.querySelector('[data-slot="sidebar-wrapper"]');
    const gap = wrapper?.querySelector('[data-slot="sidebar-gap"]');
    if (wrapper !== observedWrapper) {
      if (observedWrapper) layoutObserver.unobserve(observedWrapper);
      observedWrapper = wrapper;
      if (wrapper) layoutObserver.observe(wrapper);
    }
    if (gap !== observedGap) {
      if (observedGap) layoutObserver.unobserve(observedGap);
      observedGap = gap;
      if (gap) layoutObserver.observe(gap);
    }
    const wRect = wrapper?.getBoundingClientRect() ?? {
      left: 0,
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
      width: window.innerWidth,
      height: window.innerHeight,
    };
    const gRect = gap?.getBoundingClientRect();
    const rtl = getComputedStyle(document.documentElement).direction === "rtl";
    let left = wRect.left;
    let width = wRect.width;
    if (gRect && gRect.width > 0) {
      if (rtl) {
        width = Math.max(0, gRect.left - wRect.left);
      } else {
        left = gRect.right;
        width = Math.max(0, wRect.right - gRect.right);
      }
    }
    const collapsed = wrapper?.getAttribute("data-sidebar-state") === "collapsed" || !gRect?.width;
    workspace.setAttribute("data-sidebar-collapsed", String(collapsed));
    const titlebarLeft = wrapper
      ? getComputedStyle(wrapper).getPropertyValue("--workspace-titlebar-content-left").trim()
      : "";
    if (titlebarLeft) workspace.style.setProperty("--workspace-titlebar-content-left", titlebarLeft);
    else workspace.style.removeProperty("--workspace-titlebar-content-left");
    workspace.style.left = `${Math.round(left)}px`;
    workspace.style.top = `${Math.round(wRect.top)}px`;
    workspace.style.width = `${Math.round(width)}px`;
    workspace.style.height = `${Math.round(wRect.height)}px`;

    if (!slotEl.hidden) {
      const sRect = slotEl.getBoundingClientRect();
      guestHost.style.left = `${Math.round(sRect.left)}px`;
      guestHost.style.top = `${Math.round(sRect.top)}px`;
      guestHost.style.width = `${Math.round(sRect.width)}px`;
      guestHost.style.height = `${Math.round(sRect.height)}px`;
    }
  }

  function syncAll() {
    if (active) access.optInIfUnbound();
    renderEntry();
    renderWorkspace();
    syncGuest();
    if (menuOpen) renderMenu();
  }

  core.useMuseBot.subscribe(() => renderEntry());
  useGuest.subscribe(() => {
    renderWorkspace();
    syncGuest();
    if (menuOpen) renderMenu();
  });

  const bodyObserver = new MutationObserver(() => {
    syncSidebarMount();
    if (active) positionWorkspaceAndGuest();
  });
  const htmlObserver = new MutationObserver(() => {
    renderEntry();
    renderWorkspace();
    if (menuOpen) renderMenu();
  });

  function startObservers() {
    bodyObserver.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-expanded", "value", "data-sidebar-state"],
    });
    htmlObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "lang", "dir"],
    });
    document.addEventListener("input", syncSidebarMount, true);
    window.addEventListener("resize", positionWorkspaceAndGuest);
    window.addEventListener("focus", () => void access.refresh());
    window.addEventListener("storage", (event) => {
      if (event.key === null || event.key === PROFILE_KEY) access.syncStorage();
      if (event.key === null || event.key === BREADCRUMB_KEY) {
        breadcrumbIcon = readBreadcrumbIcon();
        renderWorkspace();
        if (menuOpen) renderMenu();
      }
    });
    syncSidebarMount();
  }

  if (document.body) startObservers();
  else document.addEventListener("DOMContentLoaded", startObservers, { once: true });

  watchRouter((router) => {
    try {
      routeHandle = attachRouter(router, {
        onRouteChange: (nextActive) => {
          const entered = nextActive && !active;
          active = nextActive;
          if (entered) void access.refresh();
          syncAll();
        },
      });
      if (!routeHandle) return;
      active = routeHandle.isActive();
      void access.refresh();
      syncAll();
    } catch (error) {
      console.warn("Muse disabled: incompatible T3 router", error);
    }
  });
}

if (typeof window !== "undefined" && window.desktopBridge?.isCustomFrontend?.()) {
  mountDesktop();
}
