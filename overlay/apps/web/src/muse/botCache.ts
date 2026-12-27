// Owned by the T3 frontend, not by the embedded site. Never store a guest
// URL, connection status, active animation, or credentials.
export type Appearance = "light" | "dark";
interface Media {
  // Untagged portraits in earlier records may be frames captured from a video.
  source?: "image" | "icon";
  portrait: string | null;
  idle: Blob | null;
}

interface CachedBot {
  name: string;
  light?: Media;
  dark?: Media;
  // Pre-theme records have no reliable appearance. Retire them on the first new Idle.
  legacy?: Media;
}

function media(value: Media): Media {
  const { portrait, idle } = value;
  return {
    ...(value.source === "image" || value.source === "icon" ? { source: value.source } : {}),
    portrait:
      typeof portrait === "string" &&
      portrait.startsWith("data:image/png;base64,") &&
      portrait.length < 100_000
        ? portrait
        : null,
    idle:
      idle instanceof Blob &&
      idle.type === "video/mp4" &&
      idle.size > 0 &&
      idle.size <= 4 * 1024 * 1024
        ? idle
        : null,
  };
}

type ProfileKey = [environment: string, profile: string];

export async function botRecord(
  key: ProfileKey,
  value?: CachedBot | null,
): Promise<CachedBot | null> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("muse-with-t3:avatars", 1);
    request.addEventListener("upgradeneeded", () => request.result.createObjectStore("profiles"));
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
  try {
    return await new Promise<CachedBot | null>((resolve, reject) => {
      const tx = db.transaction("profiles", value === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("profiles");
      const read = value === undefined ? store.get(key) : null;
      if (value === null) store.delete(key);
      else if (value) store.put(value, key);
      tx.addEventListener("abort", () => reject(tx.error));
      tx.addEventListener("complete", () => {
        const row = read?.result as (CachedBot & Partial<Media>) | undefined;
        if (!row || typeof row.name !== "string" || !row.name.trim() || row.name.length > 128) {
          resolve(null);
          return;
        }
        const saved: CachedBot = { name: row.name };
        if (row.light) saved.light = media(row.light);
        if (row.dark) saved.dark = media(row.dark);
        const legacy =
          row.legacy ??
          ("portrait" in row
            ? { portrait: row.portrait ?? null, idle: row.idle ?? null }
            : undefined);
        if (legacy) saved.legacy = media(legacy);
        resolve(saved);
      });
    });
  } finally {
    db.close();
  }
}

// Re-opening the same avatar can create a fresh blob URL. Compare only when
// confirming an idle clip, never on a playback frame.
async function sameVideo(before: Blob, after: Blob): Promise<boolean> {
  if (before === after) return true;
  if (before.size !== after.size) return false;
  const [a, b] = await Promise.all([before.arrayBuffer(), after.arrayBuffer()]);
  const bytes = new Uint8Array(b);
  return new Uint8Array(a).every((value, i) => value === bytes[i]);
}

// One binding per persistent guest. Serialize the initial read, updates and
// logout so a late read cannot resurrect a cleared identity.
export function bindBotCache(key: ProfileKey, show: (bot: CachedBot | null) => void) {
  let disposed = false;
  let epoch = 0;
  let saved: CachedBot | null = null;
  let pending = botRecord(key)
    .then((bot) => {
      if (epoch === 0 && bot) {
        saved = bot;
        if (!disposed) show(bot);
      }
    })
    .catch(() => {});
  return {
    remember(
      name: string,
      appearance: Appearance,
      still: string | null,
      idle?: Blob,
      icon?: string | null,
    ) {
      const current = epoch;
      pending = pending
        .then(async () => {
          if (current !== epoch) return;
          let currentBot: CachedBot = saved?.name === name ? saved : { name };
          let old = currentBot[appearance];
          // A user can change the character without changing its display name.
          // The previous theme must not resurrect the superseded character.
          const changedImage = still && old?.source === "image" && old.portrait !== still;
          const changedVideo = idle && old?.idle && !(await sameVideo(old.idle, idle));
          if (current !== epoch) return;
          if (changedImage || changedVideo) {
            currentBot = { name };
            old = undefined;
          }
          const image = still ?? (old?.source === "image" ? old.portrait : null);
          const portrait = image ?? icon ?? old?.portrait ?? null;
          const source = image ? "image" : icon ? "icon" : old?.source;
          const loop = old?.idle ?? idle ?? null;
          if (old && old.portrait === portrait && old.idle === loop && old.source === source)
            return;
          saved = {
            ...currentBot,
            [appearance]: { portrait, idle: loop, ...(source && { source }) },
          };
          if (idle) delete saved.legacy;
          if (!disposed) show(saved);
          await botRecord(key, saved);
        })
        .catch(() => {});
      return pending;
    },
    clear() {
      epoch++;
      saved = null;
      show(null);
      pending = pending
        .then(async () => {
          await botRecord(key, null);
        })
        .catch(() => {});
      return pending;
    },
    dispose() {
      disposed = true;
      show(null);
    },
  };
}
