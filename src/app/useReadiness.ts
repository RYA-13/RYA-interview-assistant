import { useCallback, useEffect, useState } from "react";

import { commands, type AnswerSettings, type PermissionStatus, type SttEngine } from "../bindings";
import { formatIpcError } from "../utils/error";

export type Provider = AnswerSettings["provider"];

export interface Readiness {
  /** False until the first check finished. */
  loaded: boolean;
  permissions: PermissionStatus | null;
  engine: SttEngine | null;
  /** Null when it could not be checked; that is not treated as a blocker. */
  transcriptionReady: boolean | null;
  provider: Provider | null;
  writerReady: boolean | null;
  hasResume: boolean | null;
  resumeName: string;
  hasJob: boolean | null;
  /** Why a check failed, such as the Keychain refusing access. */
  error: string;
}

const INITIAL: Readiness = {
  loaded: false,
  permissions: null,
  engine: null,
  transcriptionReady: null,
  provider: null,
  writerReady: null,
  hasResume: null,
  resumeName: "",
  hasJob: null,
  error: "",
};

const KEY_PROVIDERS = ["OpenAi", "Anthropic", "Gemini"] as const;
type KeyProvider = (typeof KEY_PROVIDERS)[number];
const isKeyProvider = (provider: Provider): provider is KeyProvider =>
  (KEY_PROVIDERS as readonly Provider[]).includes(provider);

const POLL_MS = 3000;

/**
 * What still stands between the user and a working session. `revision` re-runs the checks, so the
 * caller bumps it whenever the user may have changed something.
 */
export function useReadiness(revision: number): Readiness {
  const [state, setState] = useState<Readiness>(INITIAL);
  const [focus, setFocus] = useState(0);

  useEffect(() => {
    const onFocus = () => setFocus((value) => value + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  const readPermissions = useCallback(async () => {
    try {
      return await commands.getPermissionStatus();
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    let error = "";
    const attempt = async <T,>(read: () => Promise<T>): Promise<T | null> => {
      try {
        return await read();
      } catch (err) {
        error ||= formatIpcError(err);
        return null;
      }
    };

    const check = async () => {
      const [permissions, stt, answer, profile] = await Promise.all([
        readPermissions(),
        attempt(() => commands.getSttSettings()),
        attempt(() => commands.getAnswerSettings()),
        attempt(() => commands.getCandidateProfile()),
      ]);
      // Only the engine in use is asked about, so an unused key never opens a Keychain prompt.
      const transcriptionReady = !stt
        ? null
        : stt.engine === "ElevenLabs"
          ? ((await attempt(() => commands.getSecretKeyStatus("ElevenLabs")))?.configured ?? null)
          : await attempt(() => commands.getAppleSpeechStatus(null)).then((status) =>
              status ? status.authorization !== "Denied" && status.authorization !== "Restricted" : null,
            );
      const provider = answer?.provider ?? null;
      const writerReady = !provider
        ? null
        : isKeyProvider(provider)
          ? ((await attempt(() => commands.getSecretKeyStatus(provider)))?.configured ?? null)
          : ((await attempt(() => commands.getAccountStatus(provider)))?.signed_in ?? null);
      if (!active) return;
      setState({
        loaded: true,
        permissions,
        engine: stt?.engine ?? null,
        transcriptionReady,
        provider,
        writerReady,
        hasResume: profile ? profile.resume_text.trim() !== "" : null,
        resumeName: profile?.resume_file_name ?? "",
        hasJob: profile ? profile.job_description.trim() !== "" : null,
        error,
      });
    };

    void check();
    return () => {
      active = false;
    };
  }, [revision, focus, readPermissions]);

  // macOS does not announce permission changes, so keep looking while something is missing.
  const permissionsMissing = state.permissions !== null &&
    (state.permissions.screen_recording !== "Granted" || state.permissions.microphone === "Denied");
  useEffect(() => {
    if (!permissionsMissing) return;
    let active = true;
    const timer = setInterval(() => {
      void readPermissions().then((permissions) => {
        if (active && permissions) setState((current) => ({ ...current, permissions }));
      });
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [permissionsMissing, readPermissions]);

  return state;
}
