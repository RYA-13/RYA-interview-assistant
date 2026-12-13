import { useEffect, useState } from "react";

import { commands, type AnswerSettings, type SttEngine } from "../bindings";
import { formatIpcError } from "../utils/error";
import { usePermissionStatus, type Permissions } from "./usePermissionStatus";

export type Provider = AnswerSettings["provider"];

export interface Readiness {
  /** False until the first check finished. */
  loaded: boolean;
  permissions: Permissions;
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

const INITIAL: Omit<Readiness, "permissions"> = {
  loaded: false,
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

/**
 * What still stands between the user and a working session. `revision` re-runs the checks, so the
 * caller bumps it whenever the user may have changed something.
 */
export function useReadiness(revision: number): Readiness {
  const [state, setState] = useState(INITIAL);
  const permissions = usePermissionStatus(revision);
  const [focus, setFocus] = useState(0);

  useEffect(() => {
    const onFocus = () => setFocus((value) => value + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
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
      const [stt, answer, profile] = await Promise.all([
        attempt(() => commands.getSttSettings()),
        attempt(() => commands.getAnswerSettings()),
        attempt(() => commands.getCandidateProfile()),
      ]);
      // Only the engine in use is asked about, so an unused key never opens a Keychain prompt.
      const transcriptionReady = stt?.engine === "ElevenLabs"
        ? ((await attempt(() => commands.getSecretKeyStatus("ElevenLabs")))?.configured ?? null)
        : null;
      const provider = answer?.provider ?? null;
      const writerReady = !provider
        ? null
        : isKeyProvider(provider)
          ? ((await attempt(() => commands.getSecretKeyStatus(provider)))?.configured ?? null)
          : ((await attempt(() => commands.getAccountStatus(provider)))?.signed_in ?? null);
      if (!active) return;
      setState({
        loaded: true,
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
  }, [revision, focus]);

  const speech = permissions.status?.speech_recognition;
  return {
    ...state,
    permissions,
    loaded: state.loaded && Boolean(permissions.status || permissions.error),
    transcriptionReady: state.engine === "AppleSpeech" && speech
      ? speech !== "Denied" && speech !== "Restricted"
      : state.transcriptionReady,
  };
}
