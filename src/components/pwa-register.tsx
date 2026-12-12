import { useEffect } from "react";

/** Registers the app shell worker only in a top-level window, never inside the preview iframe. */
export function PwaRegister() {
  useEffect(() => {
    if (window.parent !== window) return;
    if (!("serviceWorker" in navigator)) return;
    const ready = navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => navigator.serviceWorker.register("/sw.js"));
    void ready.then((reg) => reg.update()).catch(() => undefined);
  }, []);
  return null;
}
