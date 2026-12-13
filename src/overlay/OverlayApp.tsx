import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlignLeft,
  ArrowRight,
  ChevronLeft,
  GripVertical,
  List,
  MessagesSquare,
  Minus,
  MousePointerClick,
  RotateCw,
  Shield,
  ShieldAlert,
  Square,
  TriangleAlert,
  X,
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
  type AnswerStyle,
} from "../bindings";
import { SignalMark } from "../ui/Brand";
import { Meter } from "../ui/Meter";
import { StatusShape, type StatusKind } from "../ui/Status";
import { Switch } from "../ui/Switch";
import { isTerminalPhase } from "../utils/answerState";
import { formatIpcError } from "../utils/error";
import { sessionCause } from "../utils/errorCopy";
import { useElapsed, useLevels } from "../utils/live";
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
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const [ending, setEnding] = useState(false);
  const levels = useLevels();
  const elapsed = useElapsed(sessionStatus.started_at_ms);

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

  const ask = (retry: boolean, style?: AnswerStyle) => {
    markManual();
    setShowTranscript(false);
    void answer.start(retry, style);
  };

  const endSession = async () => {
    setEnding(true);
    try {
      setErrorMessage(null);
      setSessionStatus(await commands.stopInterviewSession());
    } catch (err) {
      setErrorMessage(formatIpcError(err));
    } finally {
      setEnding(false);
      setConfirmingEnd(false);
    }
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
  const statusKind: StatusKind = problem
    ? "problem"
    : state === "listening"
      ? "listening"
      : state === "standby"
        ? "idle"
        : "working";
  const clickThrough = overlayState.click_through;
  const canRetry = held.isLatest && isTerminalPhase(shownPhase) && !!shown?.question && answer.pending === null;
  // Reshaping rewrites the request, which only a running session has the material for.
  const canRestyle = canRetry && sessionActive && shown?.session_id === sessionStatus.session_id;
  const cause = sessionStatus.error ? sessionCause(sessionStatus.error) : null;
  const answerLang = sessionStatus.answer_language === "Id" ? "id" : sessionStatus.answer_language === "En" ? "en" : undefined;

  return (
    <div className="h-screen w-screen bg-transparent p-2.5">
      <div
        data-testid="overlay-hud"
        className={`relative flex h-full w-full flex-col overflow-hidden rounded-window border bg-overlay text-sm text-ink max-[420px]:[--opener-bump:2px] ${
          exposed ? "border-warn" : "border-line"
        } ${clickThrough ? "pointer-events-none" : ""}`}
      >
        <header
          data-tauri-drag-region
          className="flex h-11 shrink-0 cursor-grab items-center gap-2 border-b border-line bg-surface pr-3 pl-2 active:cursor-grabbing max-[420px]:gap-1.5"
        >
          <GripVertical className="pointer-events-none h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden="true" />
          <span className="pointer-events-none text-accent max-[420px]:hidden"><SignalMark size={18} /></span>
          <span
            data-testid="overlay-state"
            data-tauri-drag-region
            className={`flex min-w-0 items-center gap-1.5 text-[13px] font-semibold ${problem ? "text-bad" : ""}`}
          >
            <StatusShape kind={statusKind} />
            <span className="truncate">{sessionStatus.error ? t("overlay.state.problem") : t(`overlay.state.${state}`)}</span>
          </span>
          <span data-testid="overlay-stealth-pill" className="sr-only">
            {protection}
          </span>
          <span className="ml-auto" />

          {clickThrough ? (
            <span data-testid="overlay-clickthrough-banner" className="truncate text-xs text-accent">
              {clickThroughShortcut.registered
                ? t("overlay.clickThrough", { shortcut: clickThroughShortcut.label })
                : t("overlay.clickThroughNoShortcut")}
            </span>
          ) : sessionActive ? (
            <>
              {([["You", "overlay.micShort"], ["Interviewer", "overlay.them"]] as const).map(([speaker, label]) => (
                <span key={speaker} className="pointer-events-none flex items-center gap-1">
                  <small className="text-[11px] text-muted max-[420px]:hidden">{t(label)}</small>
                  <Meter mini label={t(label)} level={levels[speaker]} />
                </span>
              ))}
              <span className="pointer-events-none font-mono text-[13px] font-semibold tabular-nums">{elapsed}</span>
            </>
          ) : null}
        </header>

        {(exposed || !overlayVerified) && (
          <p className={`shrink-0 px-3.5 py-1 text-xs font-semibold ${exposed ? "bg-warn/12 text-warn" : "text-subtle"}`}>
            {protection}
          </p>
        )}

        {errorMessage && <p className="shrink-0 bg-bad/12 px-3.5 py-1.5 text-xs">{errorMessage}</p>}

        <div className="flex min-h-0 flex-1">
          {!clickThrough && (
            <nav aria-label={t("overlay.actions")} className="flex w-[66px] shrink-0 flex-col gap-1 border-r border-line p-[5px]">
              {streaming ? (
                <button type="button" className="rail-key rail-key-primary" disabled={answer.pending === "cancel"}
                  onClick={() => void answer.cancel()} aria-label={t("answer.cancel")} title={t("answer.cancel")}>
                  <X size={18} aria-hidden="true" />
                  <span>{t("answer.cancel")}</span>
                </button>
              ) : (
                <button type="button" className="rail-key rail-key-primary" disabled={answer.pending !== null}
                  onClick={() => ask(false)} aria-label={`${t("answer.answer")} ${answerShortcut.label}`}
                  title={`${t("answer.answer")} ${answerShortcut.label}`}>
                  <ArrowRight size={18} aria-hidden="true" />
                  <span>{t("answer.answer")}</span>
                  <kbd className="font-mono text-[11px]">{answerShortcut.label}</kbd>
                </button>
              )}
              <button type="button" className="rail-key" disabled={!canRetry} onClick={() => ask(true)}
                aria-label={t("answer.retry")} title={t("answer.retryHint")}>
                <RotateCw size={16} aria-hidden="true" />
                <span>{t("answer.retry")}</span>
              </button>
              <button type="button" className="rail-key" disabled={!canRestyle} onClick={() => ask(false, "Short")}
                aria-label={t("overlay.short")} title={t("overlay.shortHint")}>
                <AlignLeft size={16} aria-hidden="true" />
                <span>{t("overlay.short")}</span>
              </button>
              <button type="button" className="rail-key" disabled={!canRestyle} onClick={() => ask(false, "Bullets")}
                aria-label={t("overlay.points")} title={t("overlay.pointsHint")}>
                <List size={16} aria-hidden="true" />
                <span>{t("overlay.points")}</span>
              </button>
              <span className="flex-1" />
              {sessionActive && (
                <button type="button" className="rail-key rail-key-danger" disabled={sessionStatus.phase !== "Active"}
                  onClick={() => setConfirmingEnd(true)} aria-label={t("overlay.end")} title={t("overlay.end")}>
                  <Square size={15} aria-hidden="true" />
                  <span>{t("overlay.endShort")}</span>
                </button>
              )}
            </nav>
          )}

          <section
            data-testid="overlay-answer-panel"
            aria-label={t("answer.title")}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {/* The overlay is the only window watched during a live session, so backend errors
                (a stream that stopped, a permission, a lost connection) must show up here. */}
            {sessionStatus.error && cause && (
              <div role="alert" data-testid="overlay-session-error"
                className="mx-2.5 mt-2 flex shrink-0 gap-2 rounded-lg border border-bad px-2.5 py-2">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-bad" aria-hidden="true" />
                <div className="min-w-0 text-xs">
                  <p className="text-[13px] font-bold text-bad">{t(`overlay.session.${cause}.title`)}</p>
                  <p className="mt-0.5">{t(`overlay.session.${cause}.body`)}</p>
                  <p lang="en" className="mt-1 line-clamp-3 select-text break-words font-mono text-[11px] text-muted">
                    {t("overlay.problem.detail")}: {sessionStatus.error}
                  </p>
                </div>
              </div>
            )}

            {shown?.question && (hasText || shownPhase !== "Streaming") && !showTranscript && (
              <p
                data-testid="overlay-answer-question"
                title={shown.question}
                className="mx-3.5 mt-2 mb-1.5 line-clamp-2 shrink-0 select-text text-[13px] leading-[18px] text-muted max-[420px]:line-clamp-1"
              >
                <span className="mr-1 font-semibold text-subtle">{t("overlay.asked")}</span>
                {shown.question}
              </p>
            )}

            {!showTranscript && failure && <AnswerProblem message={failure} testId="overlay-answer-error" />}
            {answer.commandError && (
              <AnswerProblem message={answer.commandError} testId="overlay-answer-command-error" />
            )}

            {!showTranscript && shown && hasText && (
              <AnswerScriptView answer={shown} size={context.size} lang={answerLang} />
            )}
            {!showTranscript && shown && !hasText && shownPhase === "Streaming" && (
              <WaitingView
                question={shown.question}
                provider={context.settings?.provider ?? null}
                language={sessionStatus.answer_language ?? context.settings?.language ?? "En"}
              />
            )}
            {!showTranscript && shownPhase === "Cancelled" && (
              <p className="shrink-0 px-3.5 pb-1 text-xs text-warn">{t("answer.cancelledNote")}</p>
            )}

            {transcriptVisible &&
              (hasTranscript ? (
                <div
                  data-testid="overlay-transcript-feed"
                  className="min-h-0 flex-1 select-text space-y-2 overflow-y-auto px-3.5 py-2 text-sm"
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
                <p className="min-h-0 flex-1 overflow-y-auto px-3.5 pt-3 text-base leading-6 text-muted">
                  {needsPermission
                    ? t("overlay.permissionHint")
                    : sessionActive
                      ? t("overlay.waitingQuestion", { shortcut: answerShortcut.label })
                      : t("overlay.standbyHint", { shortcut: answerShortcut.label })}
                </p>
              ) : null)}
            {!transcriptVisible && !hasAnswer && <div className="flex-1" />}

            {held.waiting && (
              <div className="flex shrink-0 items-center gap-2 border-t border-line bg-accent/12 py-1 pr-2 pl-3.5 text-xs">
                <span className="min-w-0 flex-1 truncate">
                  {t("overlay.newQuestion", { question: held.waiting.question })}
                </span>
                <button type="button" className="btn min-h-6" onClick={held.showLatest}>
                  {t("overlay.view")}
                </button>
              </div>
            )}
            {(held.hasOlder || (!held.isLatest && !held.waiting)) && (
              <div className="flex shrink-0 items-center gap-1 border-t border-line px-1.5 py-0.5">
                {held.hasOlder && (
                  <button type="button" className="btn btn-quiet min-h-6" onClick={held.showOlder}
                    aria-label={t("overlay.previous")}>
                    <ChevronLeft className="h-4 w-4" />
                    {t("overlay.previous")}
                  </button>
                )}
                {!held.isLatest && !held.waiting && (
                  <button type="button" className="btn btn-quiet ml-auto min-h-6" onClick={held.showLatest}>
                    {t("overlay.latest")}
                  </button>
                )}
              </div>
            )}
            {/* One status is shown, in the header; this one tells a screen reader how the answer is doing. */}
            <span role="status" data-testid="overlay-answer-phase" className="sr-only">
              {starting ? t("answer.starting") : t(`answer.phase.${shownPhase}`)}
            </span>
          </section>
        </div>

        {!clickThrough && (
          <footer className="flex h-[34px] shrink-0 items-center gap-2.5 border-t border-line bg-surface px-2.5 text-xs text-muted">
            <button type="button" className={`overlay-toggle ${exposed ? "text-warn" : ""}`}
              disabled={busyKeys.has("protect")}
              onClick={() => void runOverlayAction("protect", commands.toggleOverlayContentProtected)}
              title={`${protection}. ${t("overlay.toggleProtection")}`} aria-label={t("overlay.toggleProtection")}>
              {exposed ? <ShieldAlert className="h-3.5 w-3.5" /> : <Shield className="h-3.5 w-3.5" />}
              <span className="max-[420px]:hidden">
                {t(!overlayVerified ? "overlay.protectionChipUnknown" : exposed ? "overlay.protectionChipOff" : "overlay.protectionChipOn")}
              </span>
            </button>
            {sessionStatus.phase === "Active" && (
              <Switch
                label={t("overlay.auto")}
                checked={sessionStatus.auto_answer}
                onChange={(enabled) => void setAutoAnswer(enabled)}
              />
            )}
            {hasTranscript && (hasAnswer || failure) && (
              <button type="button" className={`overlay-toggle ${showTranscript ? "bg-raised text-ink" : ""}`}
                aria-pressed={showTranscript} aria-label={t("overlay.transcript")} title={t("overlay.transcript")}
                onClick={() => setShowTranscript((value) => !value)}>
                <MessagesSquare className="h-3.5 w-3.5" />
                <span className="max-[420px]:hidden">{t("overlay.transcript")}</span>
              </button>
            )}
            <button type="button" className="overlay-toggle" disabled={busyKeys.has("clickThrough")}
              onClick={() => void runOverlayAction("clickThrough", commands.toggleOverlayClickThrough)}
              title={t("overlay.toggleClickThroughTooltip")} aria-label={t("overlay.toggleClickThroughTooltip")}>
              <MousePointerClick className="h-3.5 w-3.5" />
              <span className="max-[470px]:hidden">{t("controls.clickThrough")}</span>
            </button>
            <button type="button" className="icon-btn ml-auto" disabled={busyKeys.has("hide")}
              onClick={() => void runOverlayAction("hide", () => commands.setOverlayVisible(false))}
              title={t("overlay.hideTooltip")} aria-label={t("overlay.hideTooltip")}>
              <Minus className="h-4 w-4" />
            </button>
          </footer>
        )}

        {confirmingEnd && sessionActive && !clickThrough && (
          <div role="alertdialog" aria-labelledby="overlay-end-title" aria-describedby="overlay-end-body"
            data-testid="overlay-end-confirm"
            className="absolute inset-x-0 bottom-0 border-t border-strong bg-surface px-4 py-3 shadow-[0_-10px_20px_rgb(0_0_0/0.25)]"
            onKeyDown={(event) => event.key === "Escape" && setConfirmingEnd(false)}>
            <p id="overlay-end-title" className="text-[15px] font-semibold">{t("live.confirm")}</p>
            <p id="overlay-end-body" className="hint mt-0.5">{t("live.savedNote")}</p>
            <div className="mt-2.5 flex justify-end gap-2">
              <button type="button" className="btn" autoFocus onClick={() => setConfirmingEnd(false)}>
                {t("overlay.keep")}
              </button>
              <button type="button" className="btn btn-danger" disabled={ending} onClick={() => void endSession()}>
                {t("live.end")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
