import { useLocale } from "gt-react";

const en = {
  layout: "Layout",
  museLayout: "Muse layout",
  rail: "Navigation",
  chats: "Keep chat panel visible",
  assistant: "Bot status",
  collapseAll: "Collapse all",
  headerIcon: "Header icon",
  logo: "Muse logo",
  portrait: "Avatar",
  main: "Main chat",
  side: "Side chat",
  refresh: "Refresh",
  refreshMuse: "Refresh Muse",
  connecting: "Connecting…",
  connectingMuse: "Connecting to Muse…",
  failed: "Failed to load",
  configTimeout:
    "Timed out waiting for T3’s browser preview configuration. Check your browser settings and try again.",
  pageError: "Couldn’t load Muse. Please try again.",
  retry: "Retry",
  denied: "Muse can’t open because this environment doesn’t allow browser previews.",
  missingProfile: "The previous browser profile is no longer available.",
  useDefault: "Use T3’s default profile",
  chooseDefault: "Choose an available default profile in T3’s browser settings.",
};

const zh: typeof en = {
  layout: "布局",
  museLayout: "Muse 布局",
  rail: "导航",
  chats: "保持显示聊天面板",
  assistant: "智能助手状态",
  collapseAll: "收起全部",
  headerIcon: "顶部图标",
  logo: "Muse Logo",
  portrait: "头像",
  main: "主聊天",
  side: "旁聊",
  refresh: "刷新",
  refreshMuse: "刷新 Muse",
  connecting: "正在连接…",
  connectingMuse: "正在连接 Muse…",
  failed: "无法载入",
  configTimeout: "等待 T3 浏览器预览配置超时，请检查浏览器设置后重试。",
  pageError: "无法载入 Muse 网页，请重试。",
  retry: "重试",
  denied: "当前环境没有浏览器预览权限，无法打开 Muse。",
  missingProfile: "原来的浏览器配置已不可用。",
  useDefault: "使用 T3 默认配置",
  chooseDefault: "请在 T3 的浏览器设置中指定可用的默认配置。",
};

// Follow T3's active UI catalog, including live switches and its system-language resolution.
export function useMuseMessages() {
  return /^zh(?:-|$)/i.test(useLocale()) ? zh : en;
}
