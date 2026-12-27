import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import { beforeAll, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { randomUUID } from "../lib/utils";
import { profileBot, readBotHeader, readMuseSession, useMuseBot, watchBotHeader } from "./bot";
import { botRecord } from "./botCache";
import { applyMuseLayout } from "./layout";
import { profileFor } from "./profile";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSession, readEnvironmentScopeDenied } from "../state/session";
import { AppRoot } from "~/AppRoot";
import { getThemeSnapshot, setAppearanceMode } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import { startI18n, whenLocaleReady } from "~/i18n/runtime";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { render } from "../../test/render";

beforeAll(startI18n);

async function changeLanguage(language: string) {
  __setClientSettingsForTests({ ...getClientSettings(), language });
  // The test setter doesn't notify subscribers. Ask T3 to resolve its setting again.
  window.dispatchEvent(new Event("languagechange"));
  await whenLocaleReady();
}

// The built-in openApp helper was added after the first custom-frontend release.
async function openApp(route: string, settings = DEFAULT_CLIENT_SETTINGS) {
  const history = createMemoryHistory({ initialEntries: [route] });
  __setClientSettingsForTests({
    ...settings,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(history);
  await router.load();
  const screen = await render(<AppRoot router={router} />, { router: false, locale: false });
  return { ...screen, router };
}

const binding = "muse-with-t3:profile:v1";
const currentGuest = () =>
  document.querySelector<HTMLElementTagNameMap["webview"]>("#browser-surface-muse-with-t3 webview");

// Keep the real T3 UI, routing and profile storage. Chromium has no Electron
// webview implementation, so stand in for the preview bridge only in these flows.
const desktop = vi.hoisted(() => ({ enabled: false, partition: "persist:muse-test" }));
vi.mock("../env", () => ({
  isElectron: true,
}));
vi.mock("../browser/previewWebviewConfigState", () => ({
  usePreviewWebviewConfig: () =>
    desktop.enabled
      ? {
          partition: desktop.partition,
          webPreferences: "contextIsolation=yes",
        }
      : null,
}));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [driver, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...driver, layer: Layer.succeed(driver.ConnectionDriver, fakeDriver) };
});

it("opens Muse directly on the first sidebar click and remembers the T3 default", async () => {
  using _ = installFakeEnvironment([threadWithHistory("first-visit", 1)]);
  await page.viewport(1280, 800);
  localStorage.removeItem(binding);
  desktop.enabled = true;
  try {
    await using screen = await openApp("/", {
      ...DEFAULT_CLIENT_SETTINGS,
      browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
      browserDefaultProfileId: "work",
    });
    const entry = screen.getByRole("button", { name: "Muse", exact: true });
    await expect.element(entry).toBeVisible();
    expect(currentGuest()).toBeNull();
    expect(localStorage.getItem(binding)).toBeNull();
    await entry.click();
    await vi.waitFor(() => expect(currentGuest()?.getAttribute("src")).toBe("https://muse.ai/"));
    expect(screen.router.state.location.pathname).toBe("/muse");
    expect(JSON.parse(localStorage.getItem(binding)!)).toEqual({
      environmentId: ENVIRONMENT_ID,
      profileId: "work",
    });
    await expect.element(screen.getByRole("navigation", { name: "Muse" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "T3 browser profile" }).query()).toBeNull();
    for (const name of ["Open Muse", "Switch profile", "Auto-reply", "T3 thread"]) {
      expect(screen.getByRole("button", { name, exact: true }).query()).toBeNull();
    }
  } finally {
    desktop.enabled = false;
    localStorage.removeItem(binding);
  }
}, 30000);

it("shows a denied preview scope without binding a profile or opening Muse", async () => {
  using _ = installFakeEnvironment([]);
  const sessionAtom = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  const fetchFixture = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await fetchFixture(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname !== "/api/auth/session") return response;
    const session = await response.json();
    return Response.json({ ...session, scopes: ["orchestration:read"] });
  };
  localStorage.removeItem(binding);
  desktop.enabled = true;
  try {
    await using screen = await openApp("/");
    // The test environment keeps its session across remounts.
    appAtomRegistry.refresh(sessionAtom);
    await vi.waitFor(() =>
      expect(readEnvironmentScopeDenied(ENVIRONMENT_ID, AuthPreviewOperateScope)).toBe(true),
    );
    await screen.getByRole("button", { name: "Muse", exact: true }).click();
    await expect.element(screen.getByText(/doesn’t allow browser previews/)).toBeVisible();
    await changeLanguage("zh");
    await expect.element(screen.getByText(/没有浏览器预览权限/)).toBeVisible();
    expect(currentGuest()).toBeNull();
    expect(localStorage.getItem(binding)).toBeNull();
    globalThis.fetch = fetchFixture;
    appAtomRegistry.refresh(sessionAtom);
    await vi.waitFor(() => expect(currentGuest()?.getAttribute("src")).toBe("https://muse.ai/"));
  } finally {
    globalThis.fetch = fetchFixture;
    desktop.enabled = false;
    localStorage.removeItem(binding);
    await changeLanguage("en");
  }
}, 30000);

it("explains a missing preview config and retries with the same profile", async () => {
  using _ = installFakeEnvironment([]);
  localStorage.removeItem(binding);
  desktop.enabled = false;
  try {
    await using screen = await openApp("/muse");
    await expect
      .element(screen.getByText(/Timed out waiting for T3/), { timeout: 20000 })
      .toBeVisible();
    expect(currentGuest()).toBeNull();
    await changeLanguage("zh");
    await expect.element(screen.getByText(/预览配置超时/)).toBeVisible();
    await changeLanguage("en");
    const saved = localStorage.getItem(binding);
    desktop.enabled = true;
    await screen.getByRole("button", { name: "Retry" }).click();
    await vi.waitFor(() => expect(currentGuest()?.getAttribute("src")).toBe("https://muse.ai/"));
    expect(localStorage.getItem(binding)).toBe(saved);
  } finally {
    desktop.enabled = false;
    localStorage.removeItem(binding);
    await changeLanguage("en");
  }
}, 30000);

it("does not silently switch accounts when an existing profile disappears", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  desktop.enabled = true;
  localStorage.setItem(
    binding,
    JSON.stringify({ environmentId: ENVIRONMENT_ID, profileId: "removed" }),
  );
  try {
    await using screen = await openApp("/muse");
    const recover = screen.getByRole("button", { name: "Use T3’s default profile" });
    await expect.element(recover).toBeVisible();
    expect(currentGuest()).toBeNull();
    await changeLanguage("zh");
    await expect.element(screen.getByText("原来的浏览器配置已不可用。")).toBeVisible();
    await screen.getByRole("button", { name: "使用 T3 默认配置" }).click();
    await vi.waitFor(() => expect(currentGuest()?.getAttribute("src")).toBe("https://muse.ai/"));
    expect(JSON.parse(localStorage.getItem(binding)!).profileId).toBe("default");
  } finally {
    desktop.enabled = false;
    localStorage.removeItem(binding);
    await changeLanguage("en");
  }
}, 30000);

