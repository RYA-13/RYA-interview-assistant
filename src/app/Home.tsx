import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines, Check, Circle, Mic, Monitor, PenLine, TriangleAlert, Type, type LucideIcon } from "lucide-react";

import { commands, type OverlayState, type PermissionState } from "../bindings";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { formatIpcError } from "../utils/error";
import { PermissionGuide } from "./PermissionGuide";
import { LANGUAGES, MODES, type SessionDraft } from "./sessionDraft";
import type { Readiness } from "./useReadiness";

/** How many things must be fixed before a session can work. */
export function blockerCount(readiness: Readiness): number {
  // A missing Apple Speech permission is already part of the permission blocker.
  const transcription = readiness.engine === "ElevenLabs" && readiness.transcriptionReady === false;
  return [readiness.permissions.blocked, transcription, readiness.writerReady === false].filter(Boolean).length;
}

interface HomeProps {
  draft: SessionDraft;
  setDraft: Dispatch<SetStateAction<SessionDraft>>;
  readiness: Readiness;
  overlay: OverlayState;
  onPrepare: () => void;
  onSettings: () => void;
  onRecheck: () => void;
  onToggleOverlay: () => void;
  onToggleProtection: () => void;
}

type Tone = "ok" | "later" | "warn" | "blocked";

export function Home({
  draft, setDraft, readiness, overlay, onPrepare, onSettings, onRecheck, onToggleOverlay, onToggleProtection,
}: HomeProps) {
  const { t } = useTranslation();
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState("");
  const blockers = blockerCount(readiness);
  const translate = draft.mode === "Translate";
  const { provider, engine } = readiness;
  const permissions = readiness.permissions.status;
  const providerName = provider ? t(`settings.providers.${provider}`) : "";
  const accountProvider = provider === "Codex" || provider === "ClaudeCode" || provider === "Antigravity"
    ? provider : null;
  const edit = (patch: Partial<SessionDraft>) => setDraft((current) => ({ ...current, ...patch }));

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

  const access = (state: PermissionState | undefined): [Tone, string] =>
    state === "Granted" ? ["ok", t("chain.allowed")]
      : state === undefined ? ["later", t("chain.unchecked")]
        : ["blocked", t(state === "NotDetermined" ? "permissions.state.NotDetermined" : "chain.denied")];
  // Granted while RYA was already open: capture starts working only after a restart.
  const systemAudio: [Tone, string] = readiness.permissions.restartReady
    ? ["warn", t("chain.restart")] : access(permissions?.screen_recording);

  const speechBlocked = !!permissions?.speech_required
    && permissions.speech_recognition !== "Granted" && permissions.speech_recognition !== "NotDetermined";
  const transcription: [Tone, string] = speechBlocked || readiness.transcriptionReady === false
    ? ["blocked", t(engine === "ElevenLabs" ? "chain.noKey" : "chain.denied")]
    : readiness.transcriptionReady ? ["ok", t("chain.ready")] : ["later", t("chain.unchecked")];
  const writer: [Tone, string] = readiness.writerReady === false
    ? ["blocked", t(accountProvider ? "chain.signedOut" : "chain.noKey")]
    : readiness.writerReady ? ["ok", t(accountProvider ? "chain.signedIn" : "chain.ready")]
      : ["later", t("chain.unchecked")];

  return (
    <div className="flex min-h-0 flex-1">
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-9 py-6">
        <h1 className="text-[32px] leading-10 font-semibold">
          {!readiness.loaded ? t("home.checking") : blockers === 0 ? t("home.ready")
            : blockers === 1 ? t("home.oneBlocker") : t("home.manyBlockers", { total: blockers })}
        </h1>
        <p className="mt-0.5 text-muted">{t("chain.intro")}</p>

      <PermissionGuide permissions={readiness.permissions} />

        <ol aria-label={t("chain.label")} className="mt-5">
          <Node icon={Mic} title={t("chain.mic")} detail={t("chain.micDetail")} state={access(permissions?.microphone)} />
          <Node icon={AudioLines} title={t("chain.system")} detail={t("chain.systemDetail")}
            state={systemAudio} />
          <Node icon={Type} title={t("home.transcription")}
            detail={engine ? t(`chain.engine.${engine}`) : ""} state={transcription}>
            {engine === "ElevenLabs" && readiness.transcriptionReady === false && (
              <button type="button" className="btn btn-primary" onClick={onSettings}>{t("home.addKey")}</button>
            )}
          </Node>
          <Node icon={PenLine} title={t("home.writer")} detail={providerName} state={writer} error={signInError}>
            {readiness.writerReady === false && (accountProvider ? (
              <button type="button" className="btn btn-primary" disabled={signingIn} onClick={() => void signIn()}>
                {signingIn ? t("settings.account.loggingIn") : t("home.signIn", { provider: providerName })}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={onSettings}>{t("home.addKey")}</button>
            ))}
          </Node>
          <Node icon={Monitor} title={t("home.overlay")} last
            detail={t(overlay.content_protected ? "chain.protected" : "chain.unprotected")}
            state={!overlay.visible ? ["warn", t("live.hidden")]
              : !overlay.content_protected ? ["warn", t("chain.exposed")] : ["ok", t("live.shown")]}>
            {!overlay.visible && (
              <button type="button" className="btn" onClick={onToggleOverlay}>{t("home.show")}</button>
            )}
            {!overlay.content_protected && (
              <button type="button" className="btn" onClick={onToggleProtection}>{t("home.protect")}</button>
            )}
          </Node>
        </ol>
      </div>

      <aside aria-label={t("inspector.title")}
        className="w-[296px] flex-none overflow-y-auto border-l border-line bg-surface px-[18px] pb-5">
        <h2 className="mt-4 mb-2 text-[13px] font-semibold text-muted">{t("inspector.title")}</h2>
        <label className="block">
          <span className="field-label">{t("inspector.mode")}</span>
          <select className="field" value={draft.mode}
            onChange={(event) => edit({ mode: event.target.value as SessionDraft["mode"] })}>
            {MODES.map((mode) => <option key={mode} value={mode}>{t(`workspace.modes.${mode}.title`)}</option>)}
          </select>
        </label>
        {!translate && (
          <>
            <label className="mt-2.5 block">
              <span className="field-label">{t("inspector.role")}</span>
              <input className="field" maxLength={120} value={draft.role}
                onChange={(event) => edit({ role: event.target.value })} />
            </label>
            <label className="mt-2.5 block">
              <span className="field-label">{t("inspector.company")}</span>
              <input className="field" maxLength={120} value={draft.company}
                onChange={(event) => edit({ company: event.target.value })} />
            </label>
          </>
        )}
        <div className="mt-2.5">
          <span className="field-label" aria-hidden="true">{t("inspector.language")}</span>
          <Segmented label={t("inspector.language")} value={draft.language}
            onChange={(language) => edit({ language })}
            options={LANGUAGES.map((value) => ({ value, label: t(`workspace.languages.${value}`) }))} />
        </div>
        {!translate && (
          <div className="mt-2.5 flex min-h-[38px] items-center justify-between border-t border-line">
            <span aria-hidden="true">{t("workspace.autoAnswer")}</span>
            <Switch hideLabel label={t("workspace.autoAnswer")} checked={draft.autoAnswer}
              onChange={(autoAnswer) => edit({ autoAnswer })} />
          </div>
        )}

        {!translate && (
          <>
            <h2 className="mt-5 mb-1 text-[13px] font-semibold text-muted">{t("prep.sectionMaterial")}</h2>
            <Material name={t("workspace.upload.resume")} present={readiness.hasResume === true}
              value={readiness.resumeName || t("inspector.saved")} action={t("home.addResume")} onAction={onPrepare} />
            <Material name={t("workspace.upload.vacancy")} present={readiness.hasJob === true}
              value={t("inspector.saved")} action={t("prep.paste")} onAction={onPrepare} />
            <Material name={t("workspace.upload.bank")} present={draft.answerBank.name !== ""}
              value={draft.answerBank.name} action={t("prep.import")} onAction={onPrepare} />
            {readiness.hasResume === false && <p className="mt-2 text-xs text-warn">{t("home.noResumeBody")}</p>}
          </>
        )}
        <button type="button" className="btn mt-4 w-full" onClick={onPrepare}>{t("home.edit")}</button>
      </aside>
    </div>
  );
}

