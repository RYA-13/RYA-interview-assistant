import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Clock, Search, Settings, Square, X } from "lucide-react";

import {
  commands,
  events,
  type OverlayState,
  type SessionStatus_Serialize,
  type SessionSummary_Serialize,
  type ShortcutBindingStatus_Serialize,
} from "../bindings";
import { setAppLanguage } from "../i18n";
import { SignalMark } from "../ui/Brand";
import { Drawer } from "../ui/Drawer";
import { StatusShape } from "../ui/Status";
import { View } from "../ui/View";
import { formatIpcError } from "../utils/error";
import { useElapsed } from "../utils/live";
import { formatAccelerator } from "../utils/shortcutDisplay";

import { AudioCheckDialog } from "./AudioCheckDialog";
import { CommandPalette, type Command } from "./CommandPalette";
import { HistoryView } from "./HistoryView";
import { blockerCount, Home } from "./Home";
import { LivePanel } from "./LivePanel";
import { Preparation } from "./Preparation";
import { SessionPractice } from "./SessionPractice";
import { sessionSetup, streamLanguages, useSessionDraft } from "./sessionDraft";
import { SettingsView } from "./SettingsView";
import { useReadiness } from "./useReadiness";

const PANELS = ["history", "settings"] as const;
type Panel = (typeof PANELS)[number];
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
  const { t, i18n } = useTranslation();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [visited, setVisited] = useState<ReadonlySet<Panel>>(() => new Set());
  const [palette, setPalette] = useState(false);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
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
      // A session ended elsewhere (the overlay) leaves nothing to confirm.
      if (next.phase === "Idle") setConfirmingEnd(false);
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

  function openPanel(next: Panel) {
    setVisited((current) => new Set(current).add(next));
    setPanel(next);
  }

  function closePanel() {
    setPanel(null);
    // Something may have changed in Settings.
    recheck();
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
    setPanel(null);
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

  const preparing = !running && screen === "prep";
  const blockers = blockerCount(readiness);
  const canStart = !running && readiness.loaded && blockers === 0 && !preflight && screen !== "practice";
  const elapsed = useElapsed(session.started_at_ms);
  const accelerator = (action: ShortcutBindingStatus_Serialize["action"]) => {
    const binding = shortcuts.find((item) => item.action === action);
    return binding ? formatAccelerator(binding.accelerator) : undefined;
  };
  const toggleKey = accelerator("ToggleOverlay");

  // ⌘K, ⌘, and ⌘↩ work from anywhere in this window.
  const startable = useRef(canStart);
  useEffect(() => {
    startable.current = canStart;
  }, [canStart]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Nothing opens behind a modal dialog, which would hide it.
      if (!event.metaKey || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (event.key === "k") setPalette((open) => !open);
      else if (event.key === ",") openPanel("settings");
      else if (event.key === "Enter" && startable.current) {
        setPanel(null);
        setPreflight(true);
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const goHome = (next: SessionScreen) => {
    setPanel(null);
    setScreen(next);
  };
  const paletteCommands: Command[] = [
    ...(canStart ? [{ id: "start", label: t("home.start"), keys: "⌘↩", run: () => goHome(screen) }] : []),
    ...(!running ? [
      { id: "home", label: t("palette.home"), run: () => goHome("home") },
      { id: "prep", label: t("home.edit"), run: () => goHome("prep") },
      { id: "practice", label: t("workspace.practice"), run: () => goHome("practice") },
    ] : []),
    ...(running && session.phase === "Active"
      ? [{ id: "end", label: t("live.end"), run: () => { setPanel(null); setConfirmingEnd(true); } }] : []),
    { id: "history", label: t("nav.history"), run: () => openPanel("history") },
    { id: "settings", label: t("nav.settings"), keys: "⌘,", run: () => openPanel("settings") },
    { id: "overlay", label: t(overlay.visible ? "palette.hideOverlay" : "palette.showOverlay"), keys: toggleKey, run: toggleVisible },
    { id: "protect", label: t(overlay.content_protected ? "palette.protectionOff" : "palette.protectionOn"), keys: accelerator("ToggleContentProtection"), run: toggleProtection },
    { id: "click", label: t(overlay.click_through ? "palette.clickOff" : "palette.clickOn"), keys: accelerator("ToggleClickThrough"), run: toggleClickThrough },
    { id: "lang", label: t("palette.language"), run: () => void setAppLanguage(i18n.language === "en" ? "id" : "en") },
  ];
  // The first command starts a session, so it needs the dialog, not only the screen.
  if (canStart) paletteCommands[0].run = () => { setPanel(null); setPreflight(true); };

  const startFooter = (hint: React.ReactNode, practice: boolean) => (
    <>
      <span className="mr-auto text-subtle">{hint}</span>
      {blockers > 0 && <span className="text-muted">{t("home.blockersLeft", { total: blockers })}</span>}
      {practice && (
        <button type="button" className="btn btn-large" onClick={() => setScreen("practice")}>
          {t("home.practice")}
        </button>
      )}
      <button type="button" className="btn btn-primary btn-large" disabled={!readiness.loaded || blockers > 0}
        onClick={() => setPreflight(true)}>
        {t("home.start")}
        <kbd aria-hidden="true" className="font-mono text-xs">⌘↩</kbd>
      </button>
    </>
  );

  return (
    <div className="flex h-screen flex-col bg-bg text-sm leading-5 text-ink">
      <header data-tauri-drag-region
        className="flex h-[52px] flex-none items-center gap-2.5 border-b border-line bg-surface pr-3.5 pl-[86px]">
        <span className="pointer-events-none mr-2 flex items-center gap-2 font-mono font-bold tracking-[0.28em]">
          <SignalMark className="text-accent" />RYA
        </span>
        {running ? (
          <span role="status" className="pointer-events-none flex items-center gap-3 rounded-control border border-line bg-bg px-3 py-1">
            <span className={`flex items-center gap-1.5 text-[13px] font-semibold ${session.error ? "text-bad" : ""}`}>
              <StatusShape kind={session.error ? "problem" : session.phase === "Active" ? "listening" : "working"} />
              {session.error ? t("overlay.state.problem")
                : session.phase === "Active" ? t("overlay.state.listening") : t(`live.title.${session.phase}`)}
            </span>
            <span className="font-mono text-[13px] font-semibold tabular-nums">{elapsed}</span>
          </span>
        ) : (
          <button type="button" onClick={() => setPalette(true)}
            className="flex h-[30px] w-[min(300px,40vw)] items-center gap-2 rounded-control border border-strong bg-bg px-2.5 text-[13px] text-muted hover:text-ink">
            <Search size={14} aria-hidden="true" />
            <span className="flex-1 truncate text-left">{t("palette.placeholder")}</span>
            <span aria-hidden="true" className="kbd">⌘K</span>
          </button>
        )}
        <span data-tauri-drag-region className="h-full flex-1" />
        <nav aria-label={t("nav.label")} className="flex gap-1">
          {PANELS.map((item) => {
            const Icon = item === "history" ? Clock : Settings;
            return (
              <button key={item} type="button" aria-expanded={panel === item}
                onClick={() => (panel === item ? closePanel() : openPanel(item))}
                className="btn btn-quiet aria-expanded:bg-raised aria-expanded:text-ink">
                <Icon size={14} aria-hidden="true" />{t(`nav.${item}`)}
              </button>
            );
          })}
        </nav>
        {running && (
          <button type="button" className="btn btn-danger" disabled={busy || session.phase !== "Active"}
            onClick={() => { setPanel(null); setConfirmingEnd(true); }}>
            <Square size={13} aria-hidden="true" />{t("overlay.end")}
          </button>
        )}
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <main className="flex min-h-0 flex-1 flex-col" inert={panel !== null}>
          {running && (
            <LivePanel session={session} overlay={overlay} shortcuts={shortcuts} banner={panel ? null : banner}
              busy={busy} confirming={confirmingEnd} onCancelEnd={() => setConfirmingEnd(false)}
              onStop={() => void stopSession()} onSession={setSession} onError={fail}
              onToggleOverlay={toggleVisible} onToggleProtection={toggleProtection}
              onToggleClickThrough={toggleClickThrough} />
          )}

          {!running && screen === "home" && (
            <div className="flex min-h-0 flex-1 flex-col">
              {banner && !panel && <div className="px-6 pt-4">{banner}</div>}
              <Home draft={draft} setDraft={setDraft} readiness={readiness} overlay={overlay}
                onPrepare={() => setScreen("prep")} onSettings={() => openPanel("settings")} onRecheck={recheck}
                onToggleOverlay={toggleVisible} onToggleProtection={toggleProtection} />
              <footer className="flex min-h-16 flex-none flex-wrap items-center justify-end gap-3 border-t border-line px-6 py-3 text-[13px]">
                {startFooter(toggleKey && <>{t("live.overlay")} <span className="kbd">{toggleKey}</span></>, true)}
              </footer>
            </div>
          )}

          {/* Stays mounted so unsaved text and running research survive a look elsewhere. */}
          <div hidden={!preparing} className={preparing ? "contents" : undefined}>
            <View footer={startFooter(t("prep.autosave"), false)}>
              {preparing && !panel && banner}
              <Preparation draft={draft} setDraft={setDraft} onBack={() => { setScreen("home"); recheck(); }}
                onPractice={() => setScreen("practice")} onProfileSaved={recheck} />
            </View>
          </div>

          {!running && screen === "practice" && (
            <View>
              <SessionPractice mode={draft.mode} language={draft.language} onBack={() => setScreen("prep")} />
            </View>
          )}
        </main>

        {visited.has("history") && (
          <Drawer wide open={panel === "history"} label={t("nav.history")} closeLabel={t("nav.closePanel")}
            onClose={closePanel}>
            {panel === "history" && banner && <div className="px-6 pt-4">{banner}</div>}
            <HistoryView sessions={sessions} selectedId={selectedId} liveId={running ? session.session_id : null}
              onSelect={setSelectedId} onDeleted={setSessions} onError={fail} />
          </Drawer>
        )}

        {visited.has("settings") && (
          <Drawer open={panel === "settings"} label={t("nav.settings")} closeLabel={t("nav.closePanel")}
            onClose={closePanel}>
            <View>
              {panel === "settings" && banner}
              <SettingsView permissions={readiness.permissions} overlay={overlay} shortcuts={shortcuts}
                onShortcuts={setShortcuts}
                onToggleVisible={toggleVisible} onToggleProtection={toggleProtection}
                onToggleClickThrough={toggleClickThrough} onChanged={recheck} />
            </View>
          </Drawer>
        )}
      </div>

      {palette && <CommandPalette commands={paletteCommands} onClose={() => setPalette(false)} />}
      {preflight && (
        <AudioCheckDialog permissions={readiness.permissions} onCancel={() => setPreflight(false)} onStart={startSession} />
      )}
    </div>
  );
}
