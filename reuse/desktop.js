// The installer resolves the signed desktop's own hooks and components.
import * as t3 from "./bindings.js";
import { overlay } from "./overlay.js";
import { headerAvatar } from "./canvas.js";

const React = t3.react();
const { createElement: h, useState, useEffect, useRef, useSyncExternalStore } = React;
const { createPortal } = t3.reactDOM();

function usePreviewWebviewConfig(environment, profile) {
  const catalog = t3.useAtomValue(t3.catalog.catalogValueAtom);
  const target = catalog.entries.get(environment)?.target;
  const tunnel = t3.tunnelsEnvironmentLoopback(target);
  const [result, set] = useState(null);
  useEffect(() => {
    let active = true;
    if (target) {
      Promise.resolve()
        .then(() => window.desktopBridge.preview.getPreviewConfig(environment, profile, tunnel))
        .then((config) => {
          if (active && config?.partition?.startsWith("persist:")) set({ config, target });
        })
        .catch(() => {}); // The overlay owns timeout, retry and guest recreation.
    }
    return () => {
      active = false;
    };
  }, [environment, profile, target, tunnel]);
  return result && result.target === target ? result.config : null;
}

function SidebarMenuButton({ isActive, ...props }) {
  return h("button", { ...props, "data-mwt-entry": "", "data-active": isActive });
}
function Columns3Icon(props) {
  return h(
    "svg",
    { ...props, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2 },
    h("rect", { x: 3, y: 3, width: 18, height: 18, rx: 2 }),
    h("path", { d: "M9 3v18M15 3v18" }),
  );
}
function RefreshIcon({ refreshing }) {
  return h(t3.Refresh, { "aria-hidden": true, className: refreshing ? "animate-spin" : "" });
}
function SharedTooltipTrigger({ label, render, children }) {
  return React.cloneElement(render, { title: label }, children);
}
function useSidebarMobile() {
  const sheet = document.querySelector('[data-sidebar="sidebar"][data-mobile=true]');
  return {
    isMobile: !!sheet,
    setOpenMobile: () =>
      sheet?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  };
}

