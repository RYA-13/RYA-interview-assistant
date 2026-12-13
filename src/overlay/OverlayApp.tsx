import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Eye,
  EyeOff,
  GripHorizontal,
  Mic,
  MousePointerClick,
  Radio,
  Shield,
  ShieldAlert,
  Volume2,
} from "lucide-react";

import {
  commands,
  events,
  type OverlayState,
  type SessionStatus_Serialize,
  type ShortcutAction,
  type ShortcutBindingStatus_Serialize,
  type ShortcutTriggeredEvent,
  type SpeakerRole,
  type SystemAudioLevelEvent,
  type TranscriptTurn,
} from "../bindings";
import { formatIpcError } from "../utils/error";
import { formatAccelerator } from "../utils/shortcutDisplay";
import { AnswerPanel } from "./AnswerPanel";
import { useAnswerStream } from "./useAnswerStream";

const INITIAL_OVERLAY_STATE: OverlayState = {
  visible: true,
  click_through: false,
  content_protected: true,
  always_on_top: true,
  x: 80,
  y: 80,
  width: 440,
  height: 300,
};

const INITIAL_SESSION_STATUS: SessionStatus_Serialize = {
  phase: "Idle",
  session_id: null,
  title: null,
  started_at_ms: null,
  mic_connection: "Stopped",
  system_connection: "Stopped",
  error: null,
};

function findShortcutBinding(
  bindings: ShortcutBindingStatus_Serialize[],
  action: ShortcutAction,
  fallback: string,
): { label: string; registered: boolean } {
  const match = bindings.find((b) => b.action === action);
  return {
    label: formatAccelerator(match?.accelerator ?? fallback),
    registered: match ? match.registered : true,
  };
}

/** Makes a stream that is not healthy stand out from the quiet grey of a working one. */
function connectionTone(state: SessionStatus_Serialize["mic_connection"]): string {
  if (state === "Error") return "text-rose-300";
  if (state === "Reconnecting" || state === "Connecting") return "text-amber-300";
  return "text-slate-400";
}