it("limits thread colors and clicks to the centered Muse button even with a parked side chat", async () => {
  const thread = { ...threadWithHistory("row-check", 1), title: "Example thread" };
  using _ = installFakeEnvironment([thread]);
  await page.viewport(1280, 800);
  const original = getThemeSnapshot().appearanceMode;
  desktop.enabled = true;
  localStorage.removeItem(binding);
  try {
    const path = `/${ENVIRONMENT_ID}/${thread.id}`;
    await using screen = await openApp(path);
    const entry = screen.getByRole("button", { name: "Muse", exact: true });
    const row = screen.getByRole("button", { name: /^Example thread/ });
    const home = screen.getByRole("link", { name: "T3 Code home" });
    const surface = (element: Element) => {
      const { backgroundColor, boxShadow } = getComputedStyle(element);
      return { backgroundColor, boxShadow };
    };
    for (const theme of ["light", "dark"] as const) {
      setAppearanceMode(theme);
      await expect.element(row).toHaveAttribute("aria-current", "page");
      await home.hover();
      const current = surface(row.element());
      const normal = surface(entry.element());
      const wrapper = entry.element().parentElement!;
      const { width, height } = wrapper.getBoundingClientRect();
      for (const x of [4, width - 4]) {
        await page.elementLocator(wrapper).click({ position: { x, y: height / 2 } });
        expect(entry.element().matches(":hover")).toBe(false);
        expect(surface(entry.element())).toEqual(normal);
        expect(screen.router.state.location.pathname).toBe(path);
      }
      await row.hover();
      expect(surface(row.element())).toEqual(current);
      await entry.hover();
      const hovered = surface(entry.element());
      expect(hovered.backgroundColor).not.toBe(normal.backgroundColor);
      await entry.click();
      await expect.element(entry).toHaveAttribute("aria-current", "page");
      expect(surface(entry.element())).toEqual(current);
      await home.hover();
      expect(surface(entry.element())).toEqual(current);
      expect(surface(row.element())).toEqual(normal);
      await vi.waitFor(() => expect(currentGuest()).not.toBeNull());
      const guest = currentGuest()!;
      Object.assign(guest, { getURL: () => "https://muse.ai/thread/sample" });
      guest.dispatchEvent(new Event("did-navigate-in-page"));
      await expect.element(screen.getByText("Side chat", { exact: true })).toBeVisible();
      expect(surface(entry.element())).toEqual(current);
      await row.hover();
      expect(surface(row.element())).toEqual(hovered);
      await row.click();
      await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(path));
      await vi.waitFor(() => expect(guest.parentElement?.getAttribute("aria-hidden")).toBe("true"));
      expect(currentGuest()).toBe(guest);
      await expect.element(entry).not.toHaveAttribute("aria-current", "page");
      expect(surface(entry.element())).toEqual(normal);
    }
  } finally {
    desktop.enabled = false;
    localStorage.removeItem(binding);
    setAppearanceMode(original);
  }
}, 30000);

it("scales the sidebar avatar within bounds while the breadcrumb stays a small still", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  await using screen = await openApp("/muse");
  const entry = screen.getByRole("button", { name: "Muse", exact: true });
  await expect.element(entry).toBeVisible();
  const button = entry.element();
  const sidebar = button.closest<HTMLElement>('[data-slot="sidebar-wrapper"]')!;
  const nav = screen.getByRole("navigation", { name: "Muse" }).element();
  const image = button.querySelector("img")!;
  const video = button.querySelector("video")!;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  expect(button.querySelector("svg")).toBeNull();
  expect(nav.querySelector("video")).toBeNull();
  const original = sidebar.style.getPropertyValue("--sidebar-width");
  try {
    for (const [width, expected] of [
      [13, 4],
      [16, 4],
      [19, 4.56],
      [24, 5],
    ] as const) {
      sidebar.style.setProperty("--sidebar-width", width + "rem");
      const rect = image.getBoundingClientRect();
      expect(rect.width / rem).toBeCloseTo(expected, 2);
      expect(rect.height).toBe(rect.width);
      const tile = button.getBoundingClientRect();
      const wrapper = button.parentElement!.getBoundingClientRect();
      expect(tile.width).toBeCloseTo(rect.width + 2 * rem);
      expect(tile.left - wrapper.left).toBeCloseTo(wrapper.right - tile.right, 1);
      expect(video.getBoundingClientRect().width).toBe(rect.width);
      expect(nav.querySelector("img")!.getBoundingClientRect().width / rem).toBeCloseTo(0.875, 2);
    }
  } finally {
    sidebar.style.setProperty("--sidebar-width", original);
  }
}, 30000);

it("keeps the exact persistent profile across a default change and fails closed on removal", () => {
  const profiles = [
    { id: "personal", name: "Work", kind: "persistent" },
    { id: "other", name: "Work", kind: "persistent" },
    { id: "incognito", name: "Private", kind: "incognito" },
  ] as const;
  const saved = { environmentId: ENVIRONMENT_ID, profileId: "personal" };
  expect(profileFor(saved, ENVIRONMENT_ID, profiles)).toEqual(profiles[0]);
  expect(profileFor(saved, ENVIRONMENT_ID, profiles.slice(1))).toBeUndefined();
  expect(profileFor(saved, EnvironmentId.make("other"), profiles)).toBeUndefined();
  expect(
    profileFor({ ...saved, profileId: "incognito" }, ENVIRONMENT_ID, profiles),
  ).toBeUndefined();
});

