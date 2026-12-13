import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { commands, type AnswerSettings } from "../bindings";
import { formatIpcError } from "../utils/error";
import { ProviderCredentials } from "./ProviderCredentials";

type Provider = AnswerSettings["provider"];

const PROVIDERS: readonly Provider[] = ["OpenAi", "Anthropic", "Gemini", "ClaudeCode", "Codex"];
// These list their models locally, without an API key, so the list is loaded right away.
const isCliProvider = (provider: Provider | undefined) => provider === "Codex" || provider === "ClaudeCode";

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

/** Which AI writes the answers, and the key or account it uses. */
export const SettingsTab = memo(function SettingsTab({ onChanged }: { onChanged?: () => void }) {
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
        <p role="alert" className="text-bad">
          {t("settings.loadFailed", { message: error })}
        </p>
        <button
          type="button"
          className="btn"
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
    normalized.base_url !== saved.base_url;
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
      onChanged?.();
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
    <div className="space-y-3">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !baseUrlInvalid) void save();
        }}
      >
        <div className="grid grid-cols-2 gap-3.5">
          <label>
            <span className="field-label">{t("settings.provider")}</span>
            <select
              value={draft.provider}
              onChange={(e) => {
                setModelsError("");
                // A model name from one provider is meaningless to another.
                const provider = e.target.value as Provider;
                edit({ provider, model: provider === saved.provider ? saved.model : "" });
              }}
              className="field"
            >
              {PROVIDERS.map((provider) => (
                <option key={provider} value={provider}>
                  {t(`settings.providers.${provider}`)}
                </option>
              ))}
            </select>
          </label>

          <div>
            <label htmlFor="settings-model" className="field-label">
              {t("settings.model")}
            </label>
            <div className="flex gap-1.5">
              <input
                id="settings-model"
                type="text"
                value={draft.model}
                onChange={(e) => edit({ model: e.target.value })}
                placeholder={t("settings.modelPlaceholder")}
                autoComplete="off"
                spellCheck={false}
                aria-describedby="settings-model-hint"
                className="field min-w-0"
              />
              {hasModelList && (
                <button
                  type="button"
                  disabled={loadingModels || baseUrlInvalid}
                  onClick={() => void loadModels()}
                  aria-label={t("settings.models.load")}
                  className="btn"
                >
                  {loadingModels ? t("settings.models.loading") : t("settings.models.short")}
                </button>
              )}
            </div>
            {modelIds !== null && (
              modelIds.length === 0 ? (
                <p role="status" className="hint mt-1">
                  {t("settings.models.empty")}
                </p>
              ) : (
                <select
                  aria-label={t("settings.models.pick", { count: modelIds.length })}
                  value={modelIds.includes(draft.model.trim()) ? draft.model.trim() : ""}
                  onChange={(e) => e.target.value && edit({ model: e.target.value })}
                  className="field mt-1.5"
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
            <p id="settings-model-hint" className="hint mt-1">
              {t("settings.modelHint")}
            </p>
            {modelsError && (
              <p role="alert" className="text-xs text-bad">
                {modelsError}
              </p>
            )}
          </div>
        </div>

        {draft.provider === "OpenAi" && (
          <div>
            <label htmlFor="settings-base-url" className="field-label">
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
              className={`field ${baseUrlInvalid ? "!border-bad" : ""}`}
            />
            <p id="settings-base-url-hint" className={`mt-1 text-xs ${baseUrlInvalid ? "text-bad" : "text-subtle"}`}>
              {baseUrlInvalid ? t("settings.baseUrlInvalid") : t("settings.baseUrlHint")}
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-3">
          <span role="status" className="hint">
            {saving
              ? t("settings.saving")
              : dirty
                ? t("settings.unsaved")
                : justSaved
                  ? t("settings.saved")
                  : ""}
          </span>
          <button type="submit" disabled={!dirty || saving || baseUrlInvalid} className="btn btn-primary">
            {t("settings.save")}
          </button>
        </div>

        {error && (
          <p role="alert" className="text-xs text-bad">
            {t("settings.saveFailed", { message: error })}
          </p>
        )}
      </form>

      <ProviderCredentials provider={draft.provider} />
    </div>
  );
});