const TONE: Record<Tone, { ring: string; text: string; link: string }> = {
  ok: { ring: "border-ok", text: "text-ok", link: "bg-ok" },
  later: { ring: "border-dashed border-strong", text: "text-muted", link: "bg-line" },
  warn: { ring: "border-warn", text: "text-warn", link: "bg-line" },
  blocked: { ring: "border-bad", text: "text-bad", link: "bg-line" },
};

/** One stop on the way from voice to screen. Its state is a word and a shape, not only a colour. */
function Node({ icon: Icon, title, detail, state: [tone, label], error, last, children }: {
  icon: LucideIcon;
  title: string;
  detail: string;
  state: [Tone, string];
  error?: string;
  last?: boolean;
  children?: ReactNode;
}) {
  const Mark = tone === "ok" ? Check : tone === "later" ? Circle : TriangleAlert;
  return (
    <li className="relative flex min-h-[76px] items-center gap-4">
      {!last && (
        <span aria-hidden="true" className={`absolute top-[60px] bottom-[-16px] left-[21px] w-0.5 ${TONE[tone].link}`} />
      )}
      <span className={`grid h-11 w-11 flex-none place-items-center rounded-full border-2 bg-surface ${TONE[tone].ring}`}>
        <Icon size={18} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <b className="block text-[15px] font-semibold">{title}</b>
        <span className="block text-xs text-muted">{detail}</span>
        {error && <span role="alert" className="block text-xs text-bad">{error}</span>}
      </div>
      {children}
      <span className={`flex flex-none items-center gap-1.5 text-[13px] font-semibold ${TONE[tone].text}`}>
        <Mark size={14} aria-hidden="true" />{label}
      </span>
    </li>
  );
}

function Material({ name, present, value, action, onAction }: {
  name: string;
  present: boolean;
  value: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <div className="flex min-h-[38px] items-center justify-between gap-2 border-t border-line">
      <span className="flex-none">{name}</span>
      {present ? (
        <span className="flex min-w-0 items-center gap-1.5 text-muted">
          <Check size={13} aria-hidden="true" className="flex-none text-ok" />
          <span className="truncate">{value}</span>
        </span>
      ) : (
        <button type="button" className="btn min-h-7" onClick={onAction}>{action}</button>
      )}
    </div>
  );
}