it("collapses only the Muse chrome and keeps a side chat, its draft and native controls usable", async () => {
  await page.viewport(1280, 800);
  const key = "muse-with-t3:layout-initialized:v1";
  const clearLayout = () => {
    for (const name of [key, "muse-with-t3:layout-rail:v1", "muse-with-t3:layout-assistant:v1"])
      localStorage.removeItem(name);
  };
  clearLayout();
  const url = new URL("https://muse.ai/thread/fixture");
  const fixture = document.createElement("div");
  fixture.style.setProperty("--hatch-shell-nav-inset", "78px");
  fixture.innerHTML = `
    <div data-hatch-dock style="position:absolute;left:0">
      <div data-hatch-dock-rail data-testid="hatch-dock-rail" style="width:78px">
        <a data-testid="hatch-nav-chat" aria-expanded="true"></a>
      </div>
      <div data-testid="hatch-side-chats-open-drag-handle"></div>
      <div data-testid="hatch-side-chats-panel-shell">
        <button data-testid="hatch-side-chats-options"></button>
        <div role="separator"></div>
      </div>
    </div>
    <div data-hatch-full-page-shell style="margin-inline-start:var(--hatch-shell-nav-inset)">
      <div id="hatch-chat-scroll"></div>
      <button data-testid="hatch-chat-switcher-trigger"></button>
      <button data-hatch-avatar-interaction></button>
      <button data-testid="hatch-status-panel-close"></button>
    </div>
    <div data-hatch-shell-composer-layer style="position:fixed;left:78px"><textarea>unsent</textarea></div>`;
  document.body.appendChild(fixture);
  const nav = fixture.querySelector("a")!;
  const shell = fixture.querySelector<HTMLElement>("[data-hatch-full-page-shell]")!;
  const composer = fixture.querySelector<HTMLElement>("[data-hatch-shell-composer-layer]")!;
  const close = fixture.querySelector<HTMLButtonElement>("[data-testid=hatch-status-panel-close]")!;
  const avatar = fixture.querySelector<HTMLButtonElement>("[data-hatch-avatar-interaction]")!;
  avatar.setAttribute("role", "button");
  close.addEventListener("click", () => close.remove());
  avatar.addEventListener("click", () => shell.append(close));
  const options = fixture.querySelector<HTMLButtonElement>(
    "[data-testid=hatch-side-chats-options]",
  )!;
  const pin = (value: boolean, open = true) => {
    shell.dataset.hatchSideChatsPanelPinned = String(value);
    nav.setAttribute("aria-expanded", String(open));
    fixture.style.setProperty("--hatch-shell-nav-inset", value ? "318px" : "78px");
  };
  const divider = fixture.querySelector<HTMLElement>('[role="separator"]')!;
  divider.addEventListener("pointerdown", (event) => {
    divider.setPointerCapture(event.pointerId);
    document.addEventListener("pointerup", () => pin(false, false), { once: true });
  });
  options.addEventListener("keydown", ({ key }) => {
    if (key !== "Enter") return;
    const menu = document.createElement("div");
    menu.id = "fixture-menu";
    const checked = shell.dataset.hatchSideChatsPanelPinned === "true";
    menu.innerHTML = `<button role="menuitemcheckbox" aria-checked="${checked}"></button>`;
    menu.firstElementChild!.addEventListener("click", () => {
      pin(!checked);
      options.removeAttribute("aria-controls");
      menu.remove();
    });
    options.setAttribute("aria-controls", menu.id);
    fixture.append(menu);
  });
  const toggle = () =>
    nav.setAttribute("aria-expanded", String(nav.getAttribute("aria-expanded") !== "true"));
  window.addEventListener("hatch-toggle-side-chats", toggle);
  try {
    await applyMuseLayout("focus", new URL("https://other.example/"));
    expect(await applyMuseLayout("read", url)).toEqual({
      rail: true,
      chats: false,
      assistant: true,
    });
    await applyMuseLayout("enter", url);
    expect(nav.getAttribute("aria-expanded")).toBe("false");
    expect(await applyMuseLayout("read", url)).toEqual({
      rail: false,
      chats: false,
      assistant: false,
    });
    expect(getComputedStyle(shell).marginInlineStart).toBe("0px");
    expect(getComputedStyle(composer).left).toBe("0px");
    // Pointer movement alone must never dispatch Muse's toggle in either direction.
    const move = (node: Element, type: string) =>
      node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
    const trigger = fixture.querySelector("[data-testid=hatch-chat-switcher-trigger]")!;
    const edge = fixture.querySelector("[data-testid=hatch-side-chats-open-drag-handle]")!;
    for (const target of [trigger, edge, nav]) {
      move(target, "pointerover");
      await new Promise((resolve) => setTimeout(resolve, 230));
      expect(nav.getAttribute("aria-expanded")).toBe("false");
      move(target, "pointerout");
    }
    toggle();
    move(options, "pointerout");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(nav.getAttribute("aria-expanded")).toBe("true");
    expect((await applyMuseLayout("read", url))?.chats).toBe(false);
    toggle();
    await applyMuseLayout("chats", url);
    await applyMuseLayout("assistant", url);
    await applyMuseLayout("enter", url);
    expect(getComputedStyle(shell).marginInlineStart).toBe("240px");
    expect(getComputedStyle(composer).left).toBe("240px");
    expect(await applyMuseLayout("read", url)).toEqual({
      rail: false,
      chats: true,
      assistant: true,
    });
    await applyMuseLayout("rail", url);
    expect((await applyMuseLayout("read", url))?.rail).toBe(true);
    await applyMuseLayout("chats", url);
    // Native unpin keeps the overlay open. The switch must not click the divider.
    expect(nav.getAttribute("aria-expanded")).toBe("true");
    expect((await applyMuseLayout("read", url))?.chats).toBe(false);
    pin(true);
    expect((await applyMuseLayout("read", url))?.chats).toBe(true);
    pin(false);
    expect((await applyMuseLayout("read", url))?.chats).toBe(false);
    await applyMuseLayout("chats", url);
    expect((await applyMuseLayout("read", url))?.chats).toBe(true);
    close.remove();
    await applyMuseLayout("enter", new URL("https://muse.ai/"));
    expect(close.isConnected).toBe(true);
    expect((await applyMuseLayout("read", url))?.rail).toBe(true);
    await page.viewport(980, 800);
    pin(false, false);
    expect((await applyMuseLayout("read", url))?.chats).toBeNull();
    await applyMuseLayout("chats", url);
    expect(nav.getAttribute("aria-expanded")).toBe("false");
    await page.viewport(1280, 800);
    pin(true);
    await applyMuseLayout("focus", url);
    expect(await applyMuseLayout("read", url)).toEqual({
      rail: false,
      chats: false,
      assistant: false,
    });
    await applyMuseLayout("restore", new URL("https://muse.ai/library/files"));
    expect(getComputedStyle(composer).left).toBe("78px");
    shell.append(close);
    await applyMuseLayout("enter", url);
    expect(close.isConnected).toBe(false);
    expect(getComputedStyle(composer).left).toBe("0px");
    expect((await applyMuseLayout("read", url))?.chats).toBe(false);
    // Read only the isolated test origin's synthetic layout preference.
    const state = vi.spyOn(window.cookieStore, "get");
    try {
      clearLayout();
      const preference = (visible: boolean) =>
        state.mockResolvedValue({
          name: "layout_state",
          value: encodeURIComponent(
            JSON.stringify({
              sideChatsByUser: [["fixture", true, true, true, false]],
              fullChatStatusPanelOpen: visible,
            }),
          ),
        });
      pin(true);
      preference(true);
      await applyMuseLayout("enter", url);
      expect(close.isConnected).toBe(true);
      expect((await applyMuseLayout("read", url))?.chats).toBe(true);
      preference(false);
      await applyMuseLayout("enter", url);
      expect(close.isConnected).toBe(false);
      preference(true);
      await page.viewport(980, 800);
      pin(false, false);
      await applyMuseLayout("focus", url);
      pin(true);
      await page.viewport(1280, 800);
      await vi.waitFor(() => expect(nav.getAttribute("aria-expanded")).toBe("false"));
      shell.append(close);
      await applyMuseLayout("enter", url);
      expect(close.isConnected).toBe(false);
      expect((await applyMuseLayout("read", url))?.chats).toBe(false);
    } finally {
      state.mockRestore();
    }
    expect(fixture.querySelector("textarea")?.value).toBe("unsent");
  } finally {
    window.removeEventListener("hatch-toggle-side-chats", toggle);
    await applyMuseLayout("restore", url);
    clearLayout();
    fixture.remove();
  }
});

it("uses the Muse header portrait and name above the scrollable T3 threads", async () => {
  const thread = threadWithHistory("sidebar-sample", 1);
  using _ = installFakeEnvironment([thread]);
  await page.viewport(1280, 800);
  await using screen = await openApp("/muse");
  const host = document.createElement("div");
  host.setAttribute("data-hatch-avatar-host", "");
  host.innerHTML = `<div role="button" aria-label="Loading" data-hatch-avatar-interaction>
    <img data-hatch-avatar-layer data-hatch-avatar-slot="current" alt="">
  </div><span data-hatch-avatar-accessory aria-label="Maple"></span>`;
  document.body.append(host);
  try {
    const entry = screen.getByRole("button", { name: "Muse", exact: true });
    await expect.element(entry).toBeVisible();
    const image = host.querySelector("img")!;
    image.src =
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="90"><circle cx="40" cy="45" r="32" fill="teal"/></svg>',
      );
    await image.decode();
    expect(await readBotHeader()).toBeNull();
    const bot = await readBotHeader("", [], "https://muse.ai");
    expect(bot?.portrait).toMatch(/^data:image\/png;base64,/);
    useMuseBot.setState({ bot });
    const primary = screen.getByRole("button", { name: "Muse · Maple" });
    await expect.element(primary).toBeVisible();
    await expect.element(primary).toHaveAttribute("aria-current", "page");
    const button = primary.element();
    expect(button.closest('[data-sidebar="content"]')).toBeNull();
    const list = document.querySelector('[data-sidebar="content"]')!;
    expect(button.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      list.getBoundingClientRect().top + 1,
    );
    expect(button.querySelector("img")?.src).toBe(bot?.portrait);
    await screen.getByRole("link", { name: "T3 Code home" }).click();
    await expect.element(primary).not.toHaveAttribute("aria-current", "page");
    await primary.click();
    await expect.element(primary).toHaveAttribute("aria-current", "page");
    expect(screen.router.state.location.pathname).toBe("/muse");
    useMuseBot.setState({ bot: null });
    await expect.element(entry).toBeVisible();
  } finally {
    host.remove();
    useMuseBot.setState({ bot: null });
  }
}, 30000);

it("ignores preloaded layers and follows the active avatar without watching individual frames", async () => {
  const host = document.createElement("div");
  host.setAttribute("data-hatch-avatar-host", "");
  host.innerHTML = `<div role="button" aria-label="Maple" data-hatch-avatar-interaction>
    <img data-hatch-avatar-layer data-hatch-avatar-slot="current" alt="">
    <video data-hatch-avatar-layer data-hatch-avatar-slot="next" muted loop></video>
  </div>`;
  document.body.append(host);
  try {
    const img = host.querySelector("img")!;
    const video = host.querySelector("video")!;
    const first = (await readBotHeader("", [], "https://muse.ai"))!;
    const changed = readBotHeader(first.key, [], "https://muse.ai");
    video.setAttribute("aria-label", "preloading");
    await Promise.resolve();
    img.dataset.hatchAvatarSlot = "next";
    video.dataset.hatchAvatarSlot = "current";
    const second = (await changed)!;
    expect(second.key).toContain("VIDEO");
    expect(second.clip).toBeNull();
    const aborted = readBotHeader(second.key, [], "https://muse.ai");
    window.dispatchEvent(new Event("mwt-stop-avatar"));
    expect(await aborted).toBeNull();
  } finally {
    host.remove();
  }
});

