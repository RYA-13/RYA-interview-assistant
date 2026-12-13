import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Activity,
  AudioLines,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Eye,
  FileUser,
  History,
  ListChecks,
  KeyRound,
  Keyboard,
  Mic,
  MicOff,
  MousePointerClick,
  Radio,
  RotateCcw,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
} from "lucide-react";

import {
  commands,
  events,
  type OverlayDiagnosticReport_Serialize,
  type OverlayState,
  type SecretKeyStatus,
  type SessionStatus_Serialize,
  type SessionSummary_Serialize,
  type ShortcutAction,
  type ShortcutBindingStatus_Serialize,
  type ShortcutTriggeredEvent,
  type SystemAudioLevelEvent,
  type SystemAudioPermissionStatus,
  type SystemAudioSpikeStatus_Serialize,
  type TranscriptTurn,
} from "../bindings";
import { setAppLanguage, type SupportedLanguage } from "../i18n";
import { formatIpcError } from "../utils/error";
import { formatAccelerator } from "../utils/shortcutDisplay";

import { AnswerHistory } from "./AnswerHistory";
import { AudioCheckDialog } from "./AudioCheckDialog";
import { SessionWorkspace } from "./SessionWorkspace";
import { sessionSetup, useSessionDraft } from "./sessionDraft";
import "./workspace.css";
import { ProfileTab } from "./ProfileTab";
import { SettingsTab } from "./SettingsTab";

type MainTab = "setup" | "session" | "profile" | "settings" | "overlay" | "spikes";

const NAVIGATION = {
  setup: ListChecks,
  session: History,
  profile: FileUser,
  settings: SlidersHorizontal,
  overlay: Keyboard,
  spikes: Activity,
} satisfies Record<MainTab, typeof Activity>;

const DEFAULT_OVERLAY: OverlayState = {
  visible: true,
  click_through: false,
  content_protected: true,
  always_on_top: true,
  x: 80,
  y: 80,
  width: 440,
  height: 300,
};

const DEFAULT_AUDIO: SystemAudioSpikeStatus_Serialize = {
  capturing: false,
  buffers_received: 0,
  samples_received: 0,
  last_rms: 0,
  last_peak: 0,
  sample_rate_hz: 16000,
  channels: 1,
  backend: "ScreenCaptureKit (macOS)",
  error: null,
};

const DEFAULT_SESSION: SessionStatus_Serialize = {
  phase: "Idle",
  session_id: null,
  title: null,
  started_at_ms: null,
  mic_connection: "Stopped",
  system_connection: "Stopped",
  error: null,
};

const DEFAULT_SECRET_STATUS: SecretKeyStatus = {
  provider: "ElevenLabs",
  configured: false,
  source: "None",
};

const NUDGE_STEP = 24;

function dbToPercent(db: number | null | undefined): number {
  const val = db ?? -60;
  return Math.min(100, Math.max(0, ((val + 60) / 60) * 100));
}

