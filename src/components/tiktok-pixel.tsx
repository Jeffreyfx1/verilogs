import { useEffect } from "react";
import { useRouterState } from "@tanstack/react-router";
import { tiktokPage } from "@/lib/tiktok-client";

/** Loads the TikTok stub once and sends one PageView per pathname. */
export function TikTokPixel() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  useEffect(() => { tiktokPage(path); }, [path]);
  return null;
}