it("reuses one local video per source and releases the clips when the profile leaves", async () => {
  const header = { name: "Maple", portrait: "still" };
  const first = { id: "idle", loop: true, time: 1.2 };
  const bytes = new ArrayBuffer(32);
  const guest = document.createElement("webview");
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ ...header, key: "1", clip: { ...first, bytes } })
    .mockResolvedValueOnce({
      ...header,
      key: "2",
      clip: { id: "wake", loop: false, time: 0, bytes },
    })
    .mockResolvedValueOnce({ ...header, key: "3", clip: first })
    .mockResolvedValue(null);
  guest.executeJavaScript = execute;
  const create = vi.spyOn(URL, "createObjectURL");
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const stop = watchBotHeader(guest);
  try {
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(4));
    expect(create).toHaveBeenCalledTimes(2);
    expect(useMuseBot.getState().bot?.animation?.url).toBe(create.mock.results[0]?.value);
  } finally {
    stop();
    useMuseBot.setState({ bot: null });
    create.mockRestore();
  }
  expect(revoke).toHaveBeenCalledTimes(2);
  revoke.mockRestore();
});

it("refreshes a ready same-name portrait in the sidebar and cache without exposing its URL", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  await using screen = await openApp("/muse");
  const host = document.createElement("div");
  host.dataset.hatchAvatarHost = "";
  host.innerHTML = `<div role="button" aria-label="Maple" data-hatch-avatar-interaction>
    <img data-hatch-avatar-layer data-hatch-avatar-slot="current" alt="">
  </div>`;
  const first = host.querySelector("img")!;
  const next = first.cloneNode() as HTMLImageElement;
  first.src = "/muse-defaults/light/avatar.jpg?signature=first";
  next.src = "/muse-header.webp?signature=next";
  await Promise.all([first.decode(), next.decode()]);
  document.body.append(host);
  const key: [string, string] = [randomUUID(), "same-name"];
  const cache = profileBot(...key);
  const guest = document.createElement("webview");
  let previous = "";
  const execute = vi.fn(async () => {
    const header = await readBotHeader(previous, [], "https://muse.ai");
    previous = header?.key ?? "";
    return header;
  });
  guest.executeJavaScript = execute;
  const stop = watchBotHeader(guest, cache);
  try {
    const entry = screen.getByRole("button", { name: "Muse · Maple" });
    await expect.element(entry).toBeVisible();
    const image = entry.element().querySelector("img")!;
    const old = image.src;
    expect(old).toMatch(/^data:image\/png;base64,/);
    expect(previous).not.toContain("signature=");
    const mode = useMuseBot.getState().bot!.appearance!;
    await cache.remember("Maple", mode, old);
    // Both layers are already decoded. There is no intermediate loading state.
    first.replaceWith(next);
    await vi.waitFor(() => expect(image.src).not.toBe(old));
    await image.decode();
    expect(image.src).toBe(useMuseBot.getState().bot?.portrait);
    expect(previous).not.toContain("signature=");
    next.dispatchEvent(new Event("load"));
    next.setAttribute("aria-label", "Maple");
    await vi.waitFor(async () => expect((await botRecord(key))?.[mode]?.portrait).toBe(image.src), {
      timeout: 4500,
    });
    expect(execute).toHaveBeenCalledTimes(3);
  } finally {
    stop();
    window.dispatchEvent(new Event("mwt-stop-avatar"));
    host.remove();
    useMuseBot.setState({ bot: null });
    await cache.clear();
    cache.dispose();
  }
}, 30000);

it("waits for the static image to load even when its dimensions are known", async () => {
  const host = document.createElement("div");
  host.setAttribute("data-hatch-avatar-host", "");
  host.innerHTML = `<div role="button" aria-label="Maple" data-hatch-avatar-interaction>
    <img data-hatch-avatar-layer data-hatch-avatar-slot="current" alt="">
  </div>`;
  document.body.append(host);
  try {
    const img = host.querySelector("img")!;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 56;
    img.src = canvas.toDataURL();
    await img.decode();
    expect(img.naturalWidth).toBe(56);
    const blank = await readBotHeader("", [], "https://muse.ai");
    expect(blank?.portrait).toBeNull();

    canvas.getContext("2d")!.fillRect(12, 12, 32, 32);
    img.src = canvas.toDataURL();
    await img.decode();
    Object.defineProperty(img, "complete", { configurable: true, value: false });
    const pending = await readBotHeader("", [], "https://muse.ai");
    expect(pending?.portrait).toBeNull();
    const loaded = readBotHeader(pending!.key, [], "https://muse.ai");
    Reflect.deleteProperty(img, "complete");
    img.dispatchEvent(new Event("load"));
    expect((await loaded)?.portrait).toMatch(/^data:image\/png;base64,/);

    const decoding = Promise.withResolvers<void>();
    const decode = vi.spyOn(img, "decode").mockReturnValueOnce(decoding.promise);
    const stale = readBotHeader("", [], "https://muse.ai");
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
    decode.mockRestore();
    img.src = "/muse-header.webp";
    await img.decode();
    decoding.resolve();
    expect((await stale)?.portrait).toBeNull();
  } finally {
    window.dispatchEvent(new Event("mwt-stop-avatar"));
    host.remove();
  }
});

it("retains a usable still when the parked avatar temporarily has no pixels", async () => {
  const guest = document.createElement("webview");
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ name: "Maple", key: "1", portrait: "last good frame", clip: null })
    .mockResolvedValueOnce({ name: "Maple", key: "2", portrait: null, clip: null })
    .mockResolvedValue(null);
  guest.executeJavaScript = execute;
  const stop = watchBotHeader(guest);
  try {
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(3));
    expect(useMuseBot.getState().bot?.portrait).toBe("last good frame");
  } finally {
    stop();
    useMuseBot.setState({ bot: null });
  }
});

it("resumes a cached video after sleep even when the first poster is transparent", async () => {
  const guest = document.createElement("webview");
  const clip = { id: "idle", loop: true, time: 0 };
  const execute = vi
    .fn()
    .mockResolvedValueOnce({
      name: "Maple",
      key: "initial",
      portrait: "video still",
      clip: { ...clip, bytes: new ArrayBuffer(32) },
    })
    .mockResolvedValueOnce({ name: "Maple", key: "sleep", portrait: "sleep still", clip: null })
    .mockResolvedValueOnce({
      name: "Maple",
      key: "awake",
      portrait: null,
      clip: { ...clip, time: 2.5 },
    })
    .mockResolvedValue(null);
  guest.executeJavaScript = execute;
  const stop = watchBotHeader(guest);
  try {
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(4));
    expect(useMuseBot.getState().bot).toMatchObject({
      portrait: "sleep still",
      animation: { loop: true, time: 2.5 },
    });
  } finally {
    stop();
    useMuseBot.setState({ bot: null });
  }
});

it("resamples the same clip on return and ignores late answers from the parked view", async () => {
  const guest = document.createElement("webview");
  const parked = Promise.withResolvers<unknown>();
  const header = { name: "Maple", key: "same", portrait: "poster" };
  const clip = { id: "idle", loop: true, time: 0.3 };
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ ...header, clip: { ...clip, bytes: new ArrayBuffer(32) } })
    .mockReturnValueOnce(parked.promise)
    .mockResolvedValueOnce({ ...header, clip: { ...clip, time: 4.2 } })
    .mockResolvedValue(null);
  guest.executeJavaScript = execute;
  const stop = watchBotHeader(guest);
  try {
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    const url = useMuseBot.getState().bot?.animation?.url;
    guest.dispatchEvent(new Event("mwt-show-chat"));
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(4));
    parked.resolve({ ...header, key: "late", portrait: "old", clip: null });
    await Promise.resolve();
    expect(useMuseBot.getState().bot?.animation).toEqual({ url, loop: true, time: 4.2 });
  } finally {
    stop();
    useMuseBot.setState({ bot: null });
  }
  guest.dispatchEvent(new Event("mwt-show-chat"));
  expect(execute).toHaveBeenCalledTimes(4);
});

