import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { commands, type AnswerSettings } from "../bindings";
import { formatIpcError } from "../utils/error";
import { ProviderCredentials } from "./ProviderCredentials";
import { SpeechEngineCard } from "./SpeechEngineCard";

type Provider = AnswerSettings["provider"];
type AnswerLanguage = AnswerSettings["language"];
type AnswerLength = AnswerSettings["length"];

const PROVIDERS: readonly Provider[] = ["OpenAi", "Anthropic", "Gemini", "ClaudeCode", "Codex"];
// These list their models locally, without an API key, so the list is loaded right away.
const isCliProvider = (provider: Provider | undefined) => provider === "Codex" || provider === "ClaudeCode";
const LANGUAGES: readonly AnswerLanguage[] = ["Auto", "Id", "En"];
const LENGTHS: readonly AnswerLength[] = ["Short", "Standard", "Detailed"];

const fieldClass =
  "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none disabled:opacity-60";
const buttonClass =
  "rounded-lg border border-slate-700 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50";

function normalize(settings: AnswerSettings): AnswerSettings {
  return { ...settings, model: settings.model.trim(), base_url: settings.base_url.trim() };
}

function isValidBaseUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export const SettingsTab = memo(function SettingsTab() {
  const { t } = useTranslation();
  const [saved, setSaved] = useState<AnswerSettings | null>(null);
  const [draft, setDraft] = useState<AnswerSettings | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [justSaved, setJustSaved] = useState(false);
  const [models, setModels] = useState<{ key: string; ids: string[] } | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState("");

  const cliProvider = isCliProvider(draft?.provider) ? draft?.provider : undefined;
  useEffect(() => {
    if (!cliProvider) return;
    let active = true;
    setModelsError("");
    commands
      .listProviderModels(cliProvider, "")
      .then((ids) => {
        if (active) setModels({ key: `${cliProvider}|`, ids });
      })
      .catch((err: unknown) => {
        if (active) setModelsError(formatIpcError(err));
      });
    return () => {
      active = false;
    };
  }, [cliProvider]);

  useEffect(() => {
    let active = true;
    commands
      .getAnswerSettings()
      .then((settings) => {
        if (!active) return;
        setSaved(settings);
        // Edits made while the first load was in flight are kept.
        setDraft((current) => current ?? settings);
      })
      .catch((err: unknown) => {
        if (active) setError(formatIpcError(err));
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  if (!draft || !saved) {
    return error ? (
      <div className="space-y-2">
        <p role="alert" className="text-rose-300">
          {t("settings.loadFailed", { message: error })}
        </p>
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            setError("");
            setAttempt((n) => n + 1);
          }}
        >
          {t("settings.retry")}
        </button>
      </div>
    ) : (
      <p role="status">{t("settings.loading")}</p>
    );
  }

  const edit = (patch: Partial<AnswerSettings>) => {
    setJustSaved(false);
    setDraft((current) => (current ? { ...current, ...patch } : current));
  };

  const normalized = normalize(draft);
  const dirty =
    normalized.provider !== saved.provider ||
    normalized.model !== saved.model ||
    normalized.base_url !== saved.base_url ||
    normalized.language !== saved.language ||
    normalized.length !== saved.length;
  const baseUrlInvalid = draft.provider === "OpenAi" && !isValidBaseUrl(draft.base_url);

  async function save() {
    if (!draft || saving) return;
    const submitted = draft;
    setSaving(true);
    setError("");
    try {
      const result = await commands.saveAnswerSettings(normalize(submitted));
      setSaved(result);
      // Keep edits typed while the save was in flight.
      setDraft((current) => (current === submitted ? result : current));
      setJustSaved(true);
    } catch (err) {
      setError(formatIpcError(err));
    } finally {
      setSaving(false);
    }
  }

  const hasModelList = draft.provider !== "Antigravity";
  const modelsKey = `${draft.provider}|${draft.provider === "OpenAi" ? draft.base_url.trim() : ""}`;
  // A list loaded for another provider or endpoint is not offered.
  const modelIds = models?.key === modelsKey ? models.ids : null;

  async function loadModels() {
    if (!draft || loadingModels) return;
    const key = modelsKey;
    setLoadingModels(true);
    setModelsError("");
    try {
      const ids = await commands.listProviderModels(draft.provider, draft.base_url.trim());
      setModels({ key, ids });
    } catch (err) {
      setModelsError(formatIpcError(err));
    } finally {
      setLoadingModels(false);
    }
  }

  return (
    <div className="space-y-5">
      <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-white">{t("settings.title")}</h2>
          <p className="text-xs text-slate-400">{t("settings.description")}</p>
        </div>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (dirty && !baseUrlInvalid) void save();
          }}
        >
          <div className="grid gap-4 md:grid-cols-2">
            <label className="space-y-1.5 text-xs font-medium text-slate-300">
              <span>{t("settings.provider")}</span>
              <select
                value={draft.provider}
                onChange={(e) => {
                  setModelsError("");
                  // A model name from one provider is meaningless to another.
                  const provider = e.target.value as Provider;
                  edit({ provider, model: provider === saved.provider ? saved.model : "" });
                }}
                className={fieldClass}
              >
                {PROVIDERS.map((provider) => (
                  <option key={provider} value={provider}>
                    {t(`settings.providers.${provider}`)}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1.5">
              <label htmlFor="settings-model" className="block text-xs font-medium text-slate-300">
                {t("settings.model")}
              </label>
              <input
                id="settings-model"
                type="text"
                value={draft.model}
                onChange={(e) => edit({ model: e.target.value })}
                placeholder={t("settings.modelPlaceholder")}
                autoComplete="off"
                spellCheck={false}
                aria-describedby="settings-model-hint"
                className={fieldClass}
              />
              <p id="settings-model-hint" className="text-[11px] text-slate-500">
                {t("settings.modelHint")}
              </p>
              {hasModelList && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    disabled={loadingModels || baseUrlInvalid}
                    onClick={() => void loadModels()}
                    className={buttonClass}
                  >
                    {loadingModels ? t("settings.models.loading") : t("settings.models.load")}
                  </button>
                  {modelIds !== null && (
                    modelIds.length === 0 ? (
                      <p role="status" className="text-[11px] text-slate-400">
                        {t("settings.models.empty")}
                      </p>
                    ) : (
                      <select
                        aria-label={t("settings.models.pick", { count: modelIds.length })}
                        value={modelIds.includes(draft.model.trim()) ? draft.model.trim() : ""}
                        onChange={(e) => e.target.value && edit({ model: e.target.value })}
                        className={fieldClass}
                      >
                        <option value="">{t("settings.models.pick", { count: modelIds.length })}</option>
                        {modelIds.map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))}
                      </select>
                    )
                  )}
                  {modelsError && (
                    <p role="alert" className="text-[11px] text-rose-300">
                      {modelsError}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {draft.provider === "OpenAi" && (
            <div className="space-y-1.5">
              <label htmlFor="settings-base-url" className="block text-xs font-medium text-slate-300">
                {t("settings.baseUrl")}
              </label>
              <input
                id="settings-base-url"
                type="url"
                value={draft.base_url}
                onChange={(e) => edit({ base_url: e.target.value })}
                placeholder={t("settings.baseUrlPlaceholder")}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={baseUrlInvalid}
                aria-describedby="settings-base-url-hint"
                className={`${fieldClass} ${baseUrlInvalid ? "border-rose-500" : ""}`}
              />
              <p
                id="settings-base-url-hint"
                className={`text-[11px] ${baseUrlInvalid ? "text-rose-300" : "text-slate-500"}`}
              >
                {baseUrlInvalid ? t("settings.baseUrlInvalid") : t("settings.baseUrlHint")}
              </p>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <label className="space-y-1.5 text-xs font-medium text-slate-300">
              <span>{t("settings.language")}</span>
              <select
                value={draft.language}
                onChange={(e) => edit({ language: e.target.value as AnswerLanguage })}
                className={fieldClass}
              >
                {LANGUAGES.map((language) => (
                  <option key={language} value={language}>
                    {t(`settings.languages.${language}`)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1.5 text-xs font-medium text-slate-300">
              <span>{t("settings.length")}</span>
              <select
                value={draft.length}
                onChange={(e) => edit({ length: e.target.value as AnswerLength })}
                className={fieldClass}
              >
                {LENGTHS.map((length) => (
                  <option key={length} value={length}>
                    {t(`settings.lengths.${length}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>


          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={!dirty || saving || baseUrlInvalid}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {t("settings.save")}
            </button>
            <span role="status" className="text-xs text-slate-400">
              {saving
                ? t("settings.saving")
                : dirty
                  ? t("settings.unsaved")
                  : justSaved
                    ? t("settings.saved")
                    : ""}
            </span>
          </div>

          {error && (
            <p role="alert" className="text-xs text-rose-300">
              {t("settings.saveFailed", { message: error })}
            </p>
          )}
        </form>
      </section>

      <ProviderCredentials provider={draft.provider} />

      <SpeechEngineCard />
    </div>
  );
});
