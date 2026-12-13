import { useEffect, useState } from "react";

import { commands, type PermissionStatus } from "../bindings";
import { formatIpcError } from "../utils/error";

export function usePermissionStatus(revision: number, pollMs?: number) {
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const [screenWasMissing, setScreenWasMissing] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let latest = 0;
    const refresh = async () => {
      // Focus changes and polling can overlap while macOS closes a permission dialog.
      const request = ++latest;
      try {
        const next = await commands.getPermissionStatus();
        if (request !== latest || !next) return;
        if (next.screen_recording === "Denied") setScreenWasMissing(true);
        setStatus(next);
        setError("");
      } catch (err) {
        if (request === latest) setError(formatIpcError(err));
      }
    };
    void refresh();
    const timer = pollMs ? setInterval(refresh, pollMs) : undefined;
    window.addEventListener("focus", refresh);
    return () => {
      latest++;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [revision, pollMs]);

  const restartReady = screenWasMissing && status?.screen_recording === "Granted";
  return { status, restartReady, error };
}