it("recognizes the resting loop only after the wake-up and activity labels disappear", async () => {
  const host = document.createElement("div");
  host.dataset.hatchAvatarHost = "";
  host.dataset.hatchAvatarDisplayStage = "chat-nav";
  host.innerHTML = `<div role="button" aria-label="Maple" data-hatch-avatar-interaction>
    <video data-hatch-avatar-layer data-hatch-avatar-slot="current" loop></video>
  </div><div data-hatch-avatar-accessory="status-pill" aria-label="Maple">Maple</div>
  <span data-hatch-connection-status-announcer>Waking up</span>`;
  document.body.append(host);
  try {
    const video = host.querySelector("video")!;
    Object.defineProperties(video, { readyState: { value: 4 }, paused: { value: false } });
    const wake = (await readBotHeader("", [], "https://muse.ai"))!;
    expect(wake.idleCandidate).toBe(false);
    const resting = readBotHeader(wake.key, [], "https://muse.ai");
    host.querySelector("span")!.textContent = "";
    const idle = (await resting)!;
    expect(idle.idleCandidate).toBe(true);
    const working = readBotHeader(idle.key, [], "https://muse.ai");
    host.querySelector("[data-hatch-avatar-accessory]")!.append(" 制作中");
    expect((await working)?.idleCandidate).toBe(false);
  } finally {
    window.dispatchEvent(new Event("mwt-stop-avatar"));
    host.remove();
  }
});

it("preserves the confirmed idle clip across cache eviction and hands back to live playback", async () => {
  const guest = document.createElement("webview");
  const header = { name: "Maple", portrait: "still" };
  const frame = (id: string) => ({
    ...header,
    key: id,
    clip: { id, loop: true, time: 1, bytes: new ArrayBuffer(32) },
  });
  const work = Promise.withResolvers<unknown>();
  const wake = Promise.withResolvers<unknown>();
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ ...frame("idle"), idleCandidate: true })
    .mockReturnValueOnce(work.promise);
  for (let i = 1; i <= 5; i++) execute.mockResolvedValueOnce(frame("working-" + i));
  execute
    .mockResolvedValueOnce({ ...header, key: "sleep", clip: null })
    .mockReturnValueOnce(wake.promise)
    .mockResolvedValue(null);
  guest.executeJavaScript = execute;
  const stop = watchBotHeader(guest);
  try {
    await vi.waitFor(() => expect(useMuseBot.getState().bot?.idle).toBeDefined(), {
      timeout: 3000,
    });
    const idle = useMuseBot.getState().bot!.idle!;
    work.resolve(frame("working"));
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(9));
    expect(useMuseBot.getState().bot?.animation).toBeUndefined();
    expect(useMuseBot.getState().bot?.idle).toBe(idle);
    expect((await fetch(idle.url)).ok).toBe(true);
    wake.resolve(frame("resume"));
    await vi.waitFor(() => expect(useMuseBot.getState().bot?.animation).toBeDefined());
    expect(useMuseBot.getState().bot?.animation?.url).not.toBe(idle.url);
    expect(useMuseBot.getState().bot?.idle).toBe(idle);
  } finally {
    stop();
    expect(useMuseBot.getState().bot?.idle).toBeUndefined();
    useMuseBot.setState({ bot: null });
  }
});

it("restores a loop from IndexedDB outside Muse, follows live video, then forgets it on logout", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  await using screen = await openApp("/");
  const entry = screen.getByRole("button", { name: "Muse", exact: true });
  await expect.element(entry).toBeVisible();
  const image = entry.element().querySelector("img")!;
  await image.decode();
  expect(image.naturalWidth).toBeGreaterThan(0);
  const player = () => image.parentElement!.querySelector("video")!;
  const { getRenderedAppearance } = await import("../hooks/useTheme");
  const defaultUrl = `/muse-defaults/${getRenderedAppearance()}/idle.mp4`;
  expect(player().getAttribute("src")).toBe(defaultUrl);
  expect(player().loop).toBe(true);
  const idle = await (await fetch("/muse-defaults/light/idle.mp4")).blob();
  expect(idle.type).toBe("video/mp4");
  const still = document.createElement("canvas").toDataURL();
  const key: [string, string] = [randomUUID(), "personal"];
  let cache = profileBot(...key);
  try {
    await cache.remember("Maple", "light", still, idle);
    const first = useMuseBot.getState().cached!.light!.idle!.url;
    cache.dispose();
    expect(await botRecord([key[0], "other"])).toBeNull();
    expect(await botRecord(["other", key[1]])).toBeNull();
    cache = profileBot(...key);
    await expect.element(screen.getByRole("button", { name: "Muse · Maple" })).toBeVisible();
    const restored = useMuseBot.getState().cached!.light!.idle!.url;
    expect(restored).not.toBe(first);
    expect((await (await fetch(restored)).blob()).size).toBe(idle.size);
    expect(player().src).toBe(restored);
    expect(image.src).toBe(still);
    const live = { url: "/muse-defaults/light/idle.mp4", loop: false, time: 0.25 };
    useMuseBot.setState({ bot: { name: "Maple", portrait: null, animation: live } });
    await vi.waitFor(() => expect(player().loop).toBe(false));
    useMuseBot.setState({ bot: null });
    await vi.waitFor(() => expect(player().src).toBe(restored));
    await cache.clear();
    await expect.element(entry).toBeVisible();
    expect(player().getAttribute("src")).toBe(defaultUrl);
    expect(await botRecord(key)).toBeNull();
  } finally {
    cache.dispose();
    useMuseBot.setState({ bot: null });
    await botRecord(key, null);
  }
}, 30000);

it("writes only a still and a confirmed resting loop, never a transient status clip", async () => {
  const guest = document.createElement("webview");
  const key: [string, string] = [randomUUID(), "test"];
  const cache = profileBot(...key);
  const portrait = document.createElement("canvas").toDataURL();
  const header = { name: "Maple", portrait, appearance: "light" };
  const clip = (id: string, size: number) => ({
    key: id,
    name: header.name,
    portrait: "video frame",
    appearance: "light",
    clip: { id, loop: true, time: 1, bytes: new ArrayBuffer(size) },
  });
  const idle = Promise.withResolvers<unknown>();
  const work = Promise.withResolvers<unknown>();
  guest.executeJavaScript = vi
    .fn()
    .mockResolvedValueOnce({ ...header, key: "img", still: true, clip: null })
    .mockReturnValueOnce(idle.promise)
    .mockReturnValueOnce(work.promise)
    .mockResolvedValue(null);
  const stop = watchBotHeader(guest, cache);
  try {
    await vi.waitFor(async () => expect((await botRecord(key))?.light?.portrait).toBe(portrait), {
      timeout: 4500,
    });
    idle.resolve({ ...clip("idle", 32), idleCandidate: true });
    await vi.waitFor(async () => expect((await botRecord(key))?.light?.idle?.size).toBe(32), {
      timeout: 3500,
    });
    work.resolve(clip("working", 64));
    await vi.waitFor(() => expect(guest.executeJavaScript).toHaveBeenCalledTimes(4));
    const saved = (await botRecord(key))?.light;
    expect(saved?.portrait).toBe(portrait);
    expect(saved?.idle?.size).toBe(32);
    expect(Object.keys(saved!).toSorted()).toEqual(["idle", "portrait", "source"]);
    await cache.remember("Other", "light", null);
    expect(await botRecord(key)).toEqual({ name: "Other", light: { portrait: null, idle: null } });
  } finally {
    stop();
    useMuseBot.setState({ bot: null });
    await cache.clear();
    cache.dispose();
  }
}, 10000);

it("distinguishes a parked shell from sign-out and supports signing back in without navigating", async () => {
  const dom = document.createElement("div");
  document.body.append(dom);
  try {
    const origin = "https://muse.ai";
    dom.innerHTML =
      "<div data-hatch-dock-rail></div><textarea data-hatch-composer-prehydration-input></textarea>";
    expect(readMuseSession("", "stop", "https://example.org")).toBeNull();
    const pending = readMuseSession("", "stop", origin);
    window.dispatchEvent(new Event("stop"));
    expect(await pending).toBeNull();
    const logout = readMuseSession("chat", "stop", origin);
    dom.innerHTML = '<input autocomplete="username webauthn" inputmode="email">';
    expect(await logout).toBe("login");
    const login = readMuseSession("login", "stop", origin);
    dom.innerHTML =
      '<div id="hatch-chat-scroll"></div><textarea data-hatch-composer-prehydration-input></textarea>';
    expect(await login).toBe("chat");
  } finally {
    dom.remove();
  }
});

