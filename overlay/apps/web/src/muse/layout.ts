export type MuseLayout = Record<"rail" | "chats" | "assistant", boolean | null>;
export type LayoutAction = "enter" | "read" | "focus" | "restore" | keyof MuseLayout;

// Serialized into the guest. Only state flags cross the bridge. In particular,
// never click the dock's Chat link (it can navigate away from a side chat).
export async function applyMuseLayout(
  action: LayoutAction,
  page: Pick<Location, "origin" | "pathname"> = location,
): Promise<MuseLayout | null> {
  if (page.origin !== "https://muse.ai") return null;
  const style = document.querySelector<HTMLStyleElement>("style[data-mwt-hide-rail]");
  const stop = "mwt-cancel-layout-restore";
  if (action === "enter" || action === "focus" || action === "restore")
    window.dispatchEvent(new Event(stop));
  if (action === "restore") {
    style?.remove();
    return null;
  }
  if (page.pathname !== "/" && !/^\/thread\/[^/]+\/?$/.test(page.pathname)) return null;
  const find = (name: string) =>
    document.querySelector<HTMLElement>(`[data-testid="hatch-${name}"]`);
  const shell = document.querySelector<HTMLElement>("[data-hatch-full-page-shell]");
  if (!shell?.querySelector("#hatch-chat-scroll")) return null;
  const rail = find("dock-rail");
  const dock = rail?.closest("[data-hatch-dock]");
  const width = rail?.offsetWidth || Number.parseFloat(rail?.style.width ?? "");
  const canHide =
    !!dock && width > 0 && !!getComputedStyle(shell).getPropertyValue("--hatch-shell-nav-inset");
  const pinned = () => shell.dataset.hatchSideChatsPanelPinned === "true";
  const expanded = () => find("nav-chat")?.getAttribute("aria-expanded") === "true";
  const toggle = () => window.dispatchEvent(new Event("hatch-toggle-side-chats"));
  const close = find("status-panel-close");
  const avatar = document.querySelector<HTMLElement>(
    '[data-hatch-avatar-interaction][role="button"]',
  );
  // Muse omits the pin action on narrow layouts. aria-expanded includes the
  // transient overlay and must never drive the checkmark.
  const narrow = matchMedia("(max-width: 1023px)");
  const layout: MuseLayout = {
    rail: canHide && rail?.offsetWidth ? !style : null,
    chats: !narrow.matches && rail?.offsetWidth && find("nav-chat") ? pinned() : null,
    assistant: close ? true : avatar ? false : null,
  };
  if (action === "read") return layout;

  // Navigation is custom. Muse stores Bot status as fullChatStatusPanelOpen
  // on user actions only. Keep a fallback for pages without that field.
  const prefix = "muse-with-t3:layout-";
  const load = (name: string) => {
    try {
      return localStorage.getItem(prefix + name + ":v1");
    } catch {
      return null;
    }
  };
  const save = (name: string, value: string) => {
    try {
      localStorage.setItem(prefix + name + ":v1", value);
    } catch {
      // The controls can still work for this document.
    }
  };
  const showRail = (visible: boolean) => {
    if (visible) {
      style?.remove();
    } else if (canHide && !style) {
      // The fixed composer is a sibling of the page. Keep the native panel width.
      const inset = `max(0px, calc(var(--hatch-shell-nav-inset) - ${width}px))`;
      const css = document.createElement("style");
      css.dataset.mwtHideRail = "";
      css.textContent = `
        [data-hatch-dock] { inset-inline-start: -${width}px !important; }
        [data-hatch-dock-rail] { visibility: hidden !important; }
        [data-hatch-full-page-shell] { margin-inline-start: ${inset} !important; }
        [data-hatch-shell-composer-layer] { inset-inline-start: ${inset} !important; }
      `;
      document.head.append(css);
    }
  };
  const showStatus = (visible: boolean) => {
    if (visible) {
      if (!find("status-panel-close")) avatar?.click();
    } else find("status-panel-close")?.click();
  };
  if (action === "rail" && layout.rail !== null) {
    save("rail", String(!layout.rail));
    showRail(!layout.rail);
  }
  if (action === "assistant" && layout.assistant !== null) {
    save("assistant", String(!layout.assistant));
    showStatus(!layout.assistant);
  }

  if (action === "focus" || action === "enter") {
    const collapse = action === "focus";
    const initialized = load("initialized");
    if (collapse) {
      save("rail", "false");
      save("assistant", "false");
    }
    showRail(!collapse && load("rail") === "true");
    const events = new AbortController();
    const { signal } = events;
    window.addEventListener(stop, () => events.abort(), { once: true, signal });
    let keepPin = false;
    if (collapse && close) {
      showStatus(false);
    } else {
      try {
        const state = await window.cookieStore.get("layout_state");
        if (signal.aborted || !shell.isConnected) return null;
        const native = state?.value ? JSON.parse(decodeURIComponent(state.value)) : null;
        // An explicit native pin wins over the first-run default. If several
        // accounts share a browser, err on the side of preserving a pin.
        keepPin = native?.sideChatsByUser?.some(
          (row: unknown[]) => row[2] === true && row[3] === true,
        );
        const status = native?.fullChatStatusPanelOpen;
        const saved = load("assistant");
        // After a system dismissal there may be no Close button to activate.
        // Apply an explicit Collapse all once the native panel is available.
        if (collapse || saved === "collapse") {
          save("assistant", !find("status-panel-close") && status === true ? "collapse" : "false");
          showStatus(false);
        } else {
          showStatus(typeof status === "boolean" ? status : saved === "true");
        }
      } catch {
        // Never overwrite an unknown native preference.
        keepPin = true;
      }
    }
    // A pending Collapse all is a one-shot command, never a second pin state.
    // Muse has no pin control on a narrow viewport.
    const pending = collapse || initialized === "collapse";
    if (!pending && initialized) {
      events.abort();
      return null;
    }
    if (pending) save("initialized", "collapse");
    if ((!initialized || collapse) && !pinned() && expanded()) toggle();
    const finish = () => {
      if (signal.aborted || !shell.isConnected || narrow.matches) return;
      events.abort();
      save("initialized", "1");
      if (!pinned() || (!pending && keepPin)) return;
      // Only Collapse all and first-use initialization use the divider.
      // Chromium reserves pointer id 1 for the mouse.
      const handle = find("side-chats-panel-shell")?.querySelector('[role="separator"]');
      const pointer = { bubbles: true, pointerType: "mouse", pointerId: 1, isPrimary: true };
      handle?.dispatchEvent(new PointerEvent("pointerdown", pointer));
      handle?.dispatchEvent(new PointerEvent("pointerup", pointer));
    };
    if (narrow.matches) {
      narrow.addEventListener("change", () => requestAnimationFrame(finish), { signal });
    } else finish();
  } else if (action === "chats" && layout.chats !== null) {
    // Use the native Side chat options checkbox in its own controlled menu.
    // Never select an item by position, translated text, or a global query.
    const opened = !layout.chats && !expanded();
    if (opened) toggle();
    const waitFor = async (get: () => HTMLElement | null) => {
      for (let i = 0; i < 40 && shell.isConnected; i++) {
        const node = get();
        if (node) return node;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return null;
    };
    const button = await waitFor(
      () =>
        find("side-chats-panel-shell")?.querySelector<HTMLElement>(
          '[data-testid="hatch-side-chats-options"]',
        ) ?? null,
    );
    const press = () =>
      button?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    if (button && button.getAttribute("aria-expanded") !== "true") press();
    const menu =
      button &&
      (await waitFor(() => document.getElementById(button.getAttribute("aria-controls") ?? "")));
    const options = menu?.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]');
    if (
      options?.length === 1 &&
      options[0]?.getAttribute("aria-checked") === String(layout.chats)
    ) {
      options[0].click();
    } else {
      if (button?.getAttribute("aria-expanded") === "true") press();
      if (opened && shell.isConnected && expanded() && !pinned()) toggle();
    }
  }
  return null;
}
