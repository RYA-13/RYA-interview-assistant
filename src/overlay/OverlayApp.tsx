import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  GripVertical,
  MessagesSquare,
  Minus,
  MousePointerClick,
  Shield,
  ShieldAlert,
} from "lucide-react";

import {
  commands,
  events,
  type OverlayState,
  type SessionStatus_Serialize,
  type ShortcutAction,
  type ShortcutBindingStatus_Serialize,
  type SpeakerRole,
  type TranscriptTurn,
} from "../bindings";
import { Switch } from "../ui/Switch";
import { isTerminalPhase } from "../utils/answerState";
import { formatIpcError } from "../utils/error";
import { formatAccelerator } from "../utils/shortcutDisplay";
import { AnswerProblem, AnswerScriptView, WaitingView } from "./AnswerView";
import { permissionsMissing, useAnswerContext } from "./useAnswerContext";
import { useAnswerStream } from "./useAnswerStream";
import { useHeldAnswer } from "./useHeldAnswer";

const INITIAL_OVERLAY_STATE: OverlayState = {
  visible: true,
  click_through: false,
  content_protected: true,
  always_on_top: true,
  x: 80,
  y: 80,
  width: 480,
  height: 460,
};

const INITIAL_SESSION_STATUS: SessionStatus_Serialize = {
  phase: "Idle",
  session_id: null,
  title: null,
  started_at_ms: null,
  mic_connection: "Stopped",
  system_connection: "Stopped",
  error: null,
  auto_answer: false,
  answer_language: null,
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

export function OverlayApp() {
  const { t } = useTranslation();
  const [overlayState, setOverlayState] = useState<OverlayState>(INITIAL_OVERLAY_STATE);
  const [overlayVerified, setOverlayVerified] = useState(false);
  const [shortcuts, setShortcuts] = useState<ShortcutBindingStatus_Serialize[]>([]);
  const [sessionStatus, setSessionStatus] = useState<SessionStatus_Serialize>(INITIAL_SESSION_STATUS);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [partials, setPartials] = useState<Record<SpeakerRole, string>>({ You: "", Interviewer: "" });
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);

  const held = useHeldAnswer();
  const answer = useAnswerStream(held.accept);
  const { markManual, markSpeech } = held;
  const context = useAnswerContext(`${sessionStatus.phase}:${sessionStatus.session_id ?? ""}`);

  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    activeSessionIdRef.current = sessionStatus.session_id;
  }, [sessionStatus.session_id]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView?.({ block: "end" });
  }, [turns.length, partials.Interviewer, partials.You, showTranscript]);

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
        const [state, bindings, currentSession] = await Promise.all([
          commands.getOverlayState(),
          commands.getShortcutBindings(),
          commands.getSessionStatus(),
        ]);
        if (!active) return;
        setOverlayState(state);
        setOverlayVerified(true);
        setShortcuts(bindings);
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
        // The backend starts the answer itself; this only marks it as asked for by hand.
        if (active && event.payload.action === "TriggerAnswer") markManual();
      }),
    );
    void subscribe(
      events.shortcutBindingsEvent.listen((event) => {
        if (active) setShortcuts(event.payload);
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
        if (event.payload.speaker === "You" && event.payload.text) markSpeech();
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
  }, [markManual, markSpeech]);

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

  const setAutoAnswer = async (enabled: boolean) => {
    try {
      setErrorMessage(null);
      setSessionStatus(await commands.setAutoAnswer(enabled));
    } catch (err) {
      setErrorMessage(formatIpcError(err));
    }
  };

  const ask = (retry: boolean) => {
    markManual();
    setShowTranscript(false);
    void answer.start(retry);
  };

  const clickThroughShortcut = findShortcutBinding(shortcuts, "ToggleClickThrough", "CommandOrControl+Shift+I");
  const answerShortcut = findShortcutBinding(shortcuts, "TriggerAnswer", "CommandOrControl+Shift+1");

  const shown = held.shown;
  const phase = answer.state?.phase ?? "Idle";
  const shownPhase = shown?.phase ?? "Idle";
  const streaming = phase === "Streaming";
  const starting = answer.pending === "start" && !streaming;
  const sessionActive = sessionStatus.phase !== "Idle";
  const needsPermission = !sessionActive && permissionsMissing(context.permissions);
  const connecting = [sessionStatus.mic_connection, sessionStatus.system_connection].some(
    (state) => state === "Connecting" || state === "Reconnecting",
  );
  const hasTranscript = turns.length > 0 || partials.Interviewer !== "" || partials.You !== "";
  const hasText = (shown?.text.length ?? 0) > 0;
  const hasAnswer = hasText || shownPhase === "Streaming";
  const failure = shownPhase === "Failed" ? (shown?.error ?? t("answer.unknownError")) : null;
  const transcriptVisible = showTranscript || (!hasAnswer && !failure);

  const state = needsPermission
    ? "noPermission"
    : !sessionActive
      ? "standby"
      : sessionStatus.phase === "Starting" || connecting
        ? "connecting"
        : sessionStatus.phase === "Stopping"
          ? "stopping"
          : streaming
            ? answer.state?.text ? "writing" : "composing"
            : "listening";
  const problem = state === "noPermission" || sessionStatus.error !== null;

  const protection = !overlayVerified
    ? t("overlay.protectionUnverified")
    : overlayState.content_protected
      ? t("overlay.protectionOn")
      : t("overlay.protectionOff");
  const exposed = overlayVerified && !overlayState.content_protected;

  return (
    <div className="h-screen w-screen bg-transparent p-2.5">
      <div
        data-testid="overlay-hud"
        className={`flex h-full w-full flex-col overflow-hidden rounded-window border bg-overlay text-sm text-ink max-[420px]:[--opener-bump:2px] ${
          exposed ? "border-warn" : "border-line"
        } ${overlayState.click_through ? "pointer-events-none" : ""}`}
      >
        <header
          data-tauri-drag-region
          className="flex h-9 shrink-0 cursor-grab items-center gap-2 border-b border-line pr-1.5 pl-2 active:cursor-grabbing max-[420px]:gap-1"
        >
          <GripVertical className="pointer-events-none h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden="true" />
          <span
            data-testid="overlay-state"
            data-tauri-drag-region
            className="flex min-w-0 items-center gap-1.5 text-xs font-semibold"
          >
            <span
              aria-hidden="true"
              className={
                problem
                  ? "h-2 w-2 shrink-0 rounded-full bg-bad"
                  : streaming
                    ? "live-dot bg-accent"
                    : sessionActive
                      ? "live-dot"
                      : "h-2 w-2 shrink-0 rounded-full bg-strong"
              }
            />
            <span className="truncate">{t(`overlay.state.${state}`)}</span>
          </span>
          <span data-testid="overlay-stealth-pill" className="sr-only">
            {protection}
          </span>
          <span className="ml-auto" />

          {overlayState.click_through ? (
            <span data-testid="overlay-clickthrough-banner" className="truncate pr-1 text-xs text-accent">
              {clickThroughShortcut.registered
                ? t("overlay.clickThrough", { shortcut: clickThroughShortcut.label })
                : t("overlay.clickThroughNoShortcut")}
            </span>
          ) : (
            <div className="flex items-center gap-0.5" onMouseDown={(event) => event.stopPropagation()}>
              {sessionStatus.phase === "Active" && (
                <Switch
                  label={t("overlay.auto")}
                  checked={sessionStatus.auto_answer}
                  onChange={(enabled) => void setAutoAnswer(enabled)}
                  className="mr-1"
                />
              )}
              <button
                type="button"
                className="icon-btn"
                disabled={busyKeys.has("protect")}
                onClick={() => void runOverlayAction("protect", commands.toggleOverlayContentProtected)}
                title={`${protection}. ${t("overlay.toggleProtection")}`}
                aria-label={t("overlay.toggleProtection")}
              >
                {exposed ? (
                  <ShieldAlert className="h-4 w-4 text-warn" />
                ) : (
                  <Shield className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                className="icon-btn"
                disabled={busyKeys.has("clickThrough")}
                onClick={() => void runOverlayAction("clickThrough", commands.toggleOverlayClickThrough)}
                title={t("overlay.toggleClickThroughTooltip")}
                aria-label={t("overlay.toggleClickThroughTooltip")}
              >
                <MousePointerClick className="h-4 w-4" />
              </button>
              <button
                type="button"
                className="icon-btn"
                disabled={busyKeys.has("hide")}
                onClick={() => void runOverlayAction("hide", () => commands.setOverlayVisible(false))}
                title={t("overlay.hideTooltip")}
                aria-label={t("overlay.hideTooltip")}
              >
                <Minus className="h-4 w-4" />
              </button>
            </div>
          )}
        </header>

        {(exposed || !overlayVerified) && (
          <p className={`shrink-0 px-4 py-1 text-xs font-semibold ${exposed ? "bg-warn/12 text-warn" : "text-subtle"}`}>
            {protection}
          </p>
        )}

        {/* The overlay is the only window watched during a live session, so backend errors
            (a stream that stopped, a permission, a lost connection) must show up here. */}
        {sessionStatus.error && (
          <p role="alert" data-testid="overlay-session-error" className="shrink-0 bg-bad/12 px-4 py-1.5 text-xs">
            {sessionStatus.error}
          </p>
        )}
        {errorMessage && <p className="shrink-0 bg-bad/12 px-4 py-1.5 text-xs">{errorMessage}</p>}

        <section
          data-testid="overlay-answer-panel"
          aria-label={t("answer.title")}
          className="flex min-h-0 flex-1 flex-col"
        >
          {shown?.question && (hasText || shownPhase !== "Streaming") && !showTranscript && (
            <p
              data-testid="overlay-answer-question"
              title={shown.question}
              className="line-clamp-2 shrink-0 select-text px-4 pt-2 text-[13px] leading-[18px] text-muted max-[420px]:line-clamp-1"
            >
              <span className="mr-1 font-semibold text-subtle">{t("overlay.asked")}</span>
              {shown.question}
            </p>
          )}

          {!showTranscript && failure && <AnswerProblem message={failure} testId="overlay-answer-error" />}
          {answer.commandError && (
            <AnswerProblem message={answer.commandError} testId="overlay-answer-command-error" />
          )}

          {!showTranscript && shown && hasText && <AnswerScriptView answer={shown} size={context.size} />}
          {!showTranscript && shown && !hasText && shownPhase === "Streaming" && (
            <WaitingView
              question={shown.question}
              provider={context.settings?.provider ?? null}
              language={sessionStatus.answer_language ?? context.settings?.language ?? "En"}
            />
          )}
          {!showTranscript && shownPhase === "Cancelled" && (
            <p className="shrink-0 px-4 pb-1 text-xs text-warn">{t("answer.cancelledNote")}</p>
          )}

          {transcriptVisible &&
            (hasTranscript ? (
              <div
                data-testid="overlay-transcript-feed"
                className="min-h-0 flex-1 select-text space-y-2 overflow-y-auto px-4 py-2 text-sm"
              >
                {turns.slice(-12).map((turn) => (
                  <p key={turn.id}>
                    <span className={`mr-1.5 text-xs font-semibold ${turn.speaker === "You" ? "text-accent" : "text-subtle"}`}>
                      {turn.speaker === "You" ? t("overlay.micShort") : t("overlay.sysShort")}
                    </span>
                    {turn.text}
                  </p>
                ))}
                {(["Interviewer", "You"] as const).map((speaker) =>
                  partials[speaker] ? (
                    <p key={speaker} className="text-muted italic">
                      <span className="mr-1.5 text-xs font-semibold not-italic text-subtle">
                        {speaker === "You" ? t("overlay.micShort") : t("overlay.sysShort")}
                      </span>
                      {partials[speaker]}
                    </p>
                  ) : null,
                )}
                <div ref={transcriptEndRef} />
              </div>
            ) : !failure && !answer.commandError ? (
              <p className="min-h-0 flex-1 px-4 pt-3 font-serif text-[17px] leading-6 text-muted">
                {needsPermission
                  ? t("overlay.permissionHint")
                  : sessionActive
                    ? t("overlay.waitingQuestion", { shortcut: answerShortcut.label })
                    : t("overlay.standbyHint", { shortcut: answerShortcut.label })}
              </p>
            ) : null)}
          {!transcriptVisible && !hasAnswer && <div className="flex-1" />}

          {held.waiting && (
            <div className="flex shrink-0 items-center gap-2 border-t border-line bg-accent/12 py-1 pr-2 pl-4 text-xs">
              <span className="min-w-0 flex-1 truncate">
                {t("overlay.newQuestion", { question: held.waiting.question })}
              </span>
              <button type="button" className="btn min-h-6" onClick={held.showLatest}>
                {t("overlay.view")}
              </button>
            </div>
          )}

          <div className="flex h-11 shrink-0 items-center gap-1 border-t border-line px-2">
            {held.hasOlder && (
              <button
                type="button"
                className="btn btn-quiet min-h-7"
                onClick={held.showOlder}
                aria-label={t("overlay.previous")}
              >
                <ChevronLeft className="h-4 w-4" />
                <span className="max-[420px]:hidden">{t("overlay.previous")}</span>
              </button>
            )}
            {!held.isLatest && !held.waiting && (
              <button type="button" className="btn btn-quiet min-h-7" onClick={held.showLatest}>
                {t("overlay.latest")}
              </button>
            )}
            {hasTranscript && (hasAnswer || failure) && (
              <button
                type="button"
                className={`icon-btn ${showTranscript ? "bg-raised text-ink" : ""}`}
                aria-pressed={showTranscript}
                aria-label={t("overlay.transcript")}
                title={t("overlay.transcript")}
                onClick={() => setShowTranscript((value) => !value)}
              >
                <MessagesSquare className="h-4 w-4" />
              </button>
            )}
            <span role="status" data-testid="overlay-answer-phase" className="truncate px-1 text-xs text-subtle">
              {starting ? t("answer.starting") : t(`answer.phase.${shownPhase}`)}
            </span>
            <span className="ml-auto" />
            {streaming ? (
              <button
                type="button"
                className="btn min-h-7"
                disabled={answer.pending === "cancel"}
                onClick={() => void answer.cancel()}
              >
                {t("answer.cancel")}
              </button>
            ) : (
              <>
                {held.isLatest && isTerminalPhase(shownPhase) && shown?.question ? (
                  <button
                    type="button"
                    className="btn min-h-7"
                    disabled={answer.pending !== null}
                    onClick={() => ask(true)}
                    title={t("answer.retryHint")}
                  >
                    {t("answer.retry")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-primary min-h-7"
                  disabled={answer.pending !== null}
                  onClick={() => ask(false)}
                >
                  {t("answer.answer")}
                  <kbd className="font-mono text-xs">{answerShortcut.label}</kbd>
                </button>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
