import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";

import {
  commands,
  events,
  type OverlayState,
  type SessionStatus_Serialize,
  type SessionSummary_Serialize,
  type ShortcutBindingStatus_Serialize,
} from "../bindings";
import { View } from "../ui/View";
import { formatIpcError } from "../utils/error";
import { formatAccelerator } from "../utils/shortcutDisplay";

import { AudioCheckDialog } from "./AudioCheckDialog";
import { HistoryView } from "./HistoryView";
import { blockerCount, Home } from "./Home";
import { LivePanel } from "./LivePanel";
import { Preparation } from "./Preparation";
import { SessionPractice } from "./SessionPractice";
import { sessionSetup, streamLanguages, useSessionDraft } from "./sessionDraft";
import { SettingsView } from "./SettingsView";
import { useReadiness } from "./useReadiness";

const DESTINATIONS = ["session", "history", "settings"] as const;
type Destination = (typeof DESTINATIONS)[number];
type SessionScreen = "home" | "prep" | "practice";

const DEFAULT_OVERLAY: OverlayState = {
  visible: true,
  click_through: false,
  content_protected: true,
  always_on_top: true,
  x: 80,
  y: 80,
  width: 480,
  height: 460,
};

const DEFAULT_SESSION: SessionStatus_Serialize = {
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

export function MainApp() {
  const { t } = useTranslation();
  const [destination, setDestination] = useState<Destination>("session");
  const [visited, setVisited] = useState<ReadonlySet<Destination>>(() => new Set(["session"]));
  const [screen, setScreen] = useState<SessionScreen>("home");
  const [preflight, setPreflight] = useState(false);
  const [draft, setDraft] = useSessionDraft();
  const [revision, setRevision] = useState(0);
  const recheck = useCallback(() => setRevision((value) => value + 1), []);
  const readiness = useReadiness(revision);

  const [overlay, setOverlay] = useState<OverlayState>(DEFAULT_OVERLAY);
  const [shortcuts, setShortcuts] = useState<ShortcutBindingStatus_Serialize[]>([]);
  const [session, setSession] = useState<SessionStatus_Serialize>(DEFAULT_SESSION);
  const [sessions, setSessions] = useState<SessionSummary_Serialize[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  // Errors that the backend or a check keeps reporting; dismissing only hides that exact text.
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());

  const fail = useCallback((error: unknown) => setErrorMessage(formatIpcError(error)), []);

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];
    const subscribe = (listening: Promise<() => void>) => {
      listening
        .then((unlisten) => {
          if (active) unlisteners.push(unlisten);
          else unlisten();
        })
        // Ignore in headless environments without mocked events.
        .catch(() => {});
    };
    const load = async <T,>(read: () => Promise<T>, apply: (value: T) => void) => {
      try {
        const value = await read();
        if (active) apply(value);
      } catch (error) {
        if (active) fail(error);
      }
    };

    subscribe(events.overlayStateEvent.listen((event) => {
      if (active) setOverlay(event.payload);
    }));
    subscribe(events.shortcutBindingsEvent.listen((event) => {
      if (active) setShortcuts(event.payload);
    }));
    subscribe(events.sessionStateEvent.listen((event) => {
      if (!active) return;
      const next = event.payload;
      setSession(next);
      // A dismissed error that clears and comes back is a new failure.
      if (!next.error) setDismissed(new Set());
      if (next.session_id) setSelectedId(next.session_id);
      if (next.phase === "Idle" || next.phase === "Active") {
        void load(commands.listSavedSessions, setSessions);
      }
    }));

    void load(commands.getOverlayState, setOverlay);
    void load(commands.getShortcutBindings, setShortcuts);
    void load(commands.getSessionStatus, (status) => {
      setSession(status);
      if (status.session_id) setSelectedId(status.session_id);
    });
    void load(commands.listSavedSessions, (list) => {
      setSessions(list);
      setSelectedId((current) => current ?? list[0]?.id ?? null);
    });

    return () => {
      active = false;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [fail]);

  async function run(action: () => Promise<void>) {
    setErrorMessage("");
    try {
      await action();
    } catch (error) {
      fail(error);
    }
  }

  const toggleVisible = () => void run(async () => setOverlay(await commands.toggleOverlayVisible()));
  const toggleProtection = () => void run(async () => setOverlay(await commands.toggleOverlayContentProtected()));
  const toggleClickThrough = () => void run(async () => setOverlay(await commands.toggleOverlayClickThrough()));

  function navigate(next: Destination) {
    setVisited((current) => new Set(current).add(next));
    setDestination(next);
    // Something may have changed in Settings.
    if (next === "session") recheck();
  }

  async function stopSession() {
    setBusy(true);
    await run(async () => {
      setSession(await commands.stopInterviewSession());
      setSessions(await commands.listSavedSessions());
      setScreen("home");
    });
    setBusy(false);
  }

  async function startSession(microphoneId: string | null) {
    const setup = sessionSetup(draft);
    const title = [setup.role, setup.company].filter(Boolean).join(" · ") ||
      t(`workspace.modes.${setup.mode}.title`);
    const languages = streamLanguages(draft);
    const next = await commands.startConfiguredSession(
      title, languages.interviewer, languages.microphone, microphoneId, setup,
    );
    setErrorMessage("");
    setSession(next);
    setSelectedId(next.session_id);
    setPreflight(false);
    setScreen("home");
  }

  const running = session.phase !== "Idle";
  const problem = [errorMessage, session.error ?? "", readiness.error].find((text) => text && !dismissed.has(text));
  const banner = problem ? (
    <div role="alert" className="mb-4 flex items-start gap-3 rounded-panel bg-surface px-4 py-3">
      <p className="flex-1 text-bad select-text">{t("errors.generic", { message: problem })}</p>
      <button type="button" className="icon-btn" aria-label={t("workspace.close")}
        onClick={() => {
          setErrorMessage("");
          setDismissed((current) => new Set(current).add(problem));
        }}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  ) : null;

  const preparing = destination === "session" && !running && screen === "prep";
  const blockers = blockerCount(readiness);
  const toggleKey = shortcuts.find((binding) => binding.action === "ToggleOverlay")?.accelerator;
  const startFooter = (hint: ReactNode) => (
    <>
      <span className="mr-auto text-subtle">{hint}</span>
      {blockers > 0 && <span className="text-muted">{t("home.blockersLeft", { total: blockers })}</span>}
      <button type="button" className="btn btn-primary btn-large" disabled={!readiness.loaded || blockers > 0}
        onClick={() => setPreflight(true)}>
        {t("home.start")}
      </button>
    </>
  );

  return (
    <div className="flex h-screen flex-col bg-bg text-sm leading-5 text-ink">
      <header className="flex h-[52px] flex-none items-center border-b border-line px-5">
        <span className="w-36 flex-none font-serif text-base font-semibold tracking-wide">RYA</span>
        <nav aria-label={t("nav.label")} className="flex h-full flex-1 justify-center gap-1">
          {DESTINATIONS.map((item) => (
            <button key={item} type="button" aria-current={destination === item ? "page" : undefined}
              onClick={() => navigate(item)}
              className="border-y-2 border-transparent px-3.5 text-[13px] font-medium text-muted hover:border-b-strong hover:text-ink aria-[current]:border-b-accent aria-[current]:text-ink">
              {t(`nav.${item}`)}
            </button>
          ))}
        </nav>
        <span className="flex w-36 flex-none justify-end">
          {running && destination !== "session" && (
            <button type="button" className="btn btn-quiet" onClick={() => navigate("session")}>
              <span aria-hidden="true" className="live-dot" />{t("nav.live")}
            </button>
          )}
        </span>
      </header>

      <main className="flex min-h-0 flex-1 flex-col">
        {destination === "session" && running && (
          <LivePanel session={session} overlay={overlay} shortcuts={shortcuts} banner={banner} busy={busy}
            onStop={() => void stopSession()} onSession={setSession} onError={fail} onToggleOverlay={toggleVisible} />
        )}

        {destination === "session" && !running && screen === "home" && (
          <View footer={startFooter(toggleKey && (
            <>{t("home.overlayKey")} <span className="kbd">{formatAccelerator(toggleKey)}</span></>
          ))}>
            {banner}
            <Home draft={draft} readiness={readiness} overlay={overlay} onPrepare={() => setScreen("prep")}
              onSettings={() => navigate("settings")} onRecheck={recheck} onToggleOverlay={toggleVisible}
              onToggleProtection={toggleProtection} />
          </View>
        )}

        {/* Stays mounted so unsaved text and running research survive a look elsewhere. */}
        <div hidden={!preparing} className={preparing ? "contents" : undefined}>
          <View footer={startFooter(t("prep.autosave"))}>
            {preparing && banner}
            <Preparation draft={draft} setDraft={setDraft} onBack={() => { setScreen("home"); recheck(); }}
              onPractice={() => setScreen("practice")} onProfileSaved={recheck} />
          </View>
        </div>

        {destination === "session" && !running && screen === "practice" && (
          <View>
            <SessionPractice mode={draft.mode} language={draft.language} onBack={() => setScreen("prep")} />
          </View>
        )}

        {visited.has("history") && (
          <div hidden={destination !== "history"}
            className={destination === "history" ? "flex min-h-0 flex-1 flex-col" : undefined}>
            {destination === "history" && banner && <div className="px-6 pt-4">{banner}</div>}
            <HistoryView sessions={sessions} selectedId={selectedId} liveId={running ? session.session_id : null}
              onSelect={setSelectedId} onDeleted={setSessions} onError={fail} />
          </div>
        )}

        {visited.has("settings") && (
          <div hidden={destination !== "settings"} className={destination === "settings" ? "contents" : undefined}>
            <View>
              {destination === "settings" && banner}
              <SettingsView permissions={readiness.permissions} overlay={overlay} shortcuts={shortcuts} onShortcuts={setShortcuts}
                onToggleVisible={toggleVisible} onToggleProtection={toggleProtection}
                onToggleClickThrough={toggleClickThrough} onChanged={recheck} />
            </View>
          </div>
        )}
      </main>

      {preflight && <AudioCheckDialog permissions={readiness.permissions} onCancel={() => setPreflight(false)} onStart={startSession} />}
    </div>
  );
}
