import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  commands,
  type AppleSpeechStatus,
  type SttEngine,
} from "../bindings";
import { Segmented } from "../ui/Segmented";
import { formatIpcError } from "../utils/error";
import { ApiKeyRow } from "./ProviderCredentials";

const ENGINES: readonly SttEngine[] = ["ElevenLabs", "AppleSpeech"];

/** Chooses which engine transcribes live sessions and shows Apple Speech readiness. */
export function SpeechEngineCard({ onChanged, permissionRevision = 0 }: {
  onChanged?: () => void;
  permissionRevision?: number;
}) {
  const { t } = useTranslation();
  const [engine, setEngine] = useState<SttEngine | null>(null);
  const [status, setStatus] = useState<AppleSpeechStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refreshStatus = useCallback(() => commands.getAppleSpeechStatus(null)
    .then((next) => {
      if (mounted.current) setStatus(next);
    })
    .catch((err: unknown) => {
      if (mounted.current) setError(formatIpcError(err));
    }), []);

  useEffect(() => {
    commands
      .getSttSettings()
      .then((settings) => {
        if (!mounted.current) return;
        // A choice made while this load was in flight wins.
        setEngine((current) => current ?? settings.engine);
      })
      .catch((err: unknown) => {
        if (mounted.current) setError(formatIpcError(err));
      });
  }, []);

  useEffect(() => {
    if (engine !== "AppleSpeech") return;
    void refreshStatus();
    const refreshOnFocus = () => void refreshStatus();
    window.addEventListener("focus", refreshOnFocus);
    return () => window.removeEventListener("focus", refreshOnFocus);
  }, [engine, permissionRevision, refreshStatus]);

  const choose = async (next: SttEngine) => {
    if (busy || next === engine) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await commands.saveSttSettings({ engine: next });
      if (!mounted.current) return;
      setEngine(saved.engine);
      onChanged?.();
    } catch (err) {
      if (mounted.current) setError(formatIpcError(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const allow = async () => {
    setBusy(true);
    setError(null);
    try {
      await commands.requestAppleSpeechPermission();
      await refreshStatus();
      if (mounted.current) onChanged?.();
    } catch (err) {
      if (mounted.current) setError(formatIpcError(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <div data-testid="speech-engine-card" className="space-y-2">
      <Segmented label={t("settings.stt.title")} value={engine} disabled={busy || engine === null}
        onChange={(next) => void choose(next)}
        options={ENGINES.map((value) => ({ value, label: t(`settings.stt.engines.${value}.name`) }))} />
      {engine && <p className="hint">{t(`settings.stt.engines.${engine}.hint`)}</p>}

      {engine === "ElevenLabs" && <ApiKeyRow provider="ElevenLabs" testId="elevenlabs-key-status" />}

      {engine === "AppleSpeech" && (
        <div data-testid="apple-speech-status" className="space-y-1.5">
          {status === null ? (
            <p role="status" className="text-muted">
              {t("settings.stt.apple.checking")}
            </p>
          ) : (
            <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px] text-muted">
                <dt className="text-subtle">{t("settings.stt.apple.permission")}</dt>
                <dd>{t(`settings.stt.apple.authorization.${status.authorization}`)}</dd>
                <dt className="text-subtle">{t("settings.stt.apple.language")}</dt>
                <dd>
                  {status.locale}
                  {" · "}
                  {status.available ? t("settings.stt.apple.ready") : t("settings.stt.apple.unavailable")}
                </dd>
                <dt className="text-subtle">{t("settings.stt.apple.privacy")}</dt>
                <dd>{status.on_device ? t("settings.stt.apple.onDevice") : t("settings.stt.apple.online")}</dd>
              </dl>
              {status.authorization === "NotDetermined" && (
                <button type="button" className="btn" disabled={busy} onClick={() => void allow()}>
                  {t("settings.stt.apple.allow")}
                </button>
              )}
              {status.authorization === "Denied" && (
                <p role="note" className="text-xs text-warn">{t("settings.stt.apple.deniedHint")}</p>
              )}
              {status.authorization === "Restricted" && (
                <p role="note" className="text-xs text-warn">{t("settings.stt.apple.restrictedHint")}</p>
              )}
            </>
          )}
          <p className="hint">{t("settings.stt.apple.languageNote")}</p>
          <p className="hint">{t("settings.stt.apple.dictationNote")}</p>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