function attach(router) {
  const parent = router.routesById?.["/_chat"];
  const Original = parent?.options.component;
  if (
    !Original ||
    !Array.isArray(parent.children) ||
    router.routesByPath?.["/muse"] ||
    !router.buildRouteTree ||
    !router.setRoutes
  )
    return;

  const subscribe = (notify) => router.subscribe("onResolved", notify);
  const snapshot = () => router.state.matches;
  function useMatches({ select }) {
    return select(useSyncExternalStore(subscribe, snapshot));
  }
  function useNavigate() {
    return (options) => router.navigate(options);
  }
  // Loading the public JPEG is asynchronous. Start with the logo, then share
  // the masked image between the breadcrumb and menu.
  const Portrait = React.createContext("/muse-logo.svg");
  const { MuseWorkspace, MuseEntry, MuseBrowserHost } = overlay({
    React,
    useEffect,
    useState,
    useRef,
    useMatches,
    useNavigate,
    useHeaderURL: () => React.useContext(Portrait),
    useSidebarMobile,
    SidebarMenuButton,
    SidebarInset: t3.SidebarInset,
    MaximizeIcon: t3.MaximizeIcon,
    Columns3Icon,
    RefreshIcon,
    SharedTooltipTrigger,
    toggleVariants: () => "mwt-control",
    useBrowserSurfaceStore: t3.useBrowserSurfaceStore,
    usePreviewWebviewConfig,
    BrowserSurfaceSlot: t3.BrowserSurfaceSlot,
    WorkspacePageHeader: t3.WorkspacePageHeader,
    WorkspaceBreadcrumb: t3.WorkspaceBreadcrumb,
    WorkspaceBreadcrumbItem: t3.WorkspaceBreadcrumbItem,
    WorkspaceBreadcrumbSeparator: t3.WorkspaceBreadcrumbSeparator,
    WorkspaceBreadcrumbText: t3.WorkspaceBreadcrumbText,
    create: t3.create,
    randomUUID: t3.randomUUID,
    useLocale: t3.useLocale,
    useRenderedAppearance: t3.useRenderedAppearance,
    cn: t3.cn,
    useAtomValue: t3.useAtomValue,
    AuthPreviewOperateScope: t3.AuthPreviewOperateScope,
    EnvironmentId: t3.EnvironmentId,
    BrowserProfileId: t3.BrowserProfileId,
    Schema: {
      NullOr: t3.NullOr,
      Struct: t3.Struct,
      Literals: t3.Literals,
      is: (schema) => (value) => schema.literals.includes(value),
    },
    useBrowserDefaults: t3.useBrowserDefaults,
    browserSurfaceElementId: t3.browserSurfaceElementId,
    Button: t3.Button,
    Menu: t3.Menu,
    MenuCheckboxItem: t3.MenuCheckboxItem,
    MenuGroup: t3.MenuGroup,
    MenuGroupLabel: t3.MenuGroupLabel,
    MenuRadioGroup: t3.MenuRadioGroup,
    MenuRadioItem: t3.MenuRadioItem,
    MenuRadioItemIndicator: t3.MenuRadioItemIndicator,
    MenuItem: t3.MenuItem,
    MenuPopup: t3.MenuPopup,
    MenuSeparator: t3.MenuSeparator,
    MenuTrigger: t3.MenuTrigger,
    isElectron: t3.isElectron,
    useLocalStorage: t3.useLocalStorage,
    useClientSettingsHydrated: t3.useClientSettingsHydrated,
    localEnvironmentIdAtom: t3.localEnvironmentIdAtom,
    useEnvironmentScope: t3.useEnvironmentScope,
    useEnvironmentScopeDenied: t3.useEnvironmentScopeDenied,
  });

  function Sidebar() {
    const [slot, set] = useState(null);
    useEffect(() => {
      let last = null;
      const update = () => {
        const content = document.querySelector('[data-slot="sidebar-content"]');
        const sidebar = content?.closest('[data-sidebar="sidebar"]');
        const search = sidebar?.querySelector("input[type=search][role=combobox]");
        const group = search?.closest('[data-slot="sidebar-group"]');
        const next =
          !content ||
          search?.value.trim() ||
          search?.getAttribute("aria-expanded") === "true" ||
          sidebar?.querySelector("#sidebar-thread-search-results")
            ? null
            : group;
        if (last !== next) {
          last = next;
          set(next);
        }
      };
      const observer = new MutationObserver(update);
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["aria-expanded", "value"],
      });
      document.addEventListener("input", update, true);
      update();
      return () => {
        observer.disconnect();
        document.removeEventListener("input", update, true);
      };
    }, []);
    return slot ? createPortal(h(MuseEntry), slot) : null;
  }
  class Boundary extends React.Component {
    static getDerivedStateFromError() {
      return { failed: true };
    }
    render() {
      return this.state?.failed ? (this.props.fallback ?? null) : this.props.children;
    }
  }
  function Chat(props) {
    const [image, set] = useState("/muse-logo.svg");
    useEffect(() => {
      void headerAvatar().then(set);
    }, []);
    return h(
      Portrait.Provider,
      { value: image },
      h(Original, props),
      h(Boundary, null, h(Sidebar), h(MuseBrowserHost)),
    );
  }
  function Workspace() {
    return h(
      Boundary,
      {
        fallback: h(
          "p",
          { role: "alert" },
          "Muse unavailable · 请恢复内置前端 / Restore Bundled Frontend",
        ),
      },
      h(MuseWorkspace),
    );
  }
  const route = new parent.constructor({
    getParentRoute: () => parent,
    path: "muse",
    component: Workspace,
  });
  const children = parent.children;
  try {
    parent.children = [...children, route];
    router.setRoutes(router.buildRouteTree());
    if (router.routesById["/_chat/muse"] !== route) throw new Error("Incompatible router");
    parent.options.component = Chat;
  } catch (error) {
    parent.children = children;
    router.setRoutes(router.buildRouteTree());
    throw error;
  }
}

// The main module constructs its router at evaluation time. This module
// runs before index starts rendering and before the initial route match.
if (window.desktopBridge?.isCustomFrontend?.() && window.__TSR_ROUTER__) {
  try {
    attach(window.__TSR_ROUTER__);
  } catch (error) {
    console.warn("Muse disabled: incompatible T3 router", error);
  }
}