export function OverlayApp() {
  const { t } = useTranslation();
  const [overlayState, setOverlayState] = useState<OverlayState>(INITIAL_OVERLAY_STATE);
  const [overlayVerified, setOverlayVerified] = useState(false);
  const [shortcuts, setShortcuts] = useState<ShortcutBindingStatus_Serialize[]>([]);
  const [lastShortcut, setLastShortcut] = useState<ShortcutTriggeredEvent | null>(null);
  const [audioLevel, setAudioLevel] = useState<SystemAudioLevelEvent | null>(null);
  const [audioCapturing, setAudioCapturing] = useState(false);
  const [sessionStatus, setSessionStatus] = useState<SessionStatus_Serialize>(INITIAL_SESSION_STATUS);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [partials, setPartials] = useState<Record<SpeakerRole, string>>({
    You: "",
    Interviewer: "",
  });
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const answer = useAnswerStream();
  const startAnswer = answer.start;

  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    activeSessionIdRef.current = sessionStatus.session_id;
  }, [sessionStatus.session_id]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [turns.length, partials.Interviewer, partials.You]);

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    const subscribe = async (setupPromise: Promise<() => void>) => {
      try {
        const unlisten = await setupPromise;
        if (!active) {
          unlisten();
          return;
        }
        unlisteners.push(unlisten);
      } catch {
        // Ignore in isolated environments without Tauri mock.
      }
    };

    const loadInitial = async () => {
      try {
        const [state, bindings, audioStatus, currentSession] = await Promise.all([
          commands.getOverlayState(),
          commands.getShortcutBindings(),
          commands.getSystemAudioSpikeStatus(),
          commands.getSessionStatus(),
        ]);
        if (!active) return;
        setOverlayState(state);
        setOverlayVerified(true);
        setShortcuts(bindings);
        setAudioCapturing(audioStatus.capturing);
        setSessionStatus(currentSession);

        if (currentSession.session_id) {
          const existingTurns = await commands.getSessionTranscript(currentSession.session_id);
          if (active) setTurns(existingTurns);
        }
      } catch (err) {
        if (active) {
          setOverlayVerified(false);
          setErrorMessage(formatIpcError(err));
        }
      }
    };

    void subscribe(
      events.overlayStateEvent.listen((event) => {
        if (active) {
          setOverlayVerified(true);
          setOverlayState(event.payload);
        }
      }),
    );
    void subscribe(
      events.shortcutTriggeredEvent.listen((event) => {
        if (!active) return;
        setLastShortcut(event.payload);
        // The backend starts the answer itself on this shortcut; the overlay only mirrors its state.
      }),
    );
    void subscribe(
      events.shortcutBindingsEvent.listen((event) => {
        if (active) setShortcuts(event.payload);
      }),
    );
    void subscribe(
      events.systemAudioStateEvent.listen((event) => {
        if (active) {
          setAudioCapturing(event.payload.capturing);
          if (!event.payload.capturing) setAudioLevel(null);
        }
      }),
    );
    void subscribe(
      events.systemAudioLevelEvent.listen((event) => {
        if (active) setAudioLevel(event.payload);
      }),
    );
    void subscribe(
      events.sessionStateEvent.listen((event) => {
        if (!active) return;
        const next = event.payload;
        if (next.session_id && next.session_id !== activeSessionIdRef.current) {
          setTurns([]);
          setPartials({ You: "", Interviewer: "" });
        }
        if (next.phase === "Idle") {
          setPartials({ You: "", Interviewer: "" });
        }
        setSessionStatus(next);
      }),
    );
    void subscribe(
      events.transcriptPartialEvent.listen((event) => {
        if (!active) return;
        setPartials((prev) => ({
          ...prev,
          [event.payload.speaker]: event.payload.text,
        }));
      }),
    );
    void subscribe(
      events.transcriptTurnCommittedEvent.listen((event) => {
        if (!active) return;
        const turn = event.payload;
        setTurns((prev) => (prev.some((t) => t.id === turn.id) ? prev : [...prev, turn]));
      }),
    );

    void loadInitial();

    return () => {
      active = false;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [startAnswer]);

  const runOverlayAction = async (key: string, fn: () => Promise<OverlayState>) => {
    setBusyKeys((prev) => new Set(prev).add(key));
    try {
      setErrorMessage(null);
      const next = await fn();
      setOverlayVerified(true);
      setOverlayState(next);
    } catch (err) {
      setErrorMessage(formatIpcError(err));
    } finally {
      setBusyKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const hideShortcut = findShortcutBinding(shortcuts, "ToggleOverlay", "CommandOrControl+Backslash");
  const clickThroughShortcut = findShortcutBinding(
    shortcuts,
    "ToggleClickThrough",
    "CommandOrControl+Shift+I",
  );
  const stealthShortcut = findShortcutBinding(
    shortcuts,
    "ToggleContentProtection",
    "CommandOrControl+Shift+H",
  );
  const answerShortcut = findShortcutBinding(shortcuts, "TriggerAnswer", "CommandOrControl+Shift+1");

  const dbValue = audioLevel?.db ?? -60;
  const meterPercent = Math.min(100, Math.max(0, ((dbValue + 60) / 60) * 100));
  const sessionActive = sessionStatus.phase !== "Idle";
  const hasTranscriptContent =
    turns.length > 0 || partials.Interviewer.length > 0 || partials.You.length > 0;

  return (
    <div className="h-screen w-screen bg-transparent p-2.5">
      <div
        data-testid="overlay-hud"
        className={`flex h-full w-full flex-col justify-between rounded-2xl border bg-slate-950/90 text-slate-100 shadow-2xl backdrop-blur-xl transition-all ${
          !overlayVerified
            ? "border-slate-600/60"
            : overlayState.content_protected
              ? "border-emerald-500/40"
              : "border-amber-400/80 ring-1 ring-amber-400/40"
        } ${overlayState.click_through ? "pointer-events-none opacity-80" : ""}`}
      >
        {/* Draggable header bar */}
        <div
          data-tauri-drag-region
          className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2 cursor-grab active:cursor-grabbing"
        >
          <div data-tauri-drag-region className="flex items-center gap-2 min-w-0">
            <GripHorizontal className="pointer-events-none h-3.5 w-3.5 shrink-0 text-slate-500" />
            <span className="pointer-events-none rounded bg-indigo-500/20 px-1.5 py-0.5 text-[11px] font-semibold tracking-wide text-indigo-300">
              {t("overlay.brand")}
            </span>
            <span
              data-testid="overlay-stealth-pill"
              className={`pointer-events-none inline-flex items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px] font-medium ${
                !overlayVerified
                  ? "bg-slate-800 text-slate-300 border border-slate-600/50"
                  : overlayState.content_protected
                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    : "bg-amber-500/20 text-amber-200 border border-amber-400/40"
              }`}
            >
              {!overlayVerified ? (
                <span>{t("overlay.stealthUnverified")}</span>
              ) : overlayState.content_protected ? (
                <>
                  <Shield className="h-3 w-3 shrink-0" />
                  <span>{t("overlay.stealthProtected")}</span>
                </>
              ) : (
                <>
                  <ShieldAlert className="h-3 w-3 shrink-0" />
                  <span>{t("overlay.stealthVisible")}</span>
                </>
              )}
            </span>
          </div>

          {!overlayState.click_through && (
            <div
              className="flex items-center gap-1"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                disabled={busyKeys.has("stealth")}
                onClick={() =>
                  void runOverlayAction("stealth", commands.toggleOverlayContentProtected)
                }
                title={t("overlay.toggleStealthTooltip")}
                aria-label={t("overlay.toggleStealthTooltip")}
                className="rounded-md p-1 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-50 transition-colors"
              >
                {overlayState.content_protected ? (
                  <Eye className="h-3.5 w-3.5 text-emerald-300" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5 text-amber-300" />
                )}
              </button>
              <button
                type="button"
                disabled={busyKeys.has("clickThrough")}
                onClick={() =>
                  void runOverlayAction("clickThrough", commands.toggleOverlayClickThrough)
                }
                title={t("overlay.toggleClickThroughTooltip")}
                aria-label={t("overlay.toggleClickThroughTooltip")}
                className="rounded-md p-1 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-50 transition-colors"
              >
                <MousePointerClick className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={busyKeys.has("hide")}
                onClick={() =>
                  void runOverlayAction("hide", () => commands.setOverlayVisible(false))
                }
                title={t("overlay.hideTooltip")}
                aria-label={t("overlay.hideTooltip")}
                className="rounded-md px-1.5 py-0.5 text-xs font-medium text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-50 transition-colors"
              >
                ✕
              </button>
            </div>
          )}
        </div>

        {/* Click-through active banner */}
        {overlayState.click_through && (
          <div
            data-testid="overlay-clickthrough-banner"
            className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-500/15 px-2.5 py-1 text-[11px] text-sky-200"
          >
            <span className="inline-flex items-center gap-1 font-medium">
              <MousePointerClick className="h-3 w-3" />
              {t("overlay.clickThroughActive")}
            </span>
            <span className="text-sky-300/90">
              {clickThroughShortcut.registered
                ? t("overlay.clickThroughHint", { shortcut: clickThroughShortcut.label })
                : t("overlay.clickThroughNoShortcut")}
            </span>
          </div>
        )}

        {/* Main body */}
        <div className="flex flex-1 flex-col gap-2 px-3.5 py-2.5 min-h-0">
          {/* Status bar for session or Spike 2 */}
          <div className="flex items-center justify-between gap-2 text-[11px]">
            {sessionActive ? (
              <div className="flex items-center gap-2 text-slate-300">
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <Radio className="h-3 w-3 animate-pulse" />
                  {t("overlay.liveListening")}
                </span>
                <span className={`inline-flex items-center gap-1 ${connectionTone(sessionStatus.mic_connection)}`}>
                  <Mic className="h-3 w-3 text-indigo-300" />
                  {t(`session.conn.${sessionStatus.mic_connection}`)}
                </span>
              </div>
            ) : (
              <p className="text-xs font-medium text-slate-100">{t("overlay.readyTitle")}</p>
            )}

            <div className={`flex items-center gap-1.5 text-[11px] ${sessionActive ? connectionTone(sessionStatus.system_connection) : "text-slate-400"}`}>
              <Volume2
                className={`h-3.5 w-3.5 ${
                  audioCapturing || sessionActive ? "text-emerald-400" : "text-slate-500"
                }`}
              />
              <span>
                {audioCapturing
                  ? t("overlay.audioActive")
                  : sessionActive
                    ? t(`session.conn.${sessionStatus.system_connection}`)
                    : t("overlay.audioIdle")}
              </span>
            </div>
          </div>

          {/* The overlay is the only window watched during a live session, so backend errors
              (a stream that stopped, a permission, a lost connection) must show up here. */}
          {sessionStatus.error && (
            <div
              role="alert"
              data-testid="overlay-session-error"
              className="rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] text-rose-200"
            >
              {sessionStatus.error}
            </div>
          )}

          {audioCapturing && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-75"
                style={{ width: `${meterPercent}%` }}
              />
            </div>
          )}

          {/* Live Transcript Scroll Area */}
          {hasTranscriptContent ? (
            <div
              data-testid="overlay-transcript-feed"
              className="flex-[2] min-h-0 overflow-y-auto select-text space-y-1.5 pr-1 text-xs"
            >
              {turns.slice(-12).map((turn) => (
                <div key={turn.id} className="leading-snug">
                  <span
                    className={`mr-1.5 inline-block rounded px-1.5 py-0.2 text-[10px] font-semibold ${
                      turn.speaker === "Interviewer"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-indigo-500/20 text-indigo-300"
                    }`}
                  >
                    {turn.speaker === "Interviewer"
                      ? t("overlay.sysShort")
                      : t("overlay.micShort")}
                  </span>
                  <span className="text-slate-100">{turn.text}</span>
                </div>
              ))}

              {partials.Interviewer && (
                <div className="leading-snug text-emerald-200/80 italic">
                  <span className="mr-1.5 inline-block rounded bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-semibold not-italic text-emerald-300">
                    {t("overlay.sysShort")} · {t("overlay.interimBadge")}
                  </span>
                  <span>{partials.Interviewer}</span>
                </div>
              )}

              {partials.You && (
                <div className="leading-snug text-indigo-200/80 italic">
                  <span className="mr-1.5 inline-block rounded bg-indigo-500/15 px-1.5 py-0.2 text-[10px] font-semibold not-italic text-indigo-300">
                    {t("overlay.micShort")} · {t("overlay.interimBadge")}
                  </span>
                  <span>{partials.You}</span>
                </div>
              )}

              <div ref={transcriptEndRef} />
            </div>
          ) : (
            <p className="text-xs leading-relaxed text-slate-400">
              {sessionActive ? t("overlay.liveListening") : t("overlay.liveTranscriptEmpty")}
            </p>
          )}

          <AnswerPanel
            state={answer.state}
            pending={answer.pending}
            commandError={answer.commandError}
            shortcutLabel={answerShortcut.label}
            onAnswer={() => void answer.start(false)}
            onRetry={() => void answer.start(true)}
            onCancel={() => void answer.cancel()}
          />

          {lastShortcut && (
            <div
              data-testid="overlay-last-shortcut"
              className="inline-flex w-fit items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/15 px-2 py-0.5 text-[11px] text-indigo-200"
            >
              <span className="text-indigo-300/80">{t("overlay.lastShortcutLabel")}:</span>
              <span className="font-medium">
                {t(`shortcuts.actions.${lastShortcut.action}`)}
              </span>
              <kbd className="rounded bg-slate-900/80 px-1 py-0.2 font-mono text-[10px]">
                {formatAccelerator(lastShortcut.accelerator)}
              </kbd>
            </div>
          )}

          {errorMessage && (
            <div className="rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] text-rose-200">
              {errorMessage}
            </div>
          )}
        </div>

        {/* Shortcut cheat-sheet footer */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-slate-800/80 px-3 py-1.5 text-[10px] text-slate-400">
          <span>
            <kbd className="font-mono text-slate-200">{hideShortcut.label}</kbd>{" "}
            {t("overlay.footerHide")}
          </span>
          <span>
            <kbd className="font-mono text-slate-200">{clickThroughShortcut.label}</kbd>{" "}
            {t("overlay.footerGhost")}
          </span>
          <span>
            <kbd className="font-mono text-slate-200">{stealthShortcut.label}</kbd>{" "}
            {t("overlay.footerStealth")}
          </span>
          <span>
            <kbd className="font-mono text-slate-200">{answerShortcut.label}</kbd>{" "}
            {t("overlay.footerAnswer")}
          </span>
        </div>
      </div>
    </div>
  );
}
