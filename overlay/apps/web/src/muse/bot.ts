import { create } from "zustand";
import { randomUUID } from "../lib/utils";
import { bindBotCache, type Appearance } from "./botCache";

interface Animation {
  url: string;
  loop: boolean;
  time: number;
}

interface Bot {
  appearance?: Appearance;
  staticPortrait?: string;
  name: string;
  portrait: string | null;
  animation?: Animation;
  idle?: Animation;
}

type Saved = { name: string } & Partial<
  Record<Appearance | "legacy", Pick<Bot, "portrait" | "idle" | "staticPortrait">>
>;

const createBotStore = () =>
  create<{ bot: Bot | null; cached: Saved | null }>(() => ({ bot: null, cached: null }));
export const useMuseBot: ReturnType<typeof createBotStore> =
  import.meta.hot?.data.museBot ?? createBotStore();
if (import.meta.hot) import.meta.hot.data.museBot = useMuseBot;

export function profileBot(environment: string, profile: string) {
  const urls = new Map<Blob, Animation>();
  return bindBotCache([environment, profile], (saved) => {
    const cached: Saved | null = saved && { name: saved.name };
    const used = new Set<Blob>();
    for (const mode of ["light", "dark", "legacy"] as const) {
      const media = saved?.[mode];
      if (!media || !cached) continue;
      const { portrait, idle } = media;
      cached[mode] = { portrait };
      if (media.source && portrait) cached[mode].staticPortrait = portrait;
      if (!idle) continue;
      used.add(idle);
      let animation = urls.get(idle);
      if (!animation) {
        animation = { url: URL.createObjectURL(idle), loop: true, time: 0 };
        urls.set(idle, animation);
      }
      cached[mode].idle = animation;
    }
    useMuseBot.setState({ cached });
    for (const [blob, animation] of urls) {
      if (used.has(blob)) continue;
      URL.revokeObjectURL(animation.url);
      urls.delete(blob);
    }
  });
}

type Header = {
  appearance: Appearance;
  key: string;
  name: string;
  portrait: string | null;
  still: boolean;
  icon: string | null;
  idleCandidate: boolean;
  clip: { id: string; loop: boolean; time: number; bytes?: ArrayBuffer } | null;
};

// Runs in the guest. Only report the presence of the official sign-in field
// or a hydrated conversation. Never inspect form values or chat content.
export function readMuseSession(previous: string, stop: string, origin = location.origin) {
  if (origin !== "https://muse.ai") return null;
  return new Promise<"chat" | "login" | null>((resolve) => {
    const observer = new MutationObserver(check);
    const cancel = () => finish(null);
    function finish(state: "chat" | "login" | null) {
      observer.disconnect();
      window.removeEventListener(stop, cancel);
      resolve(state);
    }
    function check() {
      if (document.getElementById("hatch-chat-scroll")) {
        if (
          previous !== "chat" &&
          document.querySelector("textarea[data-hatch-composer-prehydration-input]")
        ) {
          finish("chat");
        }
        return;
      }
      if (
        previous !== "login" &&
        !document.querySelector("[data-hatch-dock-rail]") &&
        document.querySelector('input[autocomplete~="username"][inputmode="email"]')
      ) {
        finish("login");
      }
    }
    window.addEventListener(stop, cancel);
    observer.observe(document, { subtree: true, childList: true });
    check();
  });
}

