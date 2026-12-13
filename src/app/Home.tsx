import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TriangleAlert } from "lucide-react";

import { commands, type OverlayState } from "../bindings";
import { formatIpcError } from "../utils/error";
import { missingPermissions, PermissionGuide } from "./PermissionGuide";
import type { SessionDraft } from "./sessionDraft";
import type { Readiness } from "./useReadiness";

/** How many things must be fixed before a session can work. */
export function blockerCount(readiness: Readiness): number {
  const permissions = readiness.permissions && missingPermissions(readiness.permissions).length > 0;
  // A missing Apple Speech permission is already part of the permission blocker.
  const transcription = readiness.engine === "ElevenLabs" && readiness.transcriptionReady === false;
  return [permissions, transcription, readiness.writerReady === false].filter(Boolean).length;
}

interface HomeProps {
  draft: SessionDraft;
  readiness: Readiness;
  overlay: OverlayState;
  onPrepare: () => void;
  onSettings: () => void;
  onRecheck: () => void;
  onToggleOverlay: () => void;
  onToggleProtection: () => void;
}

export function Home({
  draft, readiness, overlay, onPrepare, onSettings, onRecheck, onToggleOverlay, onToggleProtection,
}: HomeProps) {
  const { t } = useTranslation();
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState("");
  const blockers = blockerCount(readiness);
  const translate = draft.mode === "Translate";
  const { provider } = readiness;
  const providerName = provider ? t(`settings.providers.${provider}`) : "";
  const accountProvider = provider === "Codex" || provider === "ClaudeCode" || provider === "Antigravity"
    ? provider : null;
  const target = translate ? "" : draft.role.trim() && draft.company.trim()
    ? t("home.roleAt", { role: draft.role.trim(), company: draft.company.trim() })
    : draft.role.trim() || draft.company.trim();

  async function signIn() {
    if (!accountProvider) return;
    setSigningIn(true);
    setSignInError("");
    try {
      await commands.loginAccount(accountProvider);
      onRecheck();
    } catch (err) {
      setSignInError(formatIpcError(err));
    } finally {
      setSigningIn(false);
    }
  }

  const permissionsOk = readiness.permissions !== null && missingPermissions(readiness.permissions).length === 0;
  const ready = [
    permissionsOk && { name: t("home.permissions"), detail: t("home.permissionsOk") },
    readiness.transcriptionReady && readiness.engine && {
      name: t("home.transcription"), detail: t(`home.engine.${readiness.engine}`),
    },
    readiness.writerReady && { name: t("home.writer"), detail: providerName },
    overlay.visible && overlay.content_protected && { name: t("home.overlay"), detail: t("home.overlayOk") },
    !translate && readiness.hasResume && { name: t("home.resume"), detail: t("home.resumeOk") },
  ].filter((item) => !!item);

  return (
    <div className="pt-6">
      <h1 className="font-serif text-[36px] leading-[44px] font-medium tracking-[-0.01em]">
        {!readiness.loaded ? t("home.checking") : blockers === 0 ? t("home.ready")
          : blockers === 1 ? t("home.oneBlocker") : t("home.manyBlockers", { total: blockers })}
      </h1>
      <p className="mt-3.5 max-w-[56ch] font-serif text-lg leading-[30px] text-muted">
        {t(`workspace.modes.${draft.mode}.title`)}
        {target && <> {t("home.for")} <b className="font-semibold text-ink">{target}</b></>}
        , {t("home.inLanguage", { language: t(`home.languageName.${draft.language}`) })}
        {!translate && <>, {t("home.autoAnswer")}{" "}
          <b className="font-semibold text-ink">{t(draft.autoAnswer ? "home.on" : "home.off")}</b></>}
        .{" "}
        <button type="button" className="font-sans text-sm text-accent underline underline-offset-2" onClick={onPrepare}>
          {t("home.edit")}
        </button>
      </p>

      <PermissionGuide onGranted={onRecheck} />

      {readiness.writerReady === false && provider && (
        <Blocker title={t(accountProvider ? "home.signedOut" : "home.keyMissing", { provider: providerName })}
          body={t("home.writerWhy")} error={signInError}>
          {accountProvider ? (
            <button type="button" className="btn btn-primary btn-large" disabled={signingIn} onClick={() => void signIn()}>
              {signingIn ? t("settings.account.loggingIn") : t("home.signIn", { provider: providerName })}
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-large" onClick={onSettings}>{t("home.addKey")}</button>
          )}
        </Blocker>
      )}
      {readiness.engine === "ElevenLabs" && readiness.transcriptionReady === false && (
        <Blocker title={t("home.keyMissing", { provider: "ElevenLabs" })} body={t("home.transcriptionWhy")}>
          <button type="button" className="btn btn-primary btn-large" onClick={onSettings}>{t("home.addKey")}</button>
        </Blocker>
      )}

      <div className="mt-4">
        {!translate && readiness.hasResume === false && (
          <Warning title={t("home.noResume")} body={t("home.noResumeBody")} action={t("home.addResume")} onAction={onPrepare} />
        )}
        {!overlay.visible && (
          <Warning title={t("home.overlayHidden")} body={t("home.overlayHiddenBody")} action={t("home.show")}
            onAction={onToggleOverlay} />
        )}
        {!overlay.content_protected && (
          <Warning title={t("home.unprotected")} body={t("home.unprotectedBody")} action={t("home.protect")}
            onAction={onToggleProtection} />
        )}
      </div>

      {ready.length > 0 && (
        <section className="mt-9" aria-label={t("home.readyList")}>
          <h2 className="mb-1.5 text-[13px] font-medium text-subtle">{t("home.readyList")}</h2>
          <ul>
            {ready.map((item) => (
              <li key={item.name} className="flex gap-3 py-2">
                <b className="w-[150px] flex-none font-medium">{item.name}</b>
                <span className="text-muted">{item.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Blocker({ title, body, error, children }: {
  title: string;
  body: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="mt-6 flex flex-wrap items-start gap-4 rounded-panel bg-surface px-6 py-5">
      <TriangleAlert size={22} aria-hidden="true" className="mt-0.5 flex-none text-warn" />
      <div className="min-w-48 flex-1">
        <h2 className="font-serif text-lg leading-[26px] font-semibold">{title}</h2>
        <p className="mt-0.5 text-muted">{body}</p>
        {error && <p role="alert" className="mt-1 text-xs text-bad">{error}</p>}
      </div>
      {children}
    </section>
  );
}

function Warning({ title, body, action, onAction }: {
  title: string;
  body: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-line px-6 py-3.5">
      <p className="min-w-48 flex-1 text-muted"><b className="font-semibold text-ink">{title}</b> {body}</p>
      <button type="button" className="btn" onClick={onAction}>{action}</button>
    </div>
  );
}