it("keeps a saved profile through an empty placeholder and cancels pending writes on logout", async () => {
  const guest = document.createElement("webview");
  const key: [string, string] = [randomUUID(), "test"];
  const cache = profileBot(...key);
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ name: "Loading", key: "loading", portrait: null, clip: null })
    .mockResolvedValue(null);
  guest.executeJavaScript = execute;
  await cache.remember("Maple", "light", null, new Blob(["idle"], { type: "video/mp4" }));
  const stop = watchBotHeader(guest, cache);
  try {
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(useMuseBot.getState().bot).toBeNull();
    expect(useMuseBot.getState().cached?.name).toBe("Maple");
    expect((await botRecord(key))?.light?.idle?.size).toBe(4);
    void cache.remember("Late", "light", null);
    await cache.clear();
    expect(await botRecord(key)).toBeNull();
    expect(useMuseBot.getState().cached).toBeNull();
  } finally {
    stop();
    cache.dispose();
    await botRecord(key, null);
  }
});

it("uses the host theme while parked, keeps both sets after reopening and drops both on logout", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  await using screen = await openApp("/");
  const { setAppearanceMode, getThemeSnapshot } = await import("../hooks/useTheme");
  const original = getThemeSnapshot().appearanceMode;
  const key: [string, string] = [randomUUID(), "theme"];
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  const light = canvas.toDataURL();
  canvas.getContext("2d")!.fillRect(0, 0, 8, 8);
  const dark = canvas.toDataURL();
  const video = await (await fetch("/muse-defaults/light/idle.mp4")).blob();
  let cache = profileBot(...key);
  try {
    setAppearanceMode("light");
    await cache.remember("Maple", "light", light, video);
    setAppearanceMode("dark");
    const primary = screen.getByRole("button", { name: "Muse · Maple" });
    await expect.element(primary).toBeVisible();
    const img = () => primary.element().querySelector("img")!.src;
    const src = () => primary.element().querySelector("video")!.src;
    await vi.waitFor(() => expect(img()).toBe(light));
    const night = video.slice(0, video.size, video.type);
    await cache.remember("Maple", "dark", dark, night);
    await cache.remember("Maple", "dark", null, night, light);
    expect((await botRecord(key))?.dark?.portrait).toBe(dark);
    cache.dispose();
    cache = profileBot(...key);
    await vi.waitFor(() => expect(useMuseBot.getState().cached?.dark?.idle).toBeDefined());
    await vi.waitFor(() => expect(img()).toBe(dark));
    const saved = useMuseBot.getState().cached!;
    const lightURL = saved.light!.idle!.url;
    const darkURL = saved.dark!.idle!.url;
    expect(src()).toBe(darkURL);
    expect(darkURL).not.toBe(lightURL);
    useMuseBot.setState({
      bot: { name: "Maple", appearance: "light", portrait: light, animation: saved.light!.idle! },
    });
    await vi.waitFor(() => expect(src()).toBe(darkURL));
    setAppearanceMode("light");
    await vi.waitFor(() => expect(src()).toBe(lightURL));
    expect(img()).toBe(light);
    setAppearanceMode("dark");
    await vi.waitFor(() => expect(src()).toBe(darkURL));
    expect(img()).toBe(dark);
    useMuseBot.setState({ bot: null });
    await cache.clear();
    expect(await botRecord(key)).toBeNull();
  } finally {
    useMuseBot.setState({ bot: null });
    cache.dispose();
    setAppearanceMode(original);
    await botRecord(key, null);
  }
}, 30000);

it("does not pair the outgoing still with the new theme's idle", async () => {
  const key: [string, string] = [randomUUID(), "swap"];
  const cache = profileBot(...key);
  const guest = document.createElement("webview");
  const still = document.createElement("canvas").toDataURL();
  const c = document.createElement("canvas");
  c.width = 40;
  const poster = c.toDataURL();
  await cache.remember("Maple", "light", still);
  guest.executeJavaScript = vi
    .fn()
    .mockResolvedValueOnce({
      name: "Maple",
      appearance: "light",
      key: "first",
      still: true,
      portrait: still,
      clip: null,
    })
    .mockResolvedValueOnce({
      name: "Maple",
      appearance: "dark",
      key: "cold-start-flash",
      still: true,
      portrait: still,
      clip: null,
    })
    .mockResolvedValueOnce({
      name: "Maple",
      appearance: "dark",
      key: "second",
      still: false,
      portrait: poster,
      idleCandidate: true,
      clip: { id: "night", bytes: new ArrayBuffer(42), loop: true, time: 0 },
    })
    .mockResolvedValue(null);
  const stop = watchBotHeader(guest, cache);
  try {
    await vi.waitFor(async () => expect((await botRecord(key))?.dark?.idle?.size).toBe(42), {
      timeout: 3500,
    });
    const saved = await botRecord(key);
    expect(saved?.dark?.portrait).toBeNull();
    expect(saved?.light).toEqual({ portrait: still, idle: null, source: "image" });
  } finally {
    stop();
    useMuseBot.setState({ bot: null });
    await cache.clear();
    cache.dispose();
  }
});

it("switches both default assets without a profile or a Muse session", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  await using screen = await openApp("/");
  const { setAppearanceMode, getThemeSnapshot } = await import("../hooks/useTheme");
  const original = getThemeSnapshot().appearanceMode;
  const entry = screen.getByRole("button", { name: "Muse", exact: true });
  await expect.element(entry).toBeVisible();
  try {
    for (const mode of ["dark", "light", "dark"] as const) {
      setAppearanceMode(mode);
      const src = `/muse-defaults/${mode}/`;
      await vi.waitFor(() =>
        expect(entry.element().querySelector("video")?.getAttribute("src")).toBe(src + "idle.mp4"),
      );
      const image = entry.element().querySelector("img")!;
      expect(image.getAttribute("src")).toBe(src + "avatar.jpg");
      await image.decode();
      const player = entry.element().querySelector("video")!;
      expect(player.loop).toBe(true);
      expect(player.poster).toBe(image.src);
      await vi.waitFor(() => expect(player.videoWidth).toBeGreaterThan(0), { timeout: 4000 });
    }
  } finally {
    setAppearanceMode(original);
  }
}, 30000);

it("updates the static avatar icon independently of the active video and ignores remote icons", async () => {
  const host = document.createElement("div");
  host.dataset.hatchAvatarHost = "";
  host.innerHTML = `<div role="button" aria-label="Maple" data-hatch-avatar-interaction>
    <video data-hatch-avatar-layer data-hatch-avatar-slot="current" loop></video>
  </div>`;
  document.body.append(host);
  const icon = document.createElement("link");
  icon.id = "hatch-dynamic-base-favicon";
  icon.href = "https://example.org/avatar.png";
  document.head.append(icon);
  try {
    const first = (await readBotHeader("", [], "https://muse.ai"))!;
    expect(first.icon).toBeNull();
    const pending = readBotHeader(first.key, [], "https://muse.ai");
    icon.href = document.createElement("canvas").toDataURL();
    expect((await pending)?.icon).toBe(icon.href);
  } finally {
    window.dispatchEvent(new Event("mwt-stop-avatar"));
    icon.remove();
    host.remove();
  }
});