// Self-contained in Muse's document. Wait for its current layer to change, not
// each video frame. Ignore the hidden "next" layer during a crossfade.
export async function readBotHeader(
  previous = "",
  cached: string[] = [],
  origin: string | null = null,
  stopEvent = "mwt-stop-avatar",
): Promise<Header | null> {
  if ((origin ?? location.origin) !== "https://muse.ai") return null;
  type Media = HTMLImageElement | HTMLVideoElement;
  let host = document.querySelector("[data-hatch-avatar-host]");
  const current = () => {
    if (!host?.isConnected) host = document.querySelector("[data-hatch-avatar-host]");
    const avatar = host?.querySelector(
      '[data-hatch-avatar-interaction][role="button"]:not([data-hatch-avatar-accessory])',
    );
    const name =
      host?.querySelector("[data-hatch-avatar-accessory]")?.getAttribute("aria-label")?.trim() ||
      avatar?.getAttribute("aria-label")?.trim();
    if (!avatar || !name || name.length > 128) return null;
    const media = avatar.querySelector<Media>(
      'img[data-hatch-avatar-layer][data-hatch-avatar-slot="current"],video[data-hatch-avatar-layer][data-hatch-avatar-slot="current"]',
    );
    const video = media instanceof HTMLVideoElement;
    // Image dimensions can arrive before the pixels. Keep the load event
    // observable even when the incoming static layer already has a width.
    const ready = video
      ? media.readyState >= 2
      : !!(media?.complete && media.naturalWidth && media.naturalHeight);
    const src = media?.currentSrc ?? "";
    const id = src.startsWith("blob:https://muse.ai/")
      ? src.slice("blob:https://muse.ai/".length)
      : "";
    // A ready image can replace another without a loading state. Keep the
    // last (possibly signed) URL in this guest document and send only its revision.
    let sourceKey: string | number = id;
    if (!video && ready && !id) {
      const slot = Symbol.for("mwt-avatar-source");
      const guest = document as Document & { [slot]?: { src: string; revision: number } };
      const source = (guest[slot] ??= { src: "", revision: 0 });
      if (source.src !== src) {
        source.src = src;
        source.revision++;
      }
      sourceKey = source.revision;
    }
    // Muse pauses its video when the chat is parked behind another T3 thread.
    // Keep loops running in the sidebar, then re-align when Muse resumes.
    const play = video && ready && (media.loop || !media.paused);
    // In the chat header the normal resting loop has a name-only pill.
    // Waking, work and connection states add a second row. Do not depend on
    // translated labels or treat the last looping video as the idle clip.
    const pill = host?.querySelector('[data-hatch-avatar-accessory="status-pill"]');
    const status = host?.querySelector("[data-hatch-connection-status-announcer]");
    const idleCandidate =
      video &&
      ready &&
      media.loop &&
      !media.paused &&
      host?.getAttribute("data-hatch-avatar-display-stage") === "chat-nav" &&
      pill?.textContent?.trim() === name &&
      status?.textContent?.trim() === "" &&
      !avatar.querySelector('[data-hatch-avatar-slot="next"]');
    // Muse renders the unbadged favicon from its static portrait even while
    // a video occupies the chat header. Only accept a small inline PNG.
    const href = document.getElementById("hatch-dynamic-base-favicon")?.getAttribute("href");
    const icon =
      href && href.length < 12000 && href.startsWith("data:image/png;base64,") ? href : null;
    const key = JSON.stringify([
      name,
      sourceKey,
      media?.tagName,
      ready,
      video && media.paused,
      video && media.loop,
      idleCandidate,
      icon,
    ]);
    // The hidden guest can keep its old theme until it is shown. Tag the
    // media with Muse's own appearance, never the host's requested mode.
    const appearance: Appearance = document.documentElement.classList.contains("dark")
      ? "dark"
      : "light";
    return { key, name, media, play, id, ready, idleCandidate, appearance, icon };
  };

  const layer = await new Promise<ReturnType<typeof current>>((resolve) => {
    const events = ["load", "loadeddata", "playing", "pause", "ended"];
    const observer = new MutationObserver((changes) => {
      if (
        !host?.isConnected ||
        changes.some(({ target }) => host?.contains(target) || document.head.contains(target))
      )
        check();
    });
    const stop = () => finish(null);
    function finish(value: ReturnType<typeof current>) {
      observer.disconnect();
      window.removeEventListener(stopEvent, stop);
      for (const event of events) document.removeEventListener(event, check, true);
      resolve(value);
    }
    function check(event?: Event) {
      if (event && event.target instanceof Node && !host?.contains(event.target)) return;
      const next = current();
      if (next && next.key !== previous) finish(next);
    }
    window.addEventListener(stopEvent, stop);
    for (const event of events) document.addEventListener(event, check, true);
    observer.observe(document.head, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href"],
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "data-hatch-avatar-display-stage",
        "data-hatch-avatar-slot",
        "aria-label",
        "src",
        "loop",
      ],
    });
    check();
  });
  if (!layer) return null;
  const { key, name, media, ready, play, id } = layer;
  const result: Header = {
    key,
    name,
    portrait: null,
    clip: null,
    appearance: layer.appearance,
    still: media instanceof HTMLImageElement,
    icon: layer.icon,
    idleCandidate: layer.idleCandidate,
  };
  if (!media || !ready) return result;
  try {
    if (media instanceof HTMLImageElement) {
      await media.decode();
      if (!media.isConnected || current()?.key !== key) return result;
    }
    const [width, height] =
      media instanceof HTMLImageElement
        ? [media.naturalWidth, media.naturalHeight]
        : [media.videoWidth, media.videoHeight];
    const size = Math.min(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 112;
    const context = canvas.getContext("2d");
    if (context && size) {
      context.drawImage(media, (width - size) / 2, (height - size) / 2, size, size, 0, 0, 112, 112);
      // A parked WebView can yield a transparent frame during a layer switch.
      // Inspect only the thumbnail on state changes, never the playback loop.
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      if (data.some((value, index) => index % 4 === 3 && value > 0)) {
        result.portrait = canvas.toDataURL("image/png");
      }
    }
  } catch {
    // A missing poster must not prevent playback of the actual clip.
  }
  try {
    if (
      play &&
      media instanceof HTMLVideoElement &&
      id &&
      media.currentSrc === "blob:https://muse.ai/" + id
    ) {
      const clip = { id, loop: media.loop, time: media.currentTime };
      if (cached.includes(id)) result.clip = clip;
      else {
        // Fetch only a local, already rendered avatar. No media URL or credentials leave Muse.
        const blob = await (await fetch(media.currentSrc, { redirect: "error" })).blob();
        if (blob.type === "video/mp4" && blob.size > 0 && blob.size <= 4 * 1024 * 1024) {
          result.clip = { ...clip, bytes: await blob.arrayBuffer() };
        }
      }
    }
  } catch {
    // A revoked URL or an unreadable frame must not block later transitions.
  }
  return result;
}

