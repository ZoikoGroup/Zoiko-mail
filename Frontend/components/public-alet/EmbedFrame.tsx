"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { ChatBoundary } from "./ChatBoundary";

const PublicAlet = dynamic(() => import("./PublicAlet"), { ssr: false });

/**
 * Talks to public/alet-widget.js, which owns the frame's size and position.
 *
 * What is sent says only whether the chat is open, never what was typed, so
 * it does not matter which site receives it. Which sites may show the frame
 * at all is decided by the frame-ancestors header (next.config.mjs).
 */
export function EmbedFrame() {
  const [sheet, setSheet] = useState(false);

  useEffect(() => {
    // The website shows through around the launcher.
    for (const el of [document.documentElement, document.body]) {
      el.style.setProperty("background", "transparent", "important");
      el.style.setProperty("color-scheme", "normal", "important");
    }
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const data = event.data as { source?: string; type?: string; sheet?: unknown } | null;
      if (data?.source === "zoiko-alet-host" && data.type === "layout") setSheet(data.sheet === true);
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ source: "zoiko-alet", type: "ready" }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const onState = useCallback((state: { open: boolean; available: boolean; later?: boolean }) => {
    window.parent.postMessage({ source: "zoiko-alet", type: "state", ...state }, "*");
  }, []);

  // The website's loader shows its own contact link when told this.
  return (
    <ChatBoundary onFail={() => onState({ open: false, available: false })}>
      <PublicAlet frame={{ sheet, onState }} />
    </ChatBoundary>
  );
}
