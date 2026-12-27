import { useMatches, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { SidebarMenuButton, useSidebarMobile } from "../components/ui/sidebar";
import { useRenderedAppearance } from "../hooks/useTheme";
import { cn } from "../lib/utils";
import { useMuseBot } from "./bot";

const defaultIdle = {
  light: { url: "/muse-defaults/light/idle.mp4", loop: true, time: 0 },
  dark: { url: "/muse-defaults/dark/idle.mp4", loop: true, time: 0 },
};

const portraitSize = {
  sidebar: "size-[clamp(4rem,calc(var(--sidebar-width)*0.24),5rem)]",
  breadcrumb: "size-3.5",
};

export function MusePortrait({ placement }: { placement: keyof typeof portraitSize }) {
  const bot = useMuseBot((state) => state.bot);
  const cached = useMuseBot((state) => state.cached);
  const mode = useRenderedAppearance();
  const defaultPortrait = `/muse-defaults/${mode}/avatar.jpg`;
  const active = useMatches({ select: (matches) => matches.some((m) => m.pathname === "/muse") });
  const saved = !bot || bot.name === cached?.name ? cached : null;
  const preferred = saved?.[mode];
  const other = saved?.[mode === "light" ? "dark" : "light"];
  // The parked guest may still have a paused loop from the previous theme.
  // In Muse follow the actual page, including an explicit Muse theme override.
  const live = active || !bot?.appearance || bot.appearance === mode ? bot : null;
  // The header and menu share the public close-up in both themes.
  const portrait =
    placement === "breadcrumb"
      ? "/muse-header.webp"
      : (live?.portrait ??
        preferred?.portrait ??
        bot?.portrait ??
        other?.portrait ??
        saved?.legacy?.portrait ??
        defaultPortrait);
  const animation =
    placement === "breadcrumb"
      ? undefined
      : (live?.animation ??
        live?.idle ??
        preferred?.idle ??
        bot?.idle ??
        other?.idle ??
        saved?.legacy?.idle ??
        (portrait === defaultPortrait ? defaultIdle[mode] : undefined));
  const following = !!live?.animation;
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = video.current;
    if (!player || !animation) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const play = () => {
      if (reduced.matches || document.hidden) {
        player.pause();
        player.hidden = true;
      } else {
        player.hidden = false;
        void player.play().catch(() => {
          if (player.isConnected && player.paused) player.hidden = true;
        });
      }
    };
    if (following) player.currentTime = animation.time;
    play();
    reduced.addEventListener("change", play);
    document.addEventListener("visibilitychange", play);
    return () => {
      reduced.removeEventListener("change", play);
      document.removeEventListener("visibilitychange", play);
      player.pause();
    };
  }, [animation, following]);
  return (
    <span
      className={`relative block shrink-0 overflow-hidden rounded-full ${portraitSize[placement]}`}
    >
      <img src={portrait} alt="" draggable={false} className="size-full object-cover" />
      {animation && (
        <video
          key={animation.url}
          ref={video}
          className="pointer-events-none absolute inset-0 size-full object-cover"
          aria-hidden
          src={animation.url}
          muted
          playsInline
          disablePictureInPicture
          loop={animation.loop}
          poster={portrait}
          onError={(e) => {
            e.currentTarget.hidden = true;
          }}
        />
      )}
    </span>
  );
}

export function MuseEntry() {
  const navigate = useNavigate();
  const active = useMatches({ select: (matches) => matches.some((m) => m.pathname === "/muse") });
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const name = useMuseBot((state) => state.bot?.name ?? state.cached?.name) ?? "Muse";

  return (
    <div className="flex justify-center pt-2 pb-1">
      <SidebarMenuButton
        type="button"
        isActive={active}
        aria-current={active ? "page" : undefined}
        aria-label={name === "Muse" ? name : `Muse · ${name}`}
        title={name}
        className={cn(
          "h-auto w-fit min-w-22 max-w-full flex-col gap-1 rounded-xl px-4 py-2 text-sidebar-foreground",
          // Follow the current thread's color instead of the menu's multi-selection tint.
          active &&
            "data-[active=true]:bg-sidebar-row-active hover:bg-sidebar-row-active light:ring-1 light:ring-inset light:ring-sidebar-border/70",
        )}
        onClick={() => {
          if (isMobile) setOpenMobile(false);
          void navigate({ to: "/muse" });
        }}
      >
        <MusePortrait placement="sidebar" />
        <span dir="auto" className="max-w-full text-sm font-medium">
          {name}
        </span>
      </SidebarMenuButton>
    </div>
  );
}
