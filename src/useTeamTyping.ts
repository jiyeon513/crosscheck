import { useEffect, useMemo } from "react";
import { api } from "./api";

/** Send only activity from the public composer. The server expires the signal if a tab disappears. */
export function useTeamTyping(roomId?: string) {
  const presence = useMemo(() => {
    const composerId = Array.from(crypto.getRandomValues(new Uint32Array(3))).join("-");
    let lastUpdate = -Infinity;
    let pending = Promise.resolve();
    let revision = 0;

    function report(active: boolean) {
      if (!roomId) return;
      // Serialize updates and skip superseded ones on a slow connection.
      const current = ++revision;
      pending = pending.then(async () => {
        if (current === revision) await api.roomAction(roomId, "typing", { active, composerId });
      }).catch(() => {}); // The chat remains usable if presence is unavailable.
    }

    function stop() {
      if (lastUpdate === -Infinity) return;
      lastUpdate = -Infinity;
      report(false);
    }

    function edit(hasText: boolean) {
      if (!hasText) return stop();
      const now = performance.now();
      if (now - lastUpdate < 1_500) return;
      lastUpdate = now;
      report(true);
    }
    return { composerId, edit, stop };
  }, [roomId]);

  useEffect(() => {
    const onVisibility = () => { if (document.hidden) presence.stop(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", presence.stop);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", presence.stop);
      presence.stop();
    };
  }, [presence]);
  return presence;
}