it("keeps the public close-up in the header and menu across themes and profile changes", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  await using screen = await openApp("/muse");
  const nav = screen.getByRole("navigation", { name: "Muse" });
  await expect.element(nav).toBeVisible();
  const image = () => nav.element().querySelector("img")!.getAttribute("src");
  const layout = screen.getByRole("button", { name: "Muse layout" });
  const src = "/muse-header.webp";
  const checkPortrait = async (mode: "light" | "dark") => {
    await vi.waitFor(() => expect(getRenderedAppearance()).toBe(mode));
    await vi.waitFor(() => expect(image()).toBe(src));
    expect(nav.element().querySelector("video")).toBeNull();
    await layout.click();
    const option = page.getByRole("menuitemradio", { name: "Avatar" });
    await expect.element(option).toHaveAttribute("aria-checked", "true");
    const preview = option.element().querySelector("img")!;
    expect(preview.getAttribute("src")).toBe(src);
    await preview.decode();
    expect(preview.naturalWidth).toBe(1080);
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.canvas.width = ctx.canvas.height = 1080;
    ctx.drawImage(preview, 0, 0);
    const alpha = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[3];
    expect(alpha(540, 40)).toBe(0);
    expect(alpha(965, 480)).toBe(0);
    expect(alpha(540, 125)).toBe(255);
    expect(alpha(880, 500)).toBe(255);
    expect(alpha(404, 421)).toBe(255);
    await option.click();
  };
  await layout.click();
  await page.getByRole("menuitemradio", { name: "Avatar" }).click();
  const { setAppearanceMode, getThemeSnapshot, getRenderedAppearance } =
    await import("../hooks/useTheme");
  const original = getThemeSnapshot().appearanceMode;
  const key: [string, string] = [randomUUID(), "crumb"];
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const light = canvas.toDataURL();
  canvas.getContext("2d")!.fillRect(0, 0, 32, 32);
  const dark = canvas.toDataURL();
  const name = "Maple";
  await botRecord(key, { name, light: { portrait: dark, idle: null } });
  let cache = profileBot(...key);
  const guest = document.createElement("webview");
  let stop: (() => void) | undefined;
  try {
    setAppearanceMode("light");
    await vi.waitFor(() => expect(useMuseBot.getState().cached?.name).toBe(name));
    await vi.waitFor(() => expect(image()).toBe(src));
    await cache.remember(name, "dark", dark);
    const next = Promise.withResolvers<unknown>();
    const clip = { id: "working", bytes: new ArrayBuffer(24), loop: true, time: 0 };
    const header = { name, appearance: "light", icon: light, still: false, portrait: dark };
    guest.executeJavaScript = vi
      .fn()
      .mockResolvedValueOnce({ ...header, key: "1", clip })
      .mockReturnValueOnce(next.promise)
      .mockResolvedValue(null);
    stop = watchBotHeader(guest, cache);
    await vi.waitFor(() => expect(useMuseBot.getState().bot?.staticPortrait).toBe(light));
    await checkPortrait("light");
    next.resolve({
      ...header,
      key: "2",
      portrait: "different frame",
      clip: { ...clip, id: "awake" },
    });
    await vi.waitFor(() => expect(useMuseBot.getState().bot?.portrait).toBe("different frame"));
    expect(image()).toBe(src);
    setAppearanceMode("dark");
    await checkPortrait("dark");
    stop();
    stop = undefined;
    useMuseBot.setState({ bot: null });
    await cache.remember(name, "light", null, undefined, light);
    cache.dispose();
    cache = profileBot(...key);
    setAppearanceMode("light");
    await vi.waitFor(() => expect(useMuseBot.getState().cached?.light?.staticPortrait).toBe(light));
    await checkPortrait("light");
  } finally {
    stop?.();
    window.localStorage.removeItem("muse-with-t3:breadcrumb:v1");
    useMuseBot.setState({ bot: null });
    cache.dispose();
    await botRecord(key, null);
    setAppearanceMode(original);
  }
}, 30000);

it("defaults to the official logo and remembers the breadcrumb preference across remounts", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  const key = "muse-with-t3:breadcrumb:v1";
  window.localStorage.removeItem(key);
  try {
    {
      await using screen = await openApp("/muse");
      const nav = screen.getByRole("navigation", { name: "Muse" });
      await expect.element(nav).toBeVisible();
      const img = nav.element().querySelector("img")!;
      expect(img.getAttribute("src")).toBe("/muse-logo.svg");
      await img.decode();
      expect(img.naturalWidth).toBe(100);
      await screen.getByRole("button", { name: "Muse layout" }).click();
      await expect
        .element(page.getByRole("menuitemradio", { name: "Muse logo" }))
        .toHaveAttribute("aria-checked", "true");
      await page.getByRole("menuitemradio", { name: "Avatar" }).click();
      await vi.waitFor(() =>
        expect(nav.element().querySelector("img")?.getAttribute("src")).toBe("/muse-header.webp"),
      );
      expect(window.localStorage.getItem(key)).toBe(JSON.stringify("portrait"));
    }
    await using screen = await openApp("/muse");
    const nav = screen.getByRole("navigation", { name: "Muse" });
    await expect.element(nav).toBeVisible();
    expect(nav.element().querySelector("img")?.getAttribute("src")).toBe("/muse-header.webp");
    await screen.getByRole("button", { name: "Muse layout" }).click();
    await expect
      .element(page.getByRole("menuitemradio", { name: "Avatar" }))
      .toHaveAttribute("aria-checked", "true");
    await page.getByRole("menuitemradio", { name: "Muse logo" }).click();
    await vi.waitFor(() =>
      expect(nav.element().querySelector("img")?.getAttribute("src")).toBe("/muse-logo.svg"),
    );
    expect(nav.element().querySelector("video")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Muse", exact: true }).element().querySelector("video"),
    ).not.toBeNull();
  } finally {
    window.localStorage.removeItem(key);
  }
}, 30000);

it("keeps the same isolated guest across thread navigation, retries errors and never opens a private partition", async () => {
  using _ = installFakeEnvironment([threadWithHistory("muse-test", 1)]);
  await page.viewport(1280, 800);

  desktop.enabled = true;
  localStorage.removeItem(binding);
  try {
    {
      await using screen = await openApp("/muse");
      await vi.waitFor(() => expect(currentGuest()?.getAttribute("src")).toBe("https://muse.ai/"));
      const first = currentGuest()!;
      expect(first.getAttribute("partition")).toBe(desktop.partition);
      expect(first.getAttribute("webpreferences")).toBe("contextIsolation=yes");
      await vi.waitFor(() =>
        expect(first.parentElement?.getAttribute("aria-hidden")).toBe("false"),
      );
      const reload = vi.fn();
      Object.assign(first, {
        reload,
        getURL: () => "https://muse.ai/thread/fixture",
        executeJavaScript: vi.fn().mockResolvedValue(null),
      });
      first.dispatchEvent(new Event("did-navigate-in-page"));
      await expect.element(screen.getByText("Side chat", { exact: true })).toBeVisible();
      await screen.getByRole("button", { name: "Refresh Muse" }).click();
      expect(reload).toHaveBeenCalledTimes(1);
      await screen.getByRole("link", { name: "T3 Code home" }).click();
      await vi.waitFor(() => expect(first.parentElement?.getAttribute("aria-hidden")).toBe("true"));
      expect(currentGuest()).toBe(first);
      await screen.getByRole("button", { name: "Muse", exact: true }).click();
      await vi.waitFor(() =>
        expect(first.parentElement?.getAttribute("aria-hidden")).toBe("false"),
      );
      expect(currentGuest()).toBe(first);
      first.dispatchEvent(
        Object.assign(new Event("did-fail-load"), { isMainFrame: true, errorCode: -3 }),
      );
      expect(screen.getByRole("button", { name: "Retry" }).query()).toBeNull();
      first.dispatchEvent(
        Object.assign(new Event("did-fail-load"), { isMainFrame: true, errorCode: -106 }),
      );
      const retry = screen.getByRole("button", { name: "Retry" });
      await expect.element(retry).toBeVisible();
      await expect.element(screen.getByText(/Couldn’t load Muse/)).toBeVisible();
      await retry.click();
      await vi.waitFor(() => expect(currentGuest()).not.toBe(first));
      expect(currentGuest()?.getAttribute("partition")).toBe(desktop.partition);
    }
    {
      await using screen = await openApp("/");
      await vi.waitFor(() =>
        expect(currentGuest()?.getAttribute("partition")).toBe(desktop.partition),
      );
      expect(currentGuest()?.parentElement?.getAttribute("aria-hidden")).toBe("true");
      expect(screen.router.state.location.pathname).not.toBe("/muse");
    }
    {
      desktop.partition = "incognito";
      await using screen = await openApp("/muse");
      await expect.element(screen.getByRole("button", { name: "Refresh Muse" })).toBeVisible();
      expect(currentGuest()).toBeNull();
    }
  } finally {
    desktop.enabled = false;
    desktop.partition = "persist:muse-test";
    localStorage.removeItem(binding);
  }
}, 30000);