export function watchBotHeader(
  guest: HTMLElementTagNameMap["webview"],
  cache?: ReturnType<typeof profileBot>,
) {
  const clips = new Map<string, { url: string; blob: Blob; appearance: Appearance }>();
  let idleId: string | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let cancel: (() => void) | undefined;
  async function follow(instance: number, stopEvent: string) {
    let previous = "";
    for (;;) {
      if (instance !== generation) return;
      const args = JSON.stringify([previous, [...clips.keys()], null, stopEvent]);
      const next = (await guest.executeJavaScript(
        `(${readBotHeader.toString()})(...${args})`,
      )) as Header | null;
      if (instance !== generation || !next || next.key === previous) return;
      previous = next.key;
      clearTimeout(settleTimer);
      const { name, portrait, clip } = next;
      const last = useMuseBot.getState().bot;
      if (
        clip?.bytes instanceof ArrayBuffer &&
        clip.bytes.byteLength > 0 &&
        clip.bytes.byteLength <= 4 * 1024 * 1024 &&
        !clips.has(clip.id)
      ) {
        const blob = new Blob([clip.bytes], { type: "video/mp4" });
        clips.set(clip.id, { url: URL.createObjectURL(blob), blob, appearance: next.appearance });
        if (clips.size > 5) {
          // Reserve one of the five slots for the confirmed resting loop.
          const oldest = [...clips.keys()].find((id) => id !== idleId)!;
          URL.revokeObjectURL(clips.get(oldest)!.url);
          clips.delete(oldest);
        }
      }
      const media = clip && clips.get(clip.id);
      const url = media?.url;
      // Pausing the outgoing video can coincide with a theme change.
      const appearance = media?.appearance ?? next.appearance;
      // A newly selected video can have a transparent first frame. Keep the
      // previous still underneath it, but always apply a valid video change.
      // A provisional label without media must not replace the saved identity.
      if (!portrait && !url) continue;
      const same = last?.name === name && last.appearance === appearance;
      if (!same) idleId = undefined;
      if (last?.name !== name) void cache?.remember(name, appearance, null);
      const bot: Bot = { name, appearance, portrait: portrait ?? (same ? last.portrait : null) };
      if (next.icon && appearance === next.appearance) bot.staticPortrait = next.icon;
      if (url && clip) bot.animation = { url, loop: clip.loop, time: clip.time };
      if (idleId && last?.idle) bot.idle = last.idle;
      if (next.still && portrait && cache) {
        // On cold start Muse may briefly display the previous theme's image
        // before resolving the current avatar. Keep that flash out of storage.
        settleTimer = setTimeout(() => {
          if (generation === instance && useMuseBot.getState().bot === bot) {
            void cache.remember(name, appearance, portrait);
          }
        }, 2500);
      } else if (
        next.idleCandidate &&
        clip?.loop &&
        bot.animation &&
        (idleId !== clip.id || (bot.staticPortrait && bot.staticPortrait !== last?.staticPortrait))
      ) {
        const animation = bot.animation;
        // Let the wake-up crossfade settle before replacing a known idle loop.
        settleTimer = setTimeout(() => {
          if (generation !== instance || useMuseBot.getState().bot !== bot) return;
          idleId = clip.id;
          void cache?.remember(name, appearance, null, media?.blob, bot.staticPortrait);
          useMuseBot.setState({ bot: { ...bot, idle: animation } });
        }, 1200);
      }
      useMuseBot.setState({ bot });
    }
  }
  // Resample on return even when Muse reused the same video element and URL.
  // Keep the cache, and cancel only this reader's pending observer.
  function refresh() {
    clearTimeout(settleTimer);
    cancel?.();
    const stopEvent = "mwt-stop-avatar-" + randomUUID();
    cancel = () => {
      if (guest.isConnected) {
        void guest
          .executeJavaScript(`window.dispatchEvent(new Event("${stopEvent}"))`)
          .catch(() => {});
      }
    };
    void follow(++generation, stopEvent).catch(() => {
      // Navigation destroys the old document. Focus or the next mount starts a fresh read.
    });
  }
  refresh();
  guest.addEventListener("focus", refresh);
  guest.addEventListener("mwt-show-chat", refresh);
  return () => {
    generation++;
    clearTimeout(settleTimer);
    guest.removeEventListener("focus", refresh);
    guest.removeEventListener("mwt-show-chat", refresh);
    cancel?.();
    const bot = useMuseBot.getState().bot;
    if (
      bot &&
      [...clips.values()].some(({ url }) => url === bot.animation?.url || url === bot.idle?.url)
    ) {
      useMuseBot.setState({
        bot: {
          name: bot.name,
          portrait: bot.portrait,
          ...(bot.appearance && { appearance: bot.appearance }),
        },
      });
    }
    for (const { url } of clips.values()) URL.revokeObjectURL(url);
    clips.clear();
  };
}
