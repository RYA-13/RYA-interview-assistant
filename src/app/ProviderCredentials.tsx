import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  commands,
  type AccountStatus,
  type AnswerSettings,
  type ProviderSecretKey,
  type SecretKeyStatus,
} from "../bindings";
import { formatIpcError } from "../utils/error";

type AnswerProvider = AnswerSettings["provider"];
type KeyProvider = Exclude<ProviderSecretKey, "ElevenLabs">;
type AccountProvider = Parameters<typeof commands.getAccountStatus>[0];

const KEY_PROVIDERS: readonly AnswerProvider[] = ["OpenAi", "Anthropic", "Gemini"];

export function isKeyProvider(provider: AnswerProvider): provider is KeyProvider & AnswerProvider {
  return KEY_PROVIDERS.includes(provider);
}

function useBusySet() {
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const run = async (key: string, fn: () => Promise<void>, onError: (message: string) => void) => {
    setBusy((prev) => new Set(prev).add(key));
    try {
      await fn();
    } catch (err) {
      onError(formatIpcError(err));
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };
  return { busy, run };
}

/** Credentials for the provider currently chosen in the settings form. */
export function ProviderCredentials({ provider }: { provider: AnswerProvider }) {
  return isKeyProvider(provider) ? (
    <ApiKeyRow key={provider} provider={provider} />
  ) : (
    <AccountRow key={provider} provider={provider as AccountProvider} />
  );
}

/** One stored API key: its status, a way to save a new one, and a confirmed delete. */
export function ApiKeyRow({ provider, testId = "settings-key-status" }: {
  provider: ProviderSecretKey;
  testId?: string;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<SecretKeyStatus | null>(null);
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useBusySet();
  const name = t(`settings.providers.${provider}`);

  // Keyed by provider in the parent, so a late response for another provider never lands here.
  useEffect(() => {
    let active = true;
    commands
      .getSecretKeyStatus(provider)
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch((err: unknown) => {
        if (active) setError(formatIpcError(err));
      });
    return () => {
      active = false;
    };
  }, [provider]);

  const save = () =>
    run(
      "save",
      async () => {
        setError(null);
        setStatus(await commands.saveSecretKey(provider, draft));
        setDraft("");
      },
      setError,
    );
  const remove = () =>
    run(
      "delete",
      async () => {
        setError(null);
        setStatus(await commands.deleteSecretKey(provider));
        setConfirming(false);
      },
      setError,
    );

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="field-label mb-0">{t("settings.key.title", { provider: name })}</span>
        <span data-testid={testId} className={`text-xs ${status?.configured ? "text-ok" : "text-warn"}`}>
          {status === null
            ? t("settings.key.checking")
            : status.source === "Keychain"
              ? t("settings.key.keychain")
              : status.source === "Env"
                ? t("settings.key.env")
                : t("settings.key.missing")}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="password"
          autoComplete="off"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label={t("settings.key.inputLabel", { provider: name })}
          placeholder={t("settings.key.placeholder")}
          className="field min-w-56 flex-1"
        />
        <button type="button" className="btn" disabled={busy.has("save") || draft.trim().length === 0}
          onClick={() => void save()}>
          {t("settings.key.save")}
        </button>
        {status?.source === "Keychain" && !confirming && (
          <button type="button" className="btn btn-quiet btn-danger" onClick={() => setConfirming(true)}>
            {t("settings.key.delete")}
          </button>
        )}
      </div>

      {confirming && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex-1 text-[13px]">{t("settings.key.confirm", { provider: name })}</span>
          <button type="button" className="btn" autoFocus onClick={() => setConfirming(false)}>
            {t("workspace.cancel")}
          </button>
          <button type="button" className="btn btn-danger" disabled={busy.has("delete")} onClick={() => void remove()}>
            {t("settings.key.confirmDelete")}
          </button>
        </div>
      )}

      <p className="hint">{t(`settings.key.hint.${provider}`)}</p>
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

function AccountRow({ provider }: { provider: AccountProvider }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const { busy, run } = useBusySet();
  const name = t(`settings.cliNames.${provider}`);

  useEffect(() => {
    let active = true;
    commands
      .getAccountStatus(provider)
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch((err: unknown) => {
        if (active) setError(formatIpcError(err));
      });
    return () => {
      active = false;
    };
  }, [provider]);

  const login = () =>
    run(
      "login",
      async () => {
        setError(null);
        setStatus(await commands.loginAccount(provider));
      },
      setError,
    );
  const logout = () =>
    run(
      "logout",
      async () => {
        setError(null);
        setConfirmingLogout(false);
        setStatus(await commands.logoutAccount(provider));
      },
      setError,
    );

  const signedIn = status?.signed_in === true;
  const available = status?.available === true;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 border-y border-line py-2">
        <div className="min-w-40 flex-1">
          <h3 className="font-medium">{t("settings.account.title", { provider: name })}</h3>
          <span data-testid="settings-account-status" className={`text-xs ${signedIn ? "text-ok" : "text-warn"}`}>
            {status === null
              ? t("settings.account.checking")
              : !status.available
                ? t("settings.account.unavailable")
                : signedIn
                  ? t("settings.account.signedIn")
                  : t("settings.account.signedOut")}
          </span>
        </div>
        {!confirmingLogout && (
          <>
            <button type="button" className="btn" disabled={!available || signedIn || busy.has("login")}
              onClick={() => void login()}>
              {busy.has("login") ? t("settings.account.loggingIn") : t("settings.account.login")}
            </button>
            {signedIn && (
              <button type="button" className="btn btn-quiet btn-danger" disabled={busy.has("logout")}
                onClick={() => setConfirmingLogout(true)}>
                {t("settings.account.logout")}
              </button>
            )}
          </>
        )}
      </div>

      <p className="hint">{t("settings.account.managedByCli", { provider: name })}</p>
      {signedIn && (provider === "Codex" || provider === "ClaudeCode") && (
        <p className="hint">{t(`settings.account.note.${provider}`)}</p>
      )}
      {status?.message ? (
        <p data-testid="settings-account-message" className="text-xs text-muted">
          {status.message}
        </p>
      ) : null}

      {confirmingLogout && (
        <div
          role="alertdialog"
          aria-modal="false"
          aria-labelledby="settings-logout-title"
          aria-describedby="settings-logout-body"
          onKeyDown={(e) => {
            if (e.key === "Escape") setConfirmingLogout(false);
          }}
          className="space-y-2 rounded-panel bg-surface p-3"
        >
          <h4 id="settings-logout-title" className="font-semibold text-bad">
            {t("settings.account.logoutConfirmTitle", { provider: name })}
          </h4>
          <p id="settings-logout-body" className="text-[13px] text-muted">
            {t("settings.account.logoutConfirmBody", { provider: name })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn" autoFocus onClick={() => setConfirmingLogout(false)}>
              {t("settings.account.logoutKeep")}
            </button>
            <button type="button" className="btn btn-danger" disabled={busy.has("logout")}
              onClick={() => void logout()}>
              {t("settings.account.logoutConfirm")}
            </button>
          </div>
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
