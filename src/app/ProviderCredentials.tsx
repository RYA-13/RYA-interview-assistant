import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, LogIn, LogOut, UserRound } from "lucide-react";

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

const inputClass =
  "min-w-64 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none";
const buttonClass =
  "rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";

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
    <ApiKeyCard key={provider} provider={provider} />
  ) : (
    <AccountCard key={provider} provider={provider as AccountProvider} />
  );
}

function ApiKeyCard({ provider }: { provider: KeyProvider }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<SecretKeyStatus | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useBusySet();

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
      },
      setError,
    );

  return (
    <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-amber-300" />
            <h3 className="text-sm font-semibold text-white">
              {t("settings.key.title", { provider: t(`settings.providers.${provider}`) })}
            </h3>
          </div>
          <p className="text-xs text-slate-400">{t(`settings.key.hint.${provider}`)}</p>
        </div>
        <span
          data-testid="settings-key-status"
          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
            status?.configured
              ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
              : "border-amber-500/30 bg-amber-500/15 text-amber-300"
          }`}
        >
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
          aria-label={t("settings.key.inputLabel", { provider: t(`settings.providers.${provider}`) })}
          placeholder={t("settings.key.placeholder")}
          className={inputClass}
        />
        <button
          type="button"
          disabled={busy.has("save") || draft.trim().length === 0}
          onClick={() => void save()}
          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          {t("settings.key.save")}
        </button>
        {status?.source === "Keychain" && (
          <button
            type="button"
            disabled={busy.has("delete")}
            onClick={() => void remove()}
            className={`${buttonClass} text-rose-300`}
          >
            {t("settings.key.delete")}
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}
    </section>
  );
}

function AccountCard({ provider }: { provider: AccountProvider }) {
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
    <section
      aria-labelledby="settings-account-title"
      className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <UserRound className="h-4 w-4 text-sky-300" />
            <h3 id="settings-account-title" className="text-sm font-semibold text-white">
              {t("settings.account.title", { provider: name })}
            </h3>
          </div>
          <p className="text-xs text-slate-400">{t("settings.account.managedByCli", { provider: name })}</p>
        </div>
        <span
          data-testid="settings-account-status"
          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
            signedIn
              ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
              : "border-amber-500/30 bg-amber-500/15 text-amber-300"
          }`}
        >
          {status === null
            ? t("settings.account.checking")
            : !status.available
              ? t("settings.account.unavailable")
              : signedIn
                ? t("settings.account.signedIn")
                : t("settings.account.signedOut")}
        </span>
      </div>

      {signedIn && (provider === "Codex" || provider === "ClaudeCode") && (
        <p className="text-xs text-slate-300">{t(`settings.account.note.${provider}`)}</p>
      )}

      {status?.message ? (
        <p data-testid="settings-account-message" className="text-xs text-slate-300">
          {status.message}
        </p>
      ) : null}

      {!confirmingLogout && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!available || signedIn || busy.has("login")}
            onClick={() => void login()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <LogIn className="h-3.5 w-3.5" />
            {busy.has("login") ? t("settings.account.loggingIn") : t("settings.account.login")}
          </button>
          {signedIn && (
            <button
              type="button"
              disabled={busy.has("logout")}
              onClick={() => setConfirmingLogout(true)}
              className={`${buttonClass} inline-flex items-center gap-1.5 text-rose-300`}
            >
              <LogOut className="h-3.5 w-3.5" />
              {t("settings.account.logout")}
            </button>
          )}
        </div>
      )}

      {confirmingLogout && (
        <div
          role="alertdialog"
          aria-modal="false"
          aria-labelledby="settings-logout-title"
          aria-describedby="settings-logout-body"
          onKeyDown={(e) => {
            if (e.key === "Escape") setConfirmingLogout(false);
          }}
          className="space-y-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3"
        >
          <h4 id="settings-logout-title" className="text-xs font-semibold text-rose-100">
            {t("settings.account.logoutConfirmTitle", { provider: name })}
          </h4>
          <p id="settings-logout-body" className="text-xs text-rose-100/90">
            {t("settings.account.logoutConfirmBody", { provider: name })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmingLogout(false)}
              className={buttonClass}
            >
              {t("settings.account.logoutKeep")}
            </button>
            <button
              type="button"
              disabled={busy.has("logout")}
              onClick={() => void logout()}
              className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
            >
              {t("settings.account.logoutConfirm")}
            </button>
          </div>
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
