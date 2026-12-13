import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Mic } from "lucide-react";

import {
  commands,
  type AppleSpeechStatus,
  type SttEngine,
} from "../bindings";
import { formatIpcError } from "../utils/error";

const ENGINES: readonly SttEngine[] = ["ElevenLabs", "AppleSpeech"];

/** Chooses which engine transcribes live sessions and shows Apple Speech readiness. */
export function SpeechEngineCard() {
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

  const refreshStatus = useCallback(async () => {
    try {
      const next = await commands.getAppleSpeechStatus(null);
      if (mounted.current) setStatus(next);
    } catch (err) {
      if (mounted.current) setError(formatIpcError(err));
    }
  }, []);

  useEffect(() => {
    commands
      .getSttSettings()
      .then((settings) => {
        if (!mounted.current) return;
        // A choice made while this load was in flight wins.
        setEngine((current) => current ?? settings.engine);
        if (settings.engine === "AppleSpeech") void refreshStatus();
      })
      .catch((err: unknown) => {
        if (mounted.current) setError(formatIpcError(err));
      });
  }, [refreshStatus]);

  const choose = async (next: SttEngine) => {
    if (busy || next === engine) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await commands.saveSttSettings({ engine: next });
      if (!mounted.current) return;
      setEngine(saved.engine);
      if (saved.engine === "AppleSpeech") await refreshStatus();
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
    } catch (err) {
      if (mounted.current) setError(formatIpcError(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <section
      data-testid="speech-engine-card"
      aria-labelledby="speech-engine-title"
      className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4"
    >
      <div className="flex items-center gap-2">
        <Mic className="h-4 w-4 text-indigo-300" />
        <h3 id="speech-engine-title" className="text-sm font-semibold text-white">
          {t("settings.stt.title")}
        </h3>
      </div>
      <p className="text-xs text-slate-400">{t("settings.stt.description")}</p>

      <div role="radiogroup" aria-labelledby="speech-engine-title" className="grid gap-2 sm:grid-cols-2">
        {ENGINES.map((value) => (
          <label
            key={value}
            className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-xs ${
              engine === value
                ? "border-indigo-400/60 bg-indigo-500/10"
                : "border-slate-700 hover:bg-slate-800/60"
            }`}
          >
            <input
              type="radio"
              name="stt-engine"
              value={value}
              checked={engine === value}
              disabled={busy || engine === null}
              onChange={() => void choose(value)}
              className="mt-0.5"
            />
            <span className="space-y-0.5">
              <span className="block font-medium text-white">{t(`settings.stt.engines.${value}.name`)}</span>
              <span className="block text-slate-400">{t(`settings.stt.engines.${value}.hint`)}</span>
            </span>
          </label>
        ))}
      </div>

      {engine === "AppleSpeech" && (
        <div data-testid="apple-speech-status" className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs">
          {status === null ? (
            <p role="status" className="text-slate-400">
              {t("settings.stt.apple.checking")}
            </p>
          ) : (
            <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-slate-300">
                <dt className="text-slate-500">{t("settings.stt.apple.permission")}</dt>
                <dd>{t(`settings.stt.apple.authorization.${status.authorization}`)}</dd>
                <dt className="text-slate-500">{t("settings.stt.apple.language")}</dt>
                <dd>
                  {status.locale}
                  {" · "}
                  {status.available ? t("settings.stt.apple.ready") : t("settings.stt.apple.unavailable")}
                </dd>
                <dt className="text-slate-500">{t("settings.stt.apple.privacy")}</dt>
                <dd>{status.on_device ? t("settings.stt.apple.onDevice") : t("settings.stt.apple.online")}</dd>
              </dl>
              {status.authorization === "NotDetermined" && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void allow()}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {t("settings.stt.apple.allow")}
                </button>
              )}
              {(status.authorization === "Denied" || status.authorization === "Restricted") && (
                <p role="note" className="text-amber-200">
                  {t("settings.stt.apple.deniedHint")}
                </p>
              )}
            </>
          )}
          <p className="text-slate-500">{t("settings.stt.apple.languageNote")}</p>
          <p className="text-slate-500">{t("settings.stt.apple.dictationNote")}</p>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}
    </section>
  );
}