const idleBlob = (text: string) => new Blob([text], { type: "video/mp4" });

it("reuses identical clips and never shows the previous character after a same-name change", async () => {
  const key: [string, string] = [randomUUID(), "avatar-change"];
  const cache = profileBot(...key);

  const canvas = document.createElement("canvas");
  const old = canvas.toDataURL();
  canvas.width = 96;
  const next = canvas.toDataURL();
  try {
    await cache.remember("Maple", "light", old, idleBlob("first"));
    await cache.remember("Maple", "dark", old, idleBlob("night"));
    const url = useMuseBot.getState().cached!.light!.idle!.url;
    await cache.remember("Maple", "light", null, idleBlob("first"));
    expect(useMuseBot.getState().cached!.light!.idle!.url).toBe(url);
    expect(useMuseBot.getState().cached!.dark).toBeDefined();
    await cache.remember("Maple", "light", null, idleBlob("other"), next);
    expect(useMuseBot.getState().cached?.light?.staticPortrait).toBe(next);
    expect(useMuseBot.getState().cached?.dark).toBeUndefined();
    expect((await botRecord(key))?.dark).toBeUndefined();
    await cache.remember("Maple", "light", next);
    await cache.remember("Maple", "light", old);
    expect((await botRecord(key))?.light?.idle).toBeNull();
  } finally {
    await cache.clear();
    cache.dispose();
  }
});

it("clears the bound portrait when Muse signs out in place and ignores a late guest reply", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  desktop.enabled = true;
  const key: [string, string] = [ENVIRONMENT_ID, "default"];
  const picture = document.createElement("canvas").toDataURL();
  const name = "Spruce";
  localStorage.removeItem(binding);
  const logout = Promise.withResolvers<unknown>();
  const later = Promise.withResolvers<unknown>();
  const waiting = Promise.withResolvers<unknown>();
  try {
    await using screen = await openApp("/muse");
    await vi.waitFor(() => expect(currentGuest()).not.toBeNull());
    const view = currentGuest()!;
    const session = vi
      .fn()
      .mockResolvedValueOnce("chat")
      .mockReturnValueOnce(logout.promise)
      .mockReturnValue(waiting.promise);
    const avatar = {
      key: "demo",
      name,
      appearance: "light",
      portrait: picture,
      still: true,
      clip: null,
    };
    const execute = vi.fn((script: string) => {
      if (script.includes("inputmode=")) return session();
      if (script.includes("data-hatch-avatar-layer")) {
        // Showing a parked webview can cancel its first read and resample.
        // Only the call with a previous layer waits for a transition.
        const [previous] = JSON.parse(script.slice(script.lastIndexOf("...[") + 3, -1));
        return previous ? later.promise : Promise.resolve(avatar);
      }
      return Promise.resolve(null);
    });
    Object.assign(view, { getURL: () => "https://muse.ai/", executeJavaScript: execute });
    view.dispatchEvent(new Event("dom-ready"));
    await expect.element(screen.getByRole("button", { name: "Muse · " + name })).toBeVisible();
    await vi.waitFor(async () => expect((await botRecord(key))?.name).toBe(name));
    logout.resolve("login");
    await expect.element(screen.getByRole("button", { name: "Muse", exact: true })).toBeVisible();
    await vi.waitFor(async () => expect(await botRecord(key)).toBeNull());
    later.resolve({
      key: "too late",
      name,
      portrait: picture,
      appearance: "light",
      still: true,
      clip: null,
    });
    await Promise.resolve();
    expect(useMuseBot.getState().bot).toBeNull();
    expect(useMuseBot.getState().cached).toBeNull();
    const previous = execute.mock.calls.length;
    Object.assign(view, { getURL: () => "https://external.invalid/" });
    view.dispatchEvent(new Event("did-navigate-in-page"));
    view.dispatchEvent(new Event("dom-ready"));
    expect(execute.mock.calls).toHaveLength(previous);
  } finally {
    waiting.resolve(null);
    desktop.enabled = false;
    localStorage.removeItem(binding);
    await botRecord(key, null);
  }
}, 30000);

it("follows T3 language changes in the same guest and falls back to English", async () => {
  using _ = installFakeEnvironment([]);
  await page.viewport(1280, 800);
  localStorage.removeItem(binding);
  desktop.enabled = true;
  try {
    await using screen = await openApp("/muse");
    await vi.waitFor(() => expect(currentGuest()).not.toBeNull());
    const guest = currentGuest()!;
    let url = "https://muse.ai/";
    const session = vi.fn().mockResolvedValueOnce("chat").mockResolvedValue(null);
    Object.assign(guest, {
      getURL: () => url,
      executeJavaScript: async (script: string) => {
        if (script.includes("inputmode=")) return session();
        if (script.endsWith('("read")')) return { rail: false, chats: true, assistant: false };
        return null;
      },
    });
    guest.dispatchEvent(new Event("dom-ready"));
    await expect.element(screen.getByText("Main chat", { exact: true })).toBeVisible();
    for (const language of ["zh", "ja", "en"]) {
      await changeLanguage(language);
      const zh = language === "zh";
      const layout = screen.getByRole("button", { name: zh ? "Muse 布局" : "Muse layout" });
      const refresh = screen.getByRole("button", { name: zh ? "刷新 Muse" : "Refresh Muse" });
      await expect
        .element(screen.getByText(zh ? "主聊天" : "Main chat", { exact: true }))
        .toBeVisible();
      await refresh.hover();
      await expect
        .element(page.getByText(zh ? "刷新" : "Refresh", { exact: true }), { timeout: 4000 })
        .toBeVisible();
      await layout.hover();
      await expect
        .element(page.getByText(zh ? "布局" : "Layout", { exact: true }), { timeout: 4000 })
        .toBeVisible();
      await layout.click();
      await expect
        .element(page.getByRole("menu", { name: zh ? "Muse 布局" : "Muse layout" }))
        .toBeVisible();
      for (const name of zh
        ? ["导航", "保持显示聊天面板", "智能助手状态"]
        : ["Navigation", "Keep chat panel visible", "Bot status"]) {
        await expect.element(page.getByRole("menuitemcheckbox", { name })).toBeEnabled();
      }
      await expect
        .element(page.getByText(zh ? "顶部图标" : "Header icon", { exact: true }))
        .toBeVisible();
      await expect
        .element(page.getByRole("menuitemradio", { name: zh ? "头像" : "Avatar" }))
        .toBeVisible();
      await page.getByRole("menuitem", { name: zh ? "收起全部" : "Collapse all" }).click();
      expect(currentGuest()).toBe(guest);
    }
    url = "https://example.invalid/";
    guest.dispatchEvent(new Event("did-navigate-in-page"));
    await expect.element(screen.getByText("example.invalid", { exact: true })).toBeVisible();
    await changeLanguage("zh");
    await expect.element(screen.getByText("example.invalid", { exact: true })).toBeVisible();
    await changeLanguage("en");
    url = "https://muse.ai/thread/demo";
    guest.dispatchEvent(new Event("did-navigate-in-page"));
    await expect.element(screen.getByText("Side chat", { exact: true })).toBeVisible();
    await changeLanguage("zh");
    await expect.element(screen.getByText("旁聊", { exact: true })).toBeVisible();
    guest.dispatchEvent(new Event("render-process-gone"));
    await expect.element(screen.getByText("无法载入", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("无法载入 Muse 网页，请重试。")).toBeVisible();
    await changeLanguage("fr");
    await expect.element(screen.getByText("Failed to load", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(/Couldn’t load Muse/)).toBeVisible();
    await changeLanguage("zh");
    await screen.getByRole("button", { name: "重试" }).click();
    await vi.waitFor(() => expect(currentGuest()?.getAttribute("src")).toBe("https://muse.ai/"));
    expect(currentGuest()).not.toBe(guest);
    await expect.element(screen.getByText("正在连接…", { exact: true })).toBeVisible();
  } finally {
    await changeLanguage("en");
    desktop.enabled = false;
    localStorage.removeItem(binding);
  }
}, 30000);
