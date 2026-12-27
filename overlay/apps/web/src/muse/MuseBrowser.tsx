import { useAtomValue } from "@effect/atom-react";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import * as Schema from "effect/Schema";
import { Columns3Icon, MaximizeIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";

import { BrowserSurfaceSlot } from "../browser/BrowserSurfaceSlot";
import { useBrowserDefaults } from "../browser/browserDefaults";
import { browserSurfaceElementId, useBrowserSurfaceStore } from "../browser/browserSurfaceStore";
import { usePreviewWebviewConfig } from "../browser/previewWebviewConfigState";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { toggleVariants } from "../components/ui/toggle";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../components/WorkspaceBreadcrumb";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useClientSettingsHydrated } from "../hooks/useSettings";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { applyMuseLayout, type LayoutAction, type MuseLayout } from "./layout";
import { useMuseMessages } from "./messages";
import { MusePortrait } from "./MuseEntry";
import { randomUUID } from "../lib/utils";
import { profileBot, readMuseSession, useMuseBot, watchBotHeader } from "./bot";
import { profileFor } from "./profile";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../state/session";

const surfaceId = "muse-with-t3";
const museHome = "https://muse.ai/";
const binding = Schema.NullOr(
  Schema.Struct({ environmentId: EnvironmentId, profileId: BrowserProfileId }),
);
function useProfile() {
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const hydrated = useClientSettingsHydrated();
  const granted = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const { profiles, profileId } = useBrowserDefaults();
  // T3 owns the session. Never persist page content, auth redirects or credentials here.
  const [choice, choose] = useLocalStorage("muse-with-t3:profile:v1", null, binding);
  const ready = hydrated && granted && !!environmentId;
  return {
    environmentId,
    defaultProfile: ready
      ? profiles.find((p) => p.kind === "persistent" && p.id === profileId)
      : undefined,
    choice,
    choose,
    ready,
    profile: ready ? profileFor(choice, environmentId, profiles) : undefined,
  };
}

type Guest = HTMLElementTagNameMap["webview"] & {
  getURL(): string;
  reload(): void;
};

function museGuest() {
  return document
    .getElementById(browserSurfaceElementId(surfaceId))
    ?.querySelector<Guest>("webview");
}

async function layoutAction(action: LayoutAction): Promise<MuseLayout | null> {
  const guest = museGuest();
  try {
    if (!guest?.getURL().startsWith(museHome)) return null;
    return (await guest.executeJavaScript(
      "(" + applyMuseLayout.toString() + ")(" + JSON.stringify(action) + ")",
    )) as MuseLayout | null;
  } catch {
    // Navigation can destroy the guest context. Keep Muse's own controls available.
    return null;
  }
}

const panels = ["rail", "chats", "assistant"] as const;
const icons = ["logo", "portrait"] as const;

const control = toggleVariants({ size: "sm", variant: "ghost" });

const breadcrumbIcon = Schema.Literals(icons);
type BreadcrumbIcon = typeof breadcrumbIcon.Type;

function MuseIcon({ icon }: { icon: BreadcrumbIcon }) {
  const [failed, setFailed] = useState(false);
  if (icon === "portrait" || failed) return <MusePortrait placement="breadcrumb" />;
  return (
    <img
      src="/muse-logo.svg"
      alt=""
      draggable={false}
      className="size-3.5 shrink-0"
      onError={() => setFailed(true)}
    />
  );
}

function LayoutMenu({
  chat,
  icon,
  onIconChange,
}: {
  chat: boolean;
  icon: BreadcrumbIcon;
  onIconChange: (icon: BreadcrumbIcon) => void;
}) {
  const text = useMuseMessages();
  const [layout, setLayout] = useState<MuseLayout | null>(null);
  return (
    <Menu
      onOpenChange={(open) => {
        if (open && chat) void layoutAction("read").then(setLayout);
        else setLayout(null);
      }}
    >
      <SharedTooltipTrigger
        label={text.layout}
        side="bottom"
        render={<span className="flex shrink-0" />}
      >
        <MenuTrigger aria-label={text.museLayout} className={control}>
          <Columns3Icon aria-hidden className="size-4" />
        </MenuTrigger>
      </SharedTooltipTrigger>
      <MenuPopup align="end" aria-label={text.museLayout} className="w-60">
        {chat && (
          <>
            {panels.map((key) => (
              <MenuCheckboxItem
                key={key}
                variant="switch"
                checked={layout?.[key] === true}
                disabled={layout?.[key] == null}
                closeOnClick
                onCheckedChange={() => void layoutAction(key)}
              >
                {text[key]}
              </MenuCheckboxItem>
            ))}
            <MenuSeparator />
            <MenuItem disabled={!layout} onClick={() => void layoutAction("focus")}>
              <MaximizeIcon aria-hidden /> {text.collapseAll}
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuGroup>
          <MenuGroupLabel>{text.headerIcon}</MenuGroupLabel>
          <MenuRadioGroup
            aria-label={text.headerIcon}
            value={icon}
            onValueChange={(value) => {
              if (Schema.is(breadcrumbIcon)(value)) onIconChange(value);
            }}
          >
            {icons.map((value) => (
              <MenuRadioItem key={value} value={value} closeOnClick>
                <span className="flex items-center gap-2">
                  <MuseIcon icon={value} />
                  <span className="flex-1">{text[value]}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

type GuestFailure = "config" | "page";
const createGuestState = () =>
  create(() => ({
    hostname: "",
    failure: null as GuestFailure | null,
    generation: 0,
    loading: false,
    authenticated: false,
    chat: null as "main" | "side" | null,
  }));
// Preserve status across frontend updates without keeping any account data.
const useGuest: ReturnType<typeof createGuestState> =
  import.meta.hot?.data.museGuest ?? createGuestState();
if (import.meta.hot) import.meta.hot.data.museGuest = useGuest;

function reload() {
  const guest = museGuest();
  if (guest && !useGuest.getState().failure) {
    try {
      // Reload the active conversation, including its side-chat URL.
      guest.reload();
      return;
    } catch {
      // Recreate a guest whose renderer is no longer available.
    }
  }
  resetGuest();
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

// The guest stays in one DOM position while BrowserSurfaceSlot follows the route.
export function MuseBrowserHost() {
  if (!isElectron) return null;
  return <BoundBrowser />;
}
function BoundBrowser() {
  const { profile, environmentId } = useProfile();
  const generation = useGuest((s) => s.generation);
  if (!profile || !environmentId) return null;
  return (
    <Browser
      key={JSON.stringify([environmentId, profile.id, generation])}
      environmentId={environmentId}
      profileId={profile.id}
    />
  );
}

function Browser({
  environmentId,
  profileId,
}: {
  environmentId: EnvironmentId;
  profileId: string;
}) {
  const config = usePreviewWebviewConfig(environmentId, profileId);
  const surface = useBrowserSurfaceStore((s) => s.byTabId[surfaceId]);
  const onChat = useGuest((s) => s.chat);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const failure = useGuest((s) => s.failure);
  const authenticated = useGuest((s) => s.authenticated);
  const persistent = config?.partition.startsWith("persist:");
  useEffect(() => {
    const setFailure = (failure: GuestFailure | null) =>
      useGuest.setState({
        failure,
        hostname: "",
        authenticated: false,
        loading: false,
        chat: null,
      });
    // A late configuration can still mount the guest after a timeout.
    setFailure(null);
    if (!node) {
      const timer = window.setTimeout(() => setFailure("config"), 12000);
      return () => window.clearTimeout(timer);
    }
    const guest = node as Guest;
    const cache = profileBot(environmentId, profileId);
    let stopHeader: (() => void) | undefined;
    let stopSession: (() => void) | undefined;
    let navigation = 0;
    function detach() {
      navigation++;
      stopSession?.();
      stopSession = undefined;
      stopHeader?.();
      stopHeader = undefined;
      useMuseBot.setState({ bot: null });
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
      const stop = "mwt-stop-session-" + randomUUID();
      stopSession = () => {
        if (guest.isConnected)
          void guest
            .executeJavaScript(`window.dispatchEvent(new Event("${stop}"))`)
            .catch(() => {});
      };
      // Both sign-in and sign-out can happen in place. An incomplete parked
      // page is neither, so leave the profile's cached avatar alone.
      let previous = "";
      try {
        for (;;) {
          if (current !== navigation) return;
          const args = JSON.stringify([previous, stop]);
          const state = await guest.executeJavaScript(
            `(${readMuseSession.toString()})(...${args})`,
          );
          if (current !== navigation || (state !== "chat" && state !== "login")) return;
          previous = state;
          useGuest.setState({ authenticated: state === "chat" });
          if (state === "chat") stopHeader = watchBotHeader(guest, cache);
          else {
            stopHeader?.();
            stopHeader = undefined;
            useMuseBot.setState({ bot: null });
            void cache.clear();
          }
        }
      } catch {
        /* The next document gets its own observer. */
      }
    };
    const lost = () => {
      detach();
      setFailure("page");
    };
    const loadFailed = (event: Event) => {
      const error = event as Event & { isMainFrame: boolean; errorCode: number };
      if (error.isMainFrame && error.errorCode !== -3) lost();
    };
    guest.addEventListener("dom-ready", ready);
    guest.addEventListener("did-start-loading", loading);
    guest.addEventListener("did-stop-loading", loaded);
    guest.addEventListener("did-navigate", update);
    guest.addEventListener("did-navigate-in-page", updateRoute);
    guest.addEventListener("did-fail-load", loadFailed);
    guest.addEventListener("render-process-gone", lost);
    // Fast Refresh can retain a fully loaded guest. Do not wait for a new
    // navigation or reset its session just to reattach the observer.
    try {
      if (guest.getURL().startsWith(museHome)) void ready();
    } catch {
      /* The first dom-ready will initialize a new guest. */
    }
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
  }, [node, environmentId, profileId]);
  const rect = surface?.rect;
  const visible = !!rect && surface.visible && !failure;
  // Restore the layout on return, including in-page main/side chat navigation.
  useEffect(() => {
    if (visible && authenticated && onChat) {
      museGuest()?.dispatchEvent(new Event("mwt-show-chat"));
      void layoutAction("enter");
    }
  }, [visible, authenticated, onChat]);
  if (!config || !persistent) return null;
  return (
    <div
      id={browserSurfaceElementId(surfaceId)}
      className="fixed overflow-hidden bg-background"
      aria-hidden={!visible}
      inert={!visible}
      style={{
        top: rect?.y ?? 0,
        left: rect?.x ?? 0,
        width: rect?.width ?? 960,
        height: rect?.height ?? 720,
        visibility: visible ? "visible" : "hidden",
        zIndex: surface?.zIndex ?? 0,
      }}
    >
      <webview
        ref={setNode}
        className="flex size-full"
        partition={config.partition}
        webpreferences={config.webPreferences}
        {...(config.preloadUrl ? { preload: config.preloadUrl } : {})}
        src={museHome}
      />
    </div>
  );
}

export function MuseWorkspace() {
  const { environmentId, defaultProfile, choice, choose, ready, profile } = useProfile();
  const denied = useEnvironmentScopeDenied(environmentId, AuthPreviewOperateScope);
  const [icon, setIcon] = useLocalStorage("muse-with-t3:breadcrumb:v1", "logo", breadcrumbIcon);
  const text = useMuseMessages();
  const { hostname, failure, loading, authenticated, chat } = useGuest();
  const title = chat ? text[chat] : hostname;
  // Only opt in on the first visit to /muse. A remembered partition must
  // never silently follow a later default change or a different environment.
  const defaultId = defaultProfile?.id;
  useEffect(() => {
    if (!choice && environmentId && defaultId) {
      choose({ environmentId, profileId: defaultId });
    }
  }, [choice, choose, environmentId, defaultId]);
  return (
    <SidebarInset className="h-dvh overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="pr-(--workspace-controls-right)">
        <WorkspaceBreadcrumb ariaLabel="Muse" className="flex-1 overflow-clip">
          <WorkspaceBreadcrumbItem className="gap-1.5" current={!profile}>
            <MuseIcon icon={icon} />
            <WorkspaceBreadcrumbText>Muse</WorkspaceBreadcrumbText>
          </WorkspaceBreadcrumbItem>
          {profile && (
            <>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbItem current>
                <WorkspaceBreadcrumbText>
                  {failure ? text.failed : title || text.connecting}
                </WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
            </>
          )}
        </WorkspaceBreadcrumb>
        <div
          data-panel-layout-controls
          className="mr-px flex h-full shrink-0 items-center gap-1 [-webkit-app-region:no-drag]"
        >
          <LayoutMenu
            chat={!!profile && authenticated && !!chat && !failure}
            icon={icon}
            onIconChange={setIcon}
          />
          {profile && (
            <SharedTooltipTrigger
              label={text.refresh}
              side="bottom"
              render={
                <button
                  type="button"
                  className={control}
                  aria-label={text.refreshMuse}
                  onClick={reload}
                />
              }
            >
              <RefreshIcon size="md" refreshing={loading} />
            </SharedTooltipTrigger>
          )}
        </div>
      </WorkspacePageHeader>
      {profile && !failure ? (
        <BrowserSurfaceSlot tabId={surfaceId} visible className="min-h-0 flex-1" zIndex={5} />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center text-sm text-muted-foreground">
          {profile ? (
            <>
              <p role="alert">{failure === "config" ? text.configTimeout : text.pageError}</p>
              <Button onClick={reload}>{text.retry}</Button>
            </>
          ) : denied ? (
            <p role="alert">{text.denied}</p>
          ) : !ready || (!choice && defaultId) ? (
            <p role="status">{text.connectingMuse}</p>
          ) : defaultId && environmentId ? (
            <>
              <p role="alert">{text.missingProfile}</p>
              <Button
                onClick={() => {
                  resetGuest();
                  choose({ environmentId, profileId: defaultId });
                }}
              >
                {text.useDefault}
              </Button>
            </>
          ) : (
            <p role="alert">{text.chooseDefault}</p>
          )}
        </div>
      )}
    </SidebarInset>
  );
}