export function MainApp() {
  const { t, i18n } = useTranslation();
  const currentLang: SupportedLanguage = i18n.language === "en" ? "en" : "id";
  const [profileVisited, setProfileVisited] = useState(false);
  const [settingsVisited, setSettingsVisited] = useState(false);
  const [activeTab, setActiveTab] = useState<MainTab>("setup");
  const [preflight, setPreflight] = useState<"setup" | "session" | null>(null);
  const [profileRevision, setProfileRevision] = useState(0);
  const [draft, setDraft] = useSessionDraft();

  function navigate(tab: MainTab) {
    if (tab === "profile") setProfileVisited(true);
    if (tab === "settings") setSettingsVisited(true);
    setActiveTab(tab);
  }

  // Overlay & Shortcut state
  const [overlayState, setOverlayState] = useState<OverlayState>(DEFAULT_OVERLAY);
  const [shortcuts, setShortcuts] = useState<ShortcutBindingStatus_Serialize[]>([]);
  const [lastTriggered, setLastTriggered] = useState<ShortcutTriggeredEvent | null>(null);
  const [editingAction, setEditingAction] = useState<ShortcutAction | null>(null);
  const [draftAccelerator, setDraftAccelerator] = useState("");

  // Phase 0 Spike diagnostics state
  const [probeReport, setProbeReport] = useState<OverlayDiagnosticReport_Serialize | null>(null);
  const [permissionStatus, setPermissionStatus] = useState<SystemAudioPermissionStatus | null>(null);
  const [audioStatus, setAudioStatus] = useState<SystemAudioSpikeStatus_Serialize>(DEFAULT_AUDIO);
  const [audioLevel, setAudioLevel] = useState<SystemAudioLevelEvent | null>(null);

  // Phase 2 Session, Keychain & SQLite History state
  const [elevenKeyStatus, setElevenKeyStatus] = useState<SecretKeyStatus>(DEFAULT_SECRET_STATUS);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [sessionTitleDraft, setSessionTitleDraft] = useState("");
  const [sttLanguage, setSttLanguage] = useState<string>("");
  const [sessionStatus, setSessionStatus] = useState<SessionStatus_Serialize>(DEFAULT_SESSION);
  const [micDb, setMicDb] = useState<number>(-60);
  const [sysDb, setSysDb] = useState<number>(-60);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [savedSessions, setSavedSessions] = useState<SessionSummary_Serialize[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // The backend keeps a session error until the streams recover; dismissing only hides this text.
  const [dismissedSessionError, setDismissedSessionError] = useState<string | null>(null);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());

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
        // Ignore in headless environments without mocked events.
      }
    };

    const loadInitial = async () => {
      try {
        const [overlay, bindings, spikeStatus, keyStatus, currentSession, sessions] =
          await Promise.all([
            commands.getOverlayState(),
            commands.getShortcutBindings(),
            commands.getSystemAudioSpikeStatus(),
            // A Keychain that refuses access must not blank the rest of the window.
            commands.getSecretKeyStatus("ElevenLabs").catch((err: unknown) => {
              if (active) setErrorMessage(formatIpcError(err));
              return DEFAULT_SECRET_STATUS;
            }),
            commands.getSessionStatus(),
            commands.listSavedSessions(),
          ]);
        if (!active) return;
        setOverlayState(overlay);
        setShortcuts(bindings);
        setAudioStatus(spikeStatus);
        setElevenKeyStatus(keyStatus);
        setSessionStatus(currentSession);
        if (currentSession.session_id) setActiveTab((tab) => tab === "setup" ? "session" : tab);
        setSavedSessions(sessions);

        const initialSessionId = currentSession.session_id ?? sessions[0]?.id ?? null;
        if (initialSessionId) {
          setSelectedSessionId(initialSessionId);
          const loadedTurns = await commands.getSessionTranscript(initialSessionId);
          if (active) setTurns(loadedTurns);
        }
      } catch (err) {
        if (active) setErrorMessage(formatIpcError(err));
      }
    };

    void subscribe(
      events.overlayStateEvent.listen((event) => {
        if (active) setOverlayState(event.payload);
      }),
    );
    void subscribe(
      events.shortcutTriggeredEvent.listen((event) => {
        if (active) setLastTriggered(event.payload);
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
          setAudioStatus(event.payload);
          if (!event.payload.capturing) setAudioLevel(null);
        }
      }),
    );
    void subscribe(
      events.systemAudioLevelEvent.listen((event) => {
        if (!active) return;
        setAudioLevel(event.payload);
        setAudioStatus((prev) => ({
          ...prev,
          buffers_received: event.payload.buffers_received,
          samples_received: event.payload.samples_received,
          last_rms: event.payload.rms,
          last_peak: event.payload.peak,
          sample_rate_hz: event.payload.sample_rate_hz,
        }));
      }),
    );
    void subscribe(
      events.sessionAudioLevelEvent.listen((event) => {
        if (!active) return;
        const db = event.payload.db ?? -60;
        if (event.payload.speaker === "You") {
          setMicDb(db);
        } else {
          setSysDb(db);
        }
      }),
    );
    void subscribe(
      events.sessionStateEvent.listen((event) => {
        if (!active) return;
        const next = event.payload;
        setSessionStatus(next);
        if (next.session_id) {
          setSelectedSessionId(next.session_id);
        }
        if (next.phase === "Idle") {
          setMicDb(-60);
          setSysDb(-60);
          void commands
            .listSavedSessions()
            .then((list) => {
              if (active) setSavedSessions(list);
            })
            .catch(() => {});
        }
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
  }, []);

  const runIpc = async (key: string, fn: () => Promise<void>) => {
    setBusyKeys((prev) => new Set(prev).add(key));
    try {
      setErrorMessage(null);
      await fn();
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

  const handleSaveApiKey = () =>
    runIpc("saveKey", async () => {
      const status = await commands.saveSecretKey("ElevenLabs", apiKeyDraft);
      setElevenKeyStatus(status);
      setApiKeyDraft("");
    });

  const handleDeleteApiKey = () =>
    runIpc("deleteKey", async () => {
      const status = await commands.deleteSecretKey("ElevenLabs");
      setElevenKeyStatus(status);
    });

  const handleStopSession = () =>
    runIpc("session", async () => {
      const stopped = await commands.stopInterviewSession();
      setSessionStatus(stopped);
      setSavedSessions(await commands.listSavedSessions());
    });

  async function startLiveSession(microphoneId: string | null) {
    // Both start buttons apply the prepared session, so "automatic replies" works from either.
    const setup = sessionSetup(draft);
    const prepared = preflight === "setup";
    const title = prepared ? [setup.role, setup.company].filter(Boolean).join(" · ") ||
      t(`workspace.modes.${setup.mode}.title`) : sessionTitleDraft.trim();
    const next = await commands.startConfiguredSession(
      title || null,
      (prepared ? draft.interviewerLanguage : sttLanguage) || null,
      (prepared ? draft.yourLanguage : sttLanguage) || null,
      microphoneId,
      setup,
    );
    setSessionStatus(next);
    setSelectedSessionId(next.session_id);
    setTurns((previous) => previous.filter((turn) => turn.session_id === next.session_id));
    setPreflight(null);
    setActiveTab("session");
  }

  const handleSelectSavedSession = (sessionId: string) =>
    runIpc(`loadSession-${sessionId}`, async () => {
      setSelectedSessionId(sessionId);
      setTurns(await commands.getSessionTranscript(sessionId));
    });

  const handleDeleteSavedSession = (sessionId: string) =>
    runIpc(`deleteSession-${sessionId}`, async () => {
      await commands.deleteSavedSession(sessionId);
      const nextList = await commands.listSavedSessions();
      setSavedSessions(nextList);
      if (selectedSessionId === sessionId) {
        const fallback = nextList[0]?.id ?? null;
        setSelectedSessionId(fallback);
        setTurns(fallback ? await commands.getSessionTranscript(fallback) : []);
      }
    });

  const handleToggleVisible = () =>
    runIpc("visible", async () => {
      setOverlayState(await commands.toggleOverlayVisible());
    });

  const handleToggleClickThrough = () =>
    runIpc("clickThrough", async () => {
      setOverlayState(await commands.toggleOverlayClickThrough());
    });

  const handleToggleContentProtected = () =>
    runIpc("contentProtected", async () => {
      setOverlayState(await commands.toggleOverlayContentProtected());
    });

  const handleNudge = (dx: number, dy: number) =>
    runIpc("nudge", async () => {
      setOverlayState(await commands.nudgeOverlay(dx, dy));
    });

  const handleResetPosition = () =>
    runIpc("resetPos", async () => {
      setOverlayState(await commands.resetOverlayPosition());
    });

  const handleBeginEditShortcut = (item: ShortcutBindingStatus_Serialize) => {
    setErrorMessage(null);
    setEditingAction(item.action);
    setDraftAccelerator(item.accelerator);
  };

  const handleSaveShortcut = (action: ShortcutAction) =>
    runIpc(`shortcut-${action}`, async () => {
      const updated = await commands.updateShortcutBinding(action, draftAccelerator);
      setShortcuts(updated);
      setEditingAction(null);
      setDraftAccelerator("");
    });

  const handleResetShortcuts = () =>
    runIpc("resetShortcuts", async () => {
      setShortcuts(await commands.resetShortcutBindings());
      setEditingAction(null);
    });

  const handleProbeOverlay = () =>
    runIpc("probeOverlay", async () => {
      setProbeReport(await commands.probeOverlayCapabilities());
    });

  const handleProbeAudioPermission = () =>
    runIpc("probeAudio", async () => {
      setPermissionStatus(await commands.probeSystemAudioPermission());
    });

  const handleRequestAudioPermission = () =>
    runIpc("requestAudio", async () => {
      setPermissionStatus(await commands.requestSystemAudioPermission());
    });

  const handleToggleAudioCapture = () =>
    runIpc("toggleAudio", async () => {
      if (audioStatus.capturing) {
        setAudioStatus(await commands.stopSystemAudioSpike());
      } else {
        setAudioLevel(null);
        setAudioStatus(await commands.startSystemAudioSpike());
      }
    });

  const sessionError = sessionStatus.error && sessionStatus.error !== dismissedSessionError ? sessionStatus.error : null;
  const bannerMessage = errorMessage ?? sessionError;
  const sessionRunning = sessionStatus.phase !== "Idle";
  // Live transcript and answers belong to the overlay; the main window only shows saved ones.
  const viewingLiveSession = sessionRunning && selectedSessionId === sessionStatus.session_id;
  const levelDb = audioLevel?.db ?? -60;
  const spikeMeterPercent = dbToPercent(levelDb);

  const renderOptionalBool = (val: boolean | null | undefined) => {
    if (val === null || val === undefined) return t("spikes.spike1.unavailable");
    return val ? t("spikes.spike1.yes") : t("spikes.spike1.no");
  };

  return (
    <div className="rya-shell">
      <aside className="rya-sidebar">
        <div className="rya-brand">
          <div className="rya-brand-mark"><AudioLines size={23} aria-hidden="true" /></div>
          <div><strong>RYA</strong><span>Interview Assistant</span></div>
        </div>
        <nav aria-label={t("workspace.navigation")}>
          {(Object.entries(NAVIGATION) as Array<[MainTab, typeof Activity]>).map(([tab, Icon]) => (
            <button key={tab} type="button" aria-current={activeTab === tab ? "page" : undefined}
              onClick={() => navigate(tab)}>
              <Icon size={17} aria-hidden="true" />
              {t(tab === "setup" ? "workspace.navSetup" : `tabs.${tab}`)}
            </button>
          ))}
        </nav>
        <div className="rya-sidebar-footer">
          {sessionRunning && <button type="button" className="rya-button rya-live-link"
            onClick={() => navigate("session")}><span aria-hidden="true" />{t("workspace.liveActive")}</button>}
          <div role="group" aria-label={t("language.label")} className="rya-language">
            {(["id", "en"] as const).map((lang) => (
              <button key={lang} type="button" onClick={() => void setAppLanguage(lang)} aria-pressed={currentLang === lang}>
                {t(`language.${lang}`)}
              </button>
            ))}
          </div>
        </div>
      </aside>
      <main className="rya-main">
        <div hidden={activeTab !== "setup"} className="rya-setup-view">
          <SessionWorkspace draft={draft} setDraft={setDraft} sessionRunning={sessionRunning}
            onPreflight={() => sessionRunning ? navigate("session") : setPreflight("setup")}
            onSettings={() => navigate("settings")} onShortcuts={() => navigate("overlay")}
            onProfileChanged={() => setProfileRevision((value) => value + 1)} />
        </div>
        <div className="rya-utilities" hidden={activeTab === "setup" && !bannerMessage}>
        {/* Global Error Banner */}
        {bannerMessage && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
          >
            <span>{t("errors.generic", { message: bannerMessage })}</span>
            <button
              type="button"
              aria-label={t("workspace.close")}
              onClick={() => {
                setErrorMessage(null);
                setDismissedSessionError(sessionStatus.error);
              }}
              className="rounded px-2 py-0.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
            >
              ✕
            </button>
          </div>
        )}

        {profileVisited && <div hidden={activeTab !== "profile"}><ProfileTab key={profileRevision} /></div>}

        {(activeTab === "session" || activeTab === "settings") && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-amber-300" />
                    <h2 className="text-base font-semibold text-white">
                      {t("session.keychainTitle")}
                    </h2>
                  </div>
                  <p className="text-xs text-slate-400">{t("session.keychainDescription")}</p>
                </div>

                <span
                  data-testid="elevenlabs-key-status"
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    elevenKeyStatus.configured
                      ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                      : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                  }`}
                >
                  {elevenKeyStatus.source === "Keychain"
                    ? t("session.keyConfiguredKeychain")
                    : elevenKeyStatus.source === "Env"
                      ? t("session.keyConfiguredEnv")
                      : t("session.keyMissing")}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  value={apiKeyDraft}
                  onChange={(e) => setApiKeyDraft(e.target.value)}
                  placeholder={t("session.keychainPlaceholder")}
                  aria-label={t("session.keychainPlaceholder")}
                  className="min-w-64 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={busyKeys.has("saveKey") || apiKeyDraft.trim().length === 0}
                  onClick={handleSaveApiKey}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {t("session.saveKey")}
                </button>
                {elevenKeyStatus.source === "Keychain" && (
                  <button
                    type="button"
                    disabled={busyKeys.has("deleteKey")}
                    onClick={handleDeleteApiKey}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-slate-800 disabled:opacity-50"
                  >
                    {t("session.deleteKey")}
                  </button>
                )}
              </div>
            </section>
        )}

        {settingsVisited && <div hidden={activeTab !== "settings"}><SettingsTab /></div>}

        {activeTab === "session" && (
          <div className="space-y-5">
            {/* Live Dual-Stream Session Controls */}
            <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Radio
                      className={`h-4 w-4 ${
                        sessionRunning ? "text-emerald-400 animate-pulse" : "text-indigo-300"
                      }`}
                    />
                    <h2 className="text-base font-semibold text-white">{t("session.liveTitle")}</h2>
                  </div>
                  <p className="text-xs text-slate-400">{t("session.liveDescription")}</p>
                </div>

                <span className="rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 text-[11px] font-medium text-slate-200">
                  {t(`session.phase.${sessionStatus.phase}`)}
                </span>
              </div>

              <div className="grid gap-3 md:grid-cols-[1fr_180px_auto]">
                <input
                  type="text"
                  disabled={sessionRunning}
                  value={sessionTitleDraft}
                  onChange={(e) => setSessionTitleDraft(e.target.value)}
                  placeholder={t("session.titlePlaceholder")}
                  aria-label={t("session.titleLabel")}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 disabled:opacity-60 focus:border-indigo-500 focus:outline-none"
                />
                <select
                  disabled={sessionRunning}
                  value={sttLanguage}
                  onChange={(e) => setSttLanguage(e.target.value)}
                  aria-label={t("session.sttLanguageLabel")}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white disabled:opacity-60 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="">{t("session.sttLanguages.auto")}</option>
                  <option value="id">{t("session.sttLanguages.id")}</option>
                  <option value="en">{t("session.sttLanguages.en")}</option>
                </select>
                <button
                  type="button"
                  disabled={busyKeys.has("session")}
                  onClick={() => sessionRunning ? void handleStopSession() : setPreflight("session")}
                  className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 transition-colors ${
                    sessionRunning
                      ? "bg-rose-600 hover:bg-rose-500"
                      : "bg-emerald-600 hover:bg-emerald-500"
                  }`}
                >
                  {sessionRunning ? (
                    <>
                      <MicOff className="h-3.5 w-3.5" />
                      {t("session.stopSession")}
                    </>
                  ) : (
                    <>
                      <Mic className="h-3.5 w-3.5" />
                      {t("session.startSession")}
                    </>
                  )}
                </button>
              </div>

              {/* Dual Audio Stream Status & Meters */}
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-indigo-300">
                      <Mic className="h-3.5 w-3.5" />
                      {t("session.micChannel")}
                    </span>
                    <span className="font-mono text-[11px] text-slate-300">
                      {t(`session.conn.${sessionStatus.mic_connection}`)} · {micDb.toFixed(1)} dB
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-indigo-400 transition-all duration-75"
                      style={{ width: `${dbToPercent(micDb)}%` }}
                    />
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
                      <Volume2 className="h-3.5 w-3.5" />
                      {t("session.systemChannel")}
                    </span>
                    <span className="font-mono text-[11px] text-slate-300">
                      {t(`session.conn.${sessionStatus.system_connection}`)} · {sysDb.toFixed(1)} dB
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-emerald-400 transition-all duration-75"
                      style={{ width: `${dbToPercent(sysDb)}%` }}
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* Transcript Viewer + Saved History */}
            <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
              <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
                <h3 className="text-sm font-semibold text-white">{t("session.historyTitle")}</h3>
                {savedSessions.length === 0 ? (
                  <p className="text-xs text-slate-400">{t("session.historyEmpty")}</p>
                ) : (
                  <ul className="space-y-2">
                    {savedSessions.map((item) => (
                      <li
                        key={item.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border p-2.5 text-xs ${
                          selectedSessionId === item.id
                            ? "border-indigo-500/50 bg-indigo-500/10"
                            : "border-slate-800 bg-slate-950/60"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void handleSelectSavedSession(item.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate font-medium text-slate-100">{item.title}</div>
                          <div className="text-[11px] text-slate-400">
                            {t("session.turnsCount", { count: item.turn_count })}
                          </div>
                        </button>
                        <button
                          type="button"
                          disabled={
                            busyKeys.has(`deleteSession-${item.id}`) ||
                            sessionStatus.session_id === item.id
                          }
                          onClick={() => void handleDeleteSavedSession(item.id)}
                          aria-label={`${t("session.deleteSession")} ${item.title}`}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-300 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
                <h3 className="text-sm font-semibold text-white">
                  {viewingLiveSession ? t("session.liveTranscriptTitle") : t("session.savedTranscriptTitle")}
                </h3>
                {viewingLiveSession ? (
                  <p data-testid="live-in-overlay" className="text-xs text-slate-400">
                    {t("session.liveInOverlay")}
                  </p>
                ) : turns.length === 0 ? (
                  <p className="text-xs text-slate-400">{t("session.noTurnsYet")}</p>
                ) : (
                  <div
                    data-testid="main-transcript-feed"
                    className="max-h-80 overflow-y-auto space-y-2.5 pr-1 text-xs"
                  >
                    {turns.map((turn) => (
                      <div
                        key={turn.id}
                        className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3"
                      >
                        <span
                          className={`mb-1 inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${
                            turn.speaker === "Interviewer"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-indigo-500/20 text-indigo-300"
                          }`}
                        >
                          {turn.speaker === "Interviewer"
                            ? t("session.systemChannel")
                            : t("session.micChannel")}
                        </span>
                        <p className="text-slate-100 leading-relaxed">{turn.text}</p>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            {!viewingLiveSession && <AnswerHistory sessionId={selectedSessionId} />}
          </div>
        )}

        {/* TAB 2: Overlay Controls & Global Shortcuts (Fase 1) */}
        {activeTab === "overlay" && (
          <div className="space-y-5">
            <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-white">{t("controls.title")}</h2>
                <p className="text-xs text-slate-400">{t("controls.description")}</p>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                <button
                  type="button"
                  onClick={handleToggleVisible}
                  disabled={busyKeys.has("visible")}
                  aria-pressed={overlayState.visible}
                  className={`flex flex-col items-start gap-2 rounded-xl border p-4 text-left disabled:opacity-50 transition-colors ${
                    overlayState.visible
                      ? "border-indigo-500/50 bg-indigo-500/10"
                      : "border-slate-800 bg-slate-900/80 hover:border-slate-700"
                  }`}
                >
                  <div className="flex w-full items-center justify-between">
                    <Eye className="h-4 w-4 text-indigo-300" />
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        overlayState.visible
                          ? "bg-indigo-500/20 text-indigo-200"
                          : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      {overlayState.visible ? t("controls.on") : t("controls.off")}
                    </span>
                  </div>
                  <div>
                    <div className="text-sm font-medium text-white">{t("controls.visible")}</div>
                    <div className="mt-0.5 text-xs text-slate-400">{t("controls.visibleHint")}</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={handleToggleClickThrough}
                  disabled={busyKeys.has("clickThrough")}
                  aria-pressed={overlayState.click_through}
                  className={`flex flex-col items-start gap-2 rounded-xl border p-4 text-left disabled:opacity-50 transition-colors ${
                    overlayState.click_through
                      ? "border-sky-500/50 bg-sky-500/10"
                      : "border-slate-800 bg-slate-900/80 hover:border-slate-700"
                  }`}
                >
                  <div className="flex w-full items-center justify-between">
                    <MousePointerClick className="h-4 w-4 text-sky-300" />
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        overlayState.click_through
                          ? "bg-sky-500/20 text-sky-200"
                          : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      {overlayState.click_through ? t("controls.on") : t("controls.off")}
                    </span>
                  </div>
                  <div>
                    <div className="text-sm font-medium text-white">
                      {t("controls.clickThrough")}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-400">
                      {t("controls.clickThroughHint")}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={handleToggleContentProtected}
                  disabled={busyKeys.has("contentProtected")}
                  aria-pressed={overlayState.content_protected}
                  className={`flex flex-col items-start gap-2 rounded-xl border p-4 text-left disabled:opacity-50 transition-colors ${
                    overlayState.content_protected
                      ? "border-emerald-500/50 bg-emerald-500/10"
                      : "border-amber-500/60 bg-amber-500/10"
                  }`}
                >
                  <div className="flex w-full items-center justify-between">
                    {overlayState.content_protected ? (
                      <Shield className="h-4 w-4 text-emerald-300" />
                    ) : (
                      <ShieldAlert className="h-4 w-4 text-amber-300" />
                    )}
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        overlayState.content_protected
                          ? "bg-emerald-500/20 text-emerald-200"
                          : "bg-amber-500/20 text-amber-200"
                      }`}
                    >
                      {overlayState.content_protected ? t("controls.on") : t("controls.off")}
                    </span>
                  </div>
                  <div>
                    <div className="text-sm font-medium text-white">
                      {t("controls.contentProtected")}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-400">
                      {t("controls.contentProtectedHint")}
                    </div>
                  </div>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3">
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <div>
                    <span className="text-slate-400">{t("controls.position")}: </span>
                    <span className="font-mono font-semibold text-slate-200">
                      ({overlayState.x}, {overlayState.y})
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">{t("controls.size")}: </span>
                    <span className="font-mono text-slate-300">
                      {overlayState.width}×{overlayState.height}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-400">{t("controls.nudgeLabel")}:</span>
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busyKeys.has("nudge")}
                      onClick={() => void handleNudge(-NUDGE_STEP, 0)}
                      aria-label={t("shortcuts.actions.NudgeLeft")}
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busyKeys.has("nudge")}
                      onClick={() => void handleNudge(0, -NUDGE_STEP)}
                      aria-label={t("shortcuts.actions.NudgeUp")}
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busyKeys.has("nudge")}
                      onClick={() => void handleNudge(0, NUDGE_STEP)}
                      aria-label={t("shortcuts.actions.NudgeDown")}
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busyKeys.has("nudge")}
                      onClick={() => void handleNudge(NUDGE_STEP, 0)}
                      aria-label={t("shortcuts.actions.NudgeRight")}
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={busyKeys.has("resetPos")}
                    onClick={handleResetPosition}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t("controls.resetPosition")}
                  </button>
                </div>
              </div>
            </section>

            {/* Global Shortcuts Table */}
            <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Keyboard className="h-4 w-4 text-indigo-300" />
                    <h2 className="text-base font-semibold text-white">{t("shortcuts.title")}</h2>
                  </div>
                  <p className="text-xs text-slate-400">{t("shortcuts.description")}</p>
                </div>

                <button
                  type="button"
                  disabled={busyKeys.has("resetShortcuts")}
                  onClick={handleResetShortcuts}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t("shortcuts.resetAll")}
                </button>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/70 text-slate-400">
                    <tr>
                      <th className="px-3.5 py-2.5 font-medium">{t("shortcuts.actionColumn")}</th>
                      <th className="px-3.5 py-2.5 font-medium">{t("shortcuts.shortcutColumn")}</th>
                      <th className="px-3.5 py-2.5 font-medium">{t("shortcuts.statusColumn")}</th>
                      <th className="px-3.5 py-2.5 font-medium text-right">
                        {t("shortcuts.editColumn")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {shortcuts.map((binding) => {
                      const isEditing = editingAction === binding.action;
                      const wasJustTriggered = lastTriggered?.action === binding.action;

                      return (
                        <tr
                          key={binding.action}
                          data-testid={`shortcut-row-${binding.action}`}
                          className="hover:bg-slate-900/50"
                        >
                          <td className="px-3.5 py-2.5 font-medium text-slate-200">
                            <div className="flex items-center gap-2">
                              <span>{t(`shortcuts.actions.${binding.action}`)}</span>
                              {wasJustTriggered && (
                                <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">
                                  {t("shortcuts.lastPressed")}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5">
                            {isEditing ? (
                              <input
                                type="text"
                                value={draftAccelerator}
                                onChange={(e) => setDraftAccelerator(e.target.value)}
                                placeholder={t("shortcuts.placeholder")}
                                className="w-56 rounded-md border border-indigo-500/60 bg-slate-950 px-2 py-1 font-mono text-xs text-white focus:outline-none"
                              />
                            ) : (
                              <div className="flex items-center gap-2">
                                <kbd className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
                                  {formatAccelerator(binding.accelerator)}
                                </kbd>
                                <span className="font-mono text-[11px] text-slate-500">
                                  {binding.accelerator}
                                </span>
                              </div>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5">
                            {binding.registered ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                                <CheckCircle2 className="h-3 w-3" />
                                {t("shortcuts.registered")}
                              </span>
                            ) : (
                              <span
                                title={binding.error ?? undefined}
                                className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300"
                              >
                                {t("shortcuts.failed")}
                              </span>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 text-right">
                            {isEditing ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={busyKeys.has(`shortcut-${binding.action}`)}
                                  onClick={() => void handleSaveShortcut(binding.action)}
                                  className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                                >
                                  {t("shortcuts.saveButton")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingAction(null)}
                                  className="rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                                >
                                  {t("shortcuts.cancelButton")}
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleBeginEditShortcut(binding)}
                                className="rounded-md border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                              >
                                {t("shortcuts.editButton")}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* TAB 3: Phase 0 Risk Spikes Verification Lab */}
        {activeTab === "spikes" && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-emerald-300" />
                <h2 className="text-base font-semibold text-white">{t("spikes.title")}</h2>
              </div>
              <p className="text-xs text-slate-400">{t("spikes.description")}</p>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              {/* Spike 1 */}
              <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-white">{t("spikes.spike1.title")}</h3>
                  <p className="text-xs text-slate-400">{t("spikes.spike1.subtitle")}</p>
                </div>

                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={busyKeys.has("probeOverlay")}
                    onClick={handleProbeOverlay}
                    className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
                  >
                    <Shield className="h-3.5 w-3.5 text-emerald-300" />
                    {t("spikes.spike1.runCheck")}
                  </button>

                  {probeReport && (
                    <dl
                      data-testid="spike1-report"
                      className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs"
                    >
                      <dt className="text-slate-400">{t("spikes.spike1.overlayExists")}</dt>
                      <dd className="font-mono text-emerald-300">
                        {probeReport.overlay_exists ? t("spikes.spike1.yes") : t("spikes.spike1.no")}
                      </dd>
                      <dt className="text-slate-400">{t("spikes.spike1.decorated")}</dt>
                      <dd className="font-mono text-slate-200">
                        {probeReport.decorated ? t("spikes.spike1.yes") : t("spikes.spike1.no")}
                      </dd>
                      <dt className="text-slate-400">{t("spikes.spike1.alwaysOnTop")}</dt>
                      <dd className="font-mono text-slate-200">
                        {probeReport.always_on_top ? t("spikes.spike1.yes") : t("spikes.spike1.no")}
                      </dd>
                      <dt className="text-slate-400">{t("spikes.spike1.osContentProtected")}</dt>
                      <dd className="font-mono text-emerald-300">
                        {renderOptionalBool(probeReport.os_content_protected)}
                      </dd>
                      <dt className="text-slate-400">{t("spikes.spike1.osIgnoresMouse")}</dt>
                      <dd className="font-mono text-slate-200">
                        {renderOptionalBool(probeReport.os_ignores_mouse_events)}
                      </dd>
                      <dt className="text-slate-400">{t("spikes.spike1.osTransparent")}</dt>
                      <dd className="font-mono text-slate-200">
                        {renderOptionalBool(probeReport.os_transparent)}
                      </dd>
                    </dl>
                  )}

                  <div className="rounded-lg border border-slate-800/80 bg-slate-900/40 p-3 text-[11px] text-slate-400 space-y-1">
                    <div className="font-medium text-slate-300">
                      {t("spikes.spike1.checklistTitle")}
                    </div>
                    <p>• {t("spikes.spike1.checklist1")}</p>
                    <p>• {t("spikes.spike1.checklist2")}</p>
                  </div>
                </div>
              </div>

              {/* Spike 2 */}
              <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-white">{t("spikes.spike2.title")}</h3>
                  <p className="text-xs text-slate-400">{t("spikes.spike2.subtitle")}</p>
                </div>

                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyKeys.has("probeAudio")}
                      onClick={handleProbeAudioPermission}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Activity className="h-3.5 w-3.5 text-indigo-300" />
                      {t("spikes.spike2.checkPermission")}
                    </button>

                    <button
                      type="button"
                      disabled={busyKeys.has("requestAudio")}
                      onClick={handleRequestAudioPermission}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      {t("spikes.spike2.requestPermission")}
                    </button>

                    <button
                      type="button"
                      disabled={busyKeys.has("toggleAudio") || sessionRunning}
                      onClick={handleToggleAudioCapture}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 transition-colors ${
                        audioStatus.capturing
                          ? "bg-rose-600 hover:bg-rose-500"
                          : "bg-emerald-600 hover:bg-emerald-500"
                      }`}
                    >
                      {audioStatus.capturing ? (
                        <>
                          <MicOff className="h-3.5 w-3.5" />
                          {t("spikes.spike2.stopCapture")}
                        </>
                      ) : (
                        <>
                          <Radio className="h-3.5 w-3.5" />
                          {t("spikes.spike2.startCapture")}
                        </>
                      )}
                    </button>
                  </div>

                  {permissionStatus && (
                    <div
                      data-testid="spike2-permission"
                      className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-200">
                          {permissionStatus.backend}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            permissionStatus.granted
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {permissionStatus.granted
                            ? t("spikes.spike2.permissionGranted")
                            : t("spikes.spike2.permissionMissing")}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400">{permissionStatus.detail}</p>
                    </div>
                  )}

                  <div
                    data-testid="spike2-meter"
                    className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 space-y-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">{t("spikes.spike2.format")}:</span>
                      <span className="font-mono text-slate-200">
                        {t("spikes.spike2.formatValue", {
                          rate: audioStatus.sample_rate_hz,
                          channels: audioStatus.channels,
                        })}
                      </span>
                    </div>

                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-emerald-400 transition-all duration-75"
                        style={{ width: `${spikeMeterPercent}%` }}
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div>
                        <div className="text-slate-400">{t("spikes.spike2.buffers")}</div>
                        <div className="font-mono font-semibold text-white">
                          {audioStatus.buffers_received}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">{t("spikes.spike2.samples")}</div>
                        <div className="font-mono font-semibold text-white">
                          {audioStatus.samples_received}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">{t("spikes.spike2.levelDb")}</div>
                        <div className="font-mono font-semibold text-white">
                          {levelDb.toFixed(1)} dB
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Spike 3 */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 text-xs">
              <div>
                <div className="font-semibold text-white">{t("spikes.spike3.title")}</div>
                <div className="text-slate-400">{t("spikes.spike3.subtitle")}</div>
              </div>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-3 py-1 text-[11px] font-medium text-emerald-300">
                {t("spikes.spike3.status")}
              </span>
            </div>
          </section>
        )}
        </div>
      </main>
      {preflight && <AudioCheckDialog keyConfigured={elevenKeyStatus.configured}
        onCancel={() => setPreflight(null)}
        onSettings={() => { setPreflight(null); navigate("settings"); }}
        onStart={startLiveSession} />}
    </div>
  );
}
