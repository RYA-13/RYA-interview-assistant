import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  commands, events, type AnswerPhase, type OverlayState, type SessionStatus_Serialize,
  type ShortcutBindingStatus_Serialize,
} from "../bindings";
import { Meter } from "../ui/Meter";
import { Switch } from "../ui/Switch";
import { View } from "../ui/View";
import { formatAccelerator } from "../utils/shortcutDisplay";

function useElapsed(since: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (since === null) return "";
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Only the phase: the answer text itself belongs to the overlay. */
function useAnswerPhase(sessionId: string | null) {
  const [phase, setPhase] = useState<AnswerPhase>("Idle");
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    events.answerStateEvent
      .listen((event) => {
        if (active && event.payload.session_id === sessionId) setPhase(event.payload.phase);
      })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [sessionId]);
  return phase;
}

/** Microphone and interviewer levels as 0 to 1, from the live session. */
function useLevels() {
  const [levels, setLevels] = useState({ You: 0, Interviewer: 0 });
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    events.sessionAudioLevelEvent
      .listen((event) => {
        if (!active) return;
        const level = Math.min(1, Math.max(0, ((event.payload.db ?? -60) + 60) / 60));
        setLevels((current) => ({ ...current, [event.payload.speaker]: level }));
      })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
  return levels;
}

interface LivePanelProps {
  session: SessionStatus_Serialize;
  overlay: OverlayState;
  shortcuts: ShortcutBindingStatus_Serialize[];
  banner: React.ReactNode;
  busy: boolean;
  onStop: () => void;
  onSession: (status: SessionStatus_Serialize) => void;
  onError: (error: unknown) => void;
  onToggleOverlay: () => void;
}

export function LivePanel({
  session, overlay, shortcuts, banner, busy, onStop, onSession, onError, onToggleOverlay,
}: LivePanelProps) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const elapsed = useElapsed(session.started_at_ms);
  const phase = useAnswerPhase(session.session_id);
  const levels = useLevels();
  const toggleKey = shortcuts.find((binding) => binding.action === "ToggleOverlay")?.accelerator;

  async function setAuto(enabled: boolean) {
    try {
      onSession(await commands.setAutoAnswer(enabled));
    } catch (err) {
      onError(err);
    }
  }

  const row = "flex min-h-[42px] items-center gap-2.5 py-1.5 not-first:border-t not-first:border-line";
  const key = "w-32 flex-none";
  const channel = (name: string, level: number, connection: SessionStatus_Serialize["mic_connection"]) => (
    <div className={row}>
      <span className={key}>{name}</span>
      <Meter label={name} level={level} />
      <span className={`flex-1 ${connection === "Error" ? "text-bad" : "text-muted"}`}>
        {t(`live.connection.${connection}`)}
      </span>
    </div>
  );

  return (
    <View footer={confirming ? (
      <>
        <span className="mr-auto font-medium">{t("live.confirm")}</span>
        <button type="button" className="btn btn-large" autoFocus onClick={() => setConfirming(false)}>
          {t("workspace.cancel")}
        </button>
        <button type="button" className="btn btn-danger btn-large" disabled={busy} onClick={onStop}>
          {t("live.confirmEnd")}
        </button>
      </>
    ) : (
      <>
        <span className="mr-auto text-subtle">{t("live.savedNote")}</span>
        <button type="button" className="btn btn-danger btn-large" disabled={busy || session.phase !== "Active"}
          onClick={() => setConfirming(true)}>
          {t("live.end")}
        </button>
      </>
    )}>
      {banner}
      <h1 className="flex items-baseline gap-3 font-serif text-[32px] leading-10 font-medium">
        {t(`live.title.${session.phase}`)}
        <span className="font-mono text-[22px] text-subtle">{elapsed}</span>
      </h1>
      <p className="mt-1 mb-5 font-serif text-base text-muted">{session.title}</p>
      <p data-testid="live-in-overlay" className="hint mb-2">{t("live.inOverlay")}</p>
      <div className="border-y border-line">
        {channel(t("live.you"), levels.You, session.mic_connection)}
        {channel(t("live.interviewer"), levels.Interviewer, session.system_connection)}
        <div className={row}>
          <span className={key}>{t("live.answer")}</span>
          <span className="flex-1 text-muted">{t(`live.answerPhase.${phase}`)}</span>
        </div>
        <div className={row}>
          <span className={key}>{t("workspace.autoAnswer")}</span>
          <span className="flex-1 text-muted">{t(session.auto_answer ? "live.on" : "live.off")}</span>
          <Switch hideLabel label={t("workspace.autoAnswer")} checked={session.auto_answer}
            disabled={session.phase !== "Active"} onChange={(enabled) => void setAuto(enabled)} />
        </div>
        <div className={row}>
          <span className={key}>{t("live.overlay")}</span>
          <span className={`flex flex-1 items-center gap-2 ${overlay.visible ? "text-muted" : "text-warn"}`}>
            {t(overlay.visible ? "live.shown" : "live.hidden")}
            {toggleKey && <span className="kbd">{formatAccelerator(toggleKey)}</span>}
          </span>
          <button type="button" className="btn" onClick={onToggleOverlay}>
            {t(overlay.visible ? "live.hide" : "live.show")}
          </button>
        </div>
        <div className={row}>
          <span className={key}>{t("live.protection")}</span>
          <span className={`flex-1 ${overlay.content_protected ? "text-muted" : "text-warn"}`}>
            {t(overlay.content_protected ? "live.protected" : "live.unprotected")}
          </span>
        </div>
      </div>
    </View>
  );
}
