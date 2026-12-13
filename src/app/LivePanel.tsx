import { useTranslation } from "react-i18next";
import { Check, TriangleAlert } from "lucide-react";

import {
  commands, type OverlayState, type SessionStatus_Serialize, type ShortcutAction,
  type ShortcutBindingStatus_Serialize,
} from "../bindings";
import { Switch } from "../ui/Switch";
import { clock } from "../utils/live";
import { formatAccelerator } from "../utils/shortcutDisplay";
import { SAMPLES, useLevelHistory, useSessionLog } from "./useSessionLog";

const SHORTCUTS: ShortcutAction[] = ["TriggerAnswer", "ToggleOverlay", "ToggleClickThrough", "ToggleContentProtection"];

/** The last 30 seconds of one voice, so silence on either side is visible at a glance. */
function Trace({ samples, label }: { samples: number[]; label: string }) {
  const padded = [...Array<number>(Math.max(0, SAMPLES - samples.length)).fill(0), ...samples];
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${SAMPLES * 6} 48`} preserveAspectRatio="none"
      className="block h-12 w-full fill-ok">
      {padded.map((level, index) => {
        const height = Math.max(3, Math.round(level * 44));
        return <rect key={index} x={index * 6} y={(48 - height) / 2} width="3" height={height} rx="1.5" />;
      })}
    </svg>
  );
}

interface LivePanelProps {
  session: SessionStatus_Serialize;
  overlay: OverlayState;
  shortcuts: ShortcutBindingStatus_Serialize[];
  banner: React.ReactNode;
  busy: boolean;
  /** The user asked to end the session from the toolbar. */
  confirming: boolean;
  onCancelEnd: () => void;
  onStop: () => void;
  onSession: (status: SessionStatus_Serialize) => void;
  onError: (error: unknown) => void;
  onToggleOverlay: () => void;
  onToggleProtection: () => void;
  onToggleClickThrough: () => void;
}

export function LivePanel({
  session, overlay, shortcuts, banner, busy, confirming, onCancelEnd, onStop, onSession, onError,
  onToggleOverlay, onToggleProtection, onToggleClickThrough,
}: LivePanelProps) {
  const { t } = useTranslation();
  const levels = useLevelHistory();
  const log = useSessionLog(session.session_id);

  async function setAuto(enabled: boolean) {
    try {
      onSession(await commands.setAutoAnswer(enabled));
    } catch (err) {
      onError(err);
    }
  }

  const channel = (name: string, samples: number[], connection: SessionStatus_Serialize["mic_connection"]) => (
    <div className="border-t border-line py-3">
      <div className="mb-1.5 flex justify-between">
        <b className="font-semibold">{name}</b>
        <span className={`flex items-center gap-1.5 text-xs ${connection === "Error" ? "text-bad" : "text-muted"}`}>
          {connection === "Connected" && <Check size={13} aria-hidden="true" className="text-ok" />}
          {connection === "Error" && <TriangleAlert size={13} aria-hidden="true" />}
          {t(`live.connection.${connection}`)}
        </span>
      </div>
      <Trace samples={samples} label={t("live.trace", { name })} />
    </div>
  );

  const line = "flex min-h-[38px] items-center justify-between gap-3 border-t border-line";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto px-9 py-6">
          {banner}
          <h1 className="mb-3.5 text-xl leading-7 font-semibold">
            <span className="sr-only">{t(`live.title.${session.phase}`)}: </span>
            {session.title}
          </h1>
          {channel(t("live.you"), levels.You, session.mic_connection)}
          {channel(t("live.interviewer"), levels.Interviewer, session.system_connection)}

          <h2 className="mt-5 mb-2 text-[13px] font-semibold text-muted">{t("live.log")}</h2>
          <table className="w-full text-xs">
            <tbody>
              {log.map((entry) => (
                <tr key={entry.key} className="border-t border-line">
                  <td className="w-16 py-2 font-mono text-muted">{clock(entry.at - (session.started_at_ms ?? entry.at))}</td>
                  <td className="py-2">{t(`live.event.${entry.kind}`, { number: entry.number })}</td>
                  <td className="py-2 text-right text-muted">
                    {entry.seconds === undefined ? "" : t("overlay.seconds", { count: Math.round(entry.seconds) })}
                  </td>
                </tr>
              ))}
              <tr className="border-t border-line">
                <td className="w-16 py-2 font-mono text-muted">00:00</td>
                <td className="py-2" colSpan={2}>{t("live.event.started")}</td>
              </tr>
            </tbody>
          </table>
          <p data-testid="live-in-overlay" className="hint mt-3">{t("live.inOverlay")}</p>
        </div>

        <aside aria-label={t("live.while")}
          className="w-[296px] flex-none overflow-y-auto border-l border-line bg-surface px-[18px] pb-5">
          <h2 className="mt-4 mb-2 text-[13px] font-semibold text-muted">{t("live.while")}</h2>
          <div className={line}>
            <span aria-hidden="true">{t("workspace.autoAnswer")}</span>
            <span className="flex items-center gap-1.5 text-muted">
              {t(session.auto_answer ? "live.on" : "live.off")}
              <Switch hideLabel label={t("workspace.autoAnswer")} checked={session.auto_answer}
                disabled={session.phase !== "Active"} onChange={(enabled) => void setAuto(enabled)} />
            </span>
          </div>
          <div className={line}>
            <span>{t("live.overlay")}</span>
            <span className="flex items-center gap-2">
              <span className={overlay.visible ? "text-muted" : "text-warn"}>
                {t(overlay.visible ? "live.shown" : "live.hidden")}
              </span>
              <button type="button" className="btn min-h-7" onClick={onToggleOverlay}>
                {t(overlay.visible ? "live.hide" : "live.show")}
              </button>
            </span>
          </div>
          <div className={line}>
            <span aria-hidden="true">{t("live.protection")}</span>
            <span className={`flex items-center gap-1.5 ${overlay.content_protected ? "text-muted" : "text-warn"}`}>
              {t(overlay.content_protected ? "live.protected" : "live.unprotected")}
              <Switch hideLabel label={t("live.protection")} checked={overlay.content_protected}
                onChange={onToggleProtection} />
            </span>
          </div>
          <div className={line}>
            <span aria-hidden="true">{t("controls.clickThrough")}</span>
            <span className="flex items-center gap-1.5 text-muted">
              {t(overlay.click_through ? "live.on" : "live.off")}
              <Switch hideLabel label={t("controls.clickThrough")} checked={overlay.click_through}
                onChange={onToggleClickThrough} />
            </span>
          </div>

          <h2 className="mt-5 mb-1 text-[13px] font-semibold text-muted">{t("live.shortcuts")}</h2>
          {SHORTCUTS.map((action) => {
            const binding = shortcuts.find((item) => item.action === action);
            return binding && (
              <div key={action} className={line}>
                <span>{t(`shortcuts.actions.${action}`)}</span>
                <span className="kbd">{formatAccelerator(binding.accelerator)}</span>
              </div>
            );
          })}
        </aside>
      </div>

      <footer className="flex min-h-16 flex-none flex-wrap items-center gap-4 border-t border-line px-6 py-3 text-[13px]">
        {confirming ? (
          <>
            <span className="mr-auto font-medium">{t("live.confirm")}</span>
            <button type="button" className="btn btn-large" autoFocus onClick={onCancelEnd}>
              {t("workspace.cancel")}
            </button>
            <button type="button" className="btn btn-danger btn-large" disabled={busy} onClick={onStop}>
              {t("live.confirmEnd")}
            </button>
          </>
        ) : (
          <span className="text-subtle">{t("live.savedNote")}</span>
        )}
      </footer>
    </div>
  );
}
