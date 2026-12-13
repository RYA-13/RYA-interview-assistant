import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  events,
  mockCommands as registerMocks,
  type CandidateProfile_Serialize,
  type OverlayDiagnosticReport_Serialize,
  type OverlayState,
  type PermissionStatus,
  type SavedAnswer_Serialize as SavedAnswer,
  type SecretKeyStatus,
  type SessionStatus_Serialize,
  type SessionSummary_Serialize,
  type ShortcutAction,
  type ShortcutBindingStatus_Serialize,
  type SystemAudioPermissionStatus,
  type SystemAudioSpikeStatus_Serialize,
  type TranscriptTurn,
} from "../bindings";
import { setAppLanguage } from "../i18n";
import { MainApp } from "./MainApp";

const ALL_ACTIONS: Array<[ShortcutAction, string]> = [
  ["ToggleOverlay", "CommandOrControl+Backslash"],
  ["ToggleClickThrough", "CommandOrControl+Shift+I"],
  ["ToggleContentProtection", "CommandOrControl+Shift+H"],
  ["TriggerAnswer", "CommandOrControl+Shift+1"],
  ["ResetOverlayPosition", "CommandOrControl+Shift+0"],
  ["NudgeUp", "CommandOrControl+Alt+ArrowUp"],
  ["NudgeDown", "CommandOrControl+Alt+ArrowDown"],
  ["NudgeLeft", "CommandOrControl+Alt+ArrowLeft"],
  ["NudgeRight", "CommandOrControl+Alt+ArrowRight"],
];

function createDefaultOverlayState(): OverlayState {
  return {
    visible: true,
    click_through: false,
    content_protected: true,
    always_on_top: true,
    x: 996,
    y: 48,
    width: 440,
    height: 300,
  };
}

function createAllShortcuts(): ShortcutBindingStatus_Serialize[] {
  return ALL_ACTIONS.map(([action, accelerator]) => ({
    action,
    accelerator,
    registered: true,
    error: null,
  }));
}

function createDefaultAudioStatus(): SystemAudioSpikeStatus_Serialize {
  return {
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
}

function createIdleSession(): SessionStatus_Serialize {
  return {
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
}

// Everything the window reads before the user does anything, all in working order.
function mockCommands(handlers: Parameters<typeof registerMocks>[0] = {}) {
  registerMocks({
    getOverlayState: createDefaultOverlayState,
    getShortcutBindings: createAllShortcuts,
    getSessionStatus: createIdleSession,
    listSavedSessions: () => [],
    getSessionTranscript: () => [],
    listSessionAnswers: () => [],
    getPermissionStatus: () => ({
      screen_recording: "Granted", microphone: "Granted", speech_recognition: "Granted", speech_required: false,
    }),
    getSttSettings: () => ({ engine: "ElevenLabs" }),
    getSecretKeyStatus: ({ provider }) => ({ provider, configured: true, source: "Keychain" }),
    getAnswerSettings: () => ({
      provider: "Anthropic", model: "", base_url: "", language: "Auto", length: "Standard",
    }),
    getCandidateProfile: createProfile,
    getProfileLimits: () => ({ max_resume_chars: 60000, max_job_description_chars: 30000, max_resume_file_bytes: 100000 }),
    listAudioDevices: () => ({
      inputs: [{ id: "internal-mic", name: "Mikrofon internal" }],
      outputs: [{ id: "headphones", name: "Headphone USB" }],
    }),
    startMicrophoneCheck: () => null,
    microphoneCheckReading: () => ({ rms: 0.12, error: null }),
    stopMicrophoneCheck: () => null,
    startSystemAudioSpike: createDefaultAudioStatus,
    stopSystemAudioSpike: createDefaultAudioStatus,
    getSystemAudioSpikeStatus: createDefaultAudioStatus,
    ...handlers,
  });
}

function createProfile(): CandidateProfile_Serialize {
  return {
    resume_text: "Engineer", resume_file_name: "cv.pdf", resume_format: "pdf", job_description: "", updated_at_ms: 1,
  };
}

const nav = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(within(screen.getByRole("navigation", { name: /Menu utama|Main menu/ })).getByRole("button", { name }));

// Settings is a drawer over the console, which stays in the page behind it.
const settings = () => within(screen.getByRole("dialog", { name: "Pengaturan" }));
const closePanel = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Tutup panel" }));

describe("MainApp", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await setAppLanguage("id");
  });

  it("cannot start while readiness is still being checked", async () => {
    const start = vi.fn(createIdleSession);
    mockCommands({ getSttSettings: () => new Promise<never>(() => {}), startConfiguredSession: start });
    const user = userEvent.setup();
    render(<MainApp />);
    await screen.findByRole("heading", { name: "Memeriksa kesiapan…" });
    expect(screen.getByRole("button", { name: "Mulai sesi" })).toBeDisabled();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("requests microphone access from Settings before enabling Start", async () => {
    let status: PermissionStatus = {
      screen_recording: "Granted", microphone: "NotDetermined", speech_recognition: "Granted", speech_required: false,
    };
    const request = vi.fn(() => {
      status = { ...status, microphone: "Granted" };
      return "Granted" as const;
    });
    mockCommands({ getPermissionStatus: () => status, requestMicrophonePermission: request });
    const user = userEvent.setup();
    render(<MainApp />);

    const button = { name: "Minta izin: Mikrofon" };
    await screen.findByRole("button", button);
    expect(screen.getByRole("button", { name: "Mulai sesi" })).toBeDisabled();
    expect(request).not.toHaveBeenCalled();
    await nav(user, "Pengaturan");
    expect(screen.queryByRole("button", { name: "Buka Pengaturan Sistem: Mikrofon" })).toBeNull();
    await user.click(await settings().findByRole("button", button));

    expect(request).toHaveBeenCalledOnce();
    await screen.findByRole("button", { name: "Buka Pengaturan Sistem: Mikrofon" });
    expect(settings().queryByRole("button", button)).toBeNull();
    await closePanel(user);
    await screen.findByRole("heading", { name: "Semua siap." });
    expect(screen.getByRole("button", { name: "Mulai sesi" })).toBeEnabled();
  });

  it("opens the microphone privacy pane after macOS denies access", async () => {
    let status: PermissionStatus = {
      screen_recording: "Granted", microphone: "NotDetermined", speech_recognition: "Granted", speech_required: false,
    };
    const request = vi.fn(() => {
      status = { ...status, microphone: "Denied" };
      return "Denied" as const;
    });
    const openSettings = vi.fn(() => null);
    mockCommands({ getPermissionStatus: () => status, requestMicrophonePermission: request, openPrivacySettings: openSettings });
    const user = userEvent.setup();
    render(<MainApp />);
    await nav(user, "Pengaturan");
    const button = { name: "Minta izin: Mikrofon" };
    await user.click(await settings().findByRole("button", button));
    await user.click(await screen.findByRole("button", { name: "Buka Pengaturan Sistem: Mikrofon" }));

    expect(settings().getByText("Belum diizinkan")).toBeInTheDocument();
    expect(settings().queryByRole("button", button)).toBeNull();
    expect(openSettings).toHaveBeenCalledWith({ pane: "Microphone" });
  });

  it("requests speech recognition from macOS permissions and updates the Apple Speech card", async () => {
    let status: PermissionStatus = {
      screen_recording: "Granted", microphone: "Granted", speech_recognition: "NotDetermined", speech_required: true,
    };
    const request = vi.fn(() => {
      status = { ...status, speech_recognition: "Granted" };
      return "Authorized" as const;
    });
    mockCommands({
      getPermissionStatus: () => status,
      getSttSettings: () => ({ engine: "AppleSpeech" }),
      getAppleSpeechStatus: () => ({
        authorization: status.speech_recognition === "Granted" ? "Authorized" : "NotDetermined",
        available: true, on_device: true, locale: "en_US",
      }),
      requestAppleSpeechPermission: request,
    });
    const user = userEvent.setup();
    render(<MainApp />);
    await nav(user, "Pengaturan");
    const card = await screen.findByTestId("speech-engine-card");
    expect(await within(card).findByRole("button", { name: "Izinkan pengenalan suara" })).toBeInTheDocument();

    await user.click(await settings().findByRole("button", { name: "Minta izin: Pengenalan ucapan" }));

    expect(request).toHaveBeenCalledOnce();
    await waitFor(() => expect(within(card).queryByRole("button", { name: "Izinkan pengenalan suara" })).not.toBeInTheDocument());
  });

  it("opens the speech privacy pane after a refusal and keeps ElevenLabs usable", async () => {
    const openSettings = vi.fn(() => null);
    const requestSpeech = vi.fn(() => "Denied" as const);
    mockCommands({
      getPermissionStatus: () => ({
        screen_recording: "Granted", microphone: "Granted", speech_recognition: "Denied", speech_required: false,
      }),
      openPrivacySettings: openSettings,
      requestAppleSpeechPermission: requestSpeech,
    });
    const user = userEvent.setup();
    render(<MainApp />);
    await screen.findByRole("heading", { name: "Semua siap." });
    await user.click(screen.getByRole("button", { name: "Mulai sesi" }));
    const check = await screen.findByRole("dialog", { name: "Cek audio" });
    expect(within(check).queryByText("Pengenalan ucapan")).not.toBeInTheDocument();
    await user.click(within(check).getByRole("button", { name: "Tutup" }));
    await nav(user, "Pengaturan");
    await user.click(await screen.findByRole("button", { name: "Buka Pengaturan Sistem: Pengenalan ucapan" }));
    expect(openSettings).toHaveBeenCalledWith({ pane: "SpeechRecognition" });
    expect(requestSpeech).not.toHaveBeenCalled();
  });

  it("hides the speech settings link if macOS restricts access", async () => {
    mockCommands({
      getPermissionStatus: () => ({
        screen_recording: "Granted", microphone: "Granted", speech_recognition: "Restricted", speech_required: true,
      }),
      getSttSettings: () => ({ engine: "AppleSpeech" }),
      getAppleSpeechStatus: () => ({ authorization: "Restricted", available: false, on_device: false, locale: "id_ID" }),
    });
    const user = userEvent.setup();
    render(<MainApp />);
    await nav(user, "Pengaturan");
    await settings().findByText("Diblokir oleh sistem");
    expect(screen.queryByRole("button", { name: /: Pengenalan ucapan/ })).not.toBeInTheDocument();
  });

  it("offers a restart in Settings when screen access changes on return from macOS", async () => {
    let status: PermissionStatus = {
      screen_recording: "Denied", microphone: "Granted", speech_recognition: "Granted", speech_required: false,
    };
    const restart = vi.fn(() => null);
    mockCommands({ getPermissionStatus: () => status, restartApp: restart });
    const user = userEvent.setup();
    render(<MainApp />);
    await nav(user, "Pengaturan");
    await settings().findByRole("button", { name: /Minta izin: Perekaman layar/ });

    status = { ...status, screen_recording: "Granted" };
    window.dispatchEvent(new Event("focus"));
    await user.click(await settings().findByRole("button", { name: "Mulai ulang RYA" }));
    expect(restart).toHaveBeenCalledOnce();
  });

  it("keeps Start disabled across tabs until RYA reopens with screen access", async () => {
    let status: PermissionStatus = {
      screen_recording: "Denied", microphone: "Granted", speech_recognition: "Granted", speech_required: false,
    };
    mockCommands({ getPermissionStatus: () => status });
    const user = userEvent.setup();
    const app = render(<MainApp />);
    await nav(user, "Pengaturan");
    await settings().findByRole("button", { name: /Minta izin: Perekaman layar/ });
    status = { ...status, screen_recording: "Granted" };
    window.dispatchEvent(new Event("focus"));
    await settings().findByRole("button", { name: "Mulai ulang RYA" });

    await closePanel(user);
    expect(screen.getByRole("button", { name: "Mulai sesi" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Mulai ulang RYA" })).toBeVisible();
    expect(screen.getByText("Perlu mulai ulang")).toBeInTheDocument();
    // Going to preparation and back must not lose the offer.
    await user.click(screen.getByRole("button", { name: "Persiapan lengkap" }));
    await user.click(screen.getByRole("button", { name: "Kembali" }));
    expect(screen.getByRole("button", { name: "Mulai ulang RYA" })).toBeVisible();
    app.unmount();

    render(<MainApp />);
    await screen.findByRole("heading", { name: "Semua siap." });
    expect(screen.getByRole("button", { name: "Mulai sesi" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Mulai ulang RYA" })).toBeNull();
  });

  it("keeps the Settings fallback across tabs after an unsuccessful screen request", async () => {
    mockCommands({
      getPermissionStatus: () => ({
        screen_recording: "Denied", microphone: "Granted", speech_recognition: "Granted", speech_required: false,
      }),
      requestSystemAudioPermission: () => ({
        supported: true, granted: false, display_count: 0, target_sample_rate_hz: 16000,
        target_channels: 1, backend: "ScreenCaptureKit", detail: "",
      }),
    });
    const user = userEvent.setup();
    render(<MainApp />);
    const request = { name: /Minta izin: Perekaman layar/ };
    await user.click(await screen.findByRole("button", request));
    await nav(user, "Pengaturan");
    await screen.findByRole("button", { name: /Buka Pengaturan Sistem: Perekaman layar/ });
    expect(settings().queryByRole("button", request)).toBeNull();
    await closePanel(user);
    await screen.findByRole("button", { name: "Buka Pengaturan Sistem" });
    expect(screen.queryByRole("button", request)).toBeNull();
  });

  it("prepares, checks audio, starts one session, shows only its status, and ends it after confirming", async () => {
    let sessionStatus = createIdleSession();
    const sessions: SessionSummary_Serialize[] = [];
    const turnsBySession: Record<string, TranscriptTurn[]> = {};

    const startSessionSpy = vi.fn(({ title }: { title: string | null }) => {
      sessionStatus = {
        ...createIdleSession(),
        phase: "Active",
        session_id: "sess-1",
        title,
        started_at_ms: 1000,
        mic_connection: "Connected",
        system_connection: "Connected",
        auto_answer: true,
      };
      sessions.unshift({
        id: "sess-1", title: title!, started_at_ms: 1000, ended_at_ms: null,
        stt_provider: "elevenlabs", turn_count: 0,
      });
      turnsBySession["sess-1"] = [];
      return sessionStatus;
    });
    const stopSessionSpy = vi.fn(() => {
      sessionStatus = createIdleSession();
      sessions[0].ended_at_ms = 2000;
      return sessionStatus;
    });
    const setAutoSpy = vi.fn(({ enabled }: { enabled: boolean }) => ({ ...sessionStatus, auto_answer: enabled }));

    mockCommands({
      getSessionStatus: () => sessionStatus,
      listSavedSessions: () => [...sessions],
      getSessionTranscript: ({ sessionId }) => turnsBySession[sessionId] ?? [],
      startConfiguredSession: startSessionSpy,
      stopInterviewSession: stopSessionSpy,
      setAutoAnswer: setAutoSpy,
      testSpeaker: ({ deviceId }) => { expect(deviceId).toBe("headphones"); return null; },
    });

    const user = userEvent.setup();
    render(<MainApp />);
    expect(await screen.findByRole("heading", { name: "Semua siap." })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Persiapan lengkap" }));
    await user.type(screen.getByLabelText("Posisi target"), "Rust Engineer");
    await user.selectOptions(screen.getByLabelText("Bahasa wawancara"), "id");
    await user.click(screen.getByRole("radio", { name: "Poin-poin" }));
    await user.click(screen.getByRole("button", { name: "Mulai sesi" }));

    const audioCheck = await screen.findByRole("dialog", { name: "Cek audio" });
    expect(startSessionSpy).not.toHaveBeenCalled();
    await within(audioCheck).findByText("Terdengar");
    // Silence from the other side is reported but does not block starting.
    expect(within(audioCheck).getByText(/Belum terdengar/)).toBeInTheDocument();
    await act(async () => {
      await events.systemAudioLevelEvent.emit({
        rms: 0.2, peak: 0.3, db: -14, buffers_received: 1, samples_received: 320, sample_rate_hz: 16000,
      });
    });
    expect(within(audioCheck).queryByText(/Belum terdengar/)).not.toBeInTheDocument();
    await user.selectOptions(within(audioCheck).getByRole("combobox", { name: "Mikrofon" }), "internal-mic");
    await user.click(within(audioCheck).getByText("Tes speaker (membunyikan nada)"));
    await user.selectOptions(within(audioCheck).getByLabelText("Speaker / output suara"), "headphones");
    await user.click(within(audioCheck).getByRole("button", { name: "Tes speaker" }));
    await within(audioCheck).findByText("Nada uji sudah diputar.");
    expect(await within(audioCheck).findAllByText("Terdengar")).toHaveLength(2);
    await user.click(within(audioCheck).getByRole("button", { name: "Mulai" }));

    await waitFor(() =>
      expect(startSessionSpy).toHaveBeenCalledWith({
        title: "Rust Engineer",
        interviewerLanguage: "id",
        microphoneLanguage: "id",
        microphoneId: "internal-mic",
        setup: expect.objectContaining({
          mode: "Interview", answer_format: "Bullets", answer_language: "Id", auto_answer: true,
        }),
      }),
    );
    expect(await screen.findByRole("heading", { name: /Sesi berjalan/ })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: "Jawaban otomatis" }));
    await waitFor(() => expect(setAutoSpy).toHaveBeenCalledWith({ enabled: false }));
    expect(screen.getByRole("switch", { name: "Jawaban otomatis" })).toHaveAttribute("aria-checked", "false");

    // The live transcript is shown only in the overlay, not in the main window.
    await act(async () => {
      await events.transcriptTurnCommittedEvent.emit({
        id: "turn-1", session_id: "sess-1", seq: 1, speaker: "Interviewer",
        text: "Apa pengalaman Anda dengan Rust async?", created_at_ms: 1200,
      });
    });
    expect(screen.getByTestId("live-in-overlay")).toBeInTheDocument();
    expect(screen.queryByText(/Rust async/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Akhiri sesi…" }));
    expect(stopSessionSpy).not.toHaveBeenCalled();
    turnsBySession["sess-1"] = [{
      id: "turn-1", session_id: "sess-1", seq: 1, speaker: "Interviewer",
      text: "Apa pengalaman Anda dengan Rust async?", created_at_ms: 1200,
    }];
    await user.click(screen.getByRole("button", { name: "Ya, akhiri" }));
    await waitFor(() => expect(stopSessionSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: "Mulai sesi" })).toBeInTheDocument();

    // Once the session has ended, the saved transcript is readable in History.
    await nav(user, "Riwayat");
    expect(await screen.findByTestId("main-transcript-feed")).toHaveTextContent(/Rust async/);
  });

  it("starts an Apple Speech session without an ElevenLabs key and never reads that key", async () => {
    const keys = vi.fn(({ provider }: { provider: SecretKeyStatus["provider"] }) => ({
      provider, configured: provider !== "ElevenLabs", source: "None" as const,
    }));
    const start = vi.fn(() => ({ ...createIdleSession(), phase: "Active" as const, session_id: "s", title: "t" }));
    mockCommands({
      getSttSettings: () => ({ engine: "AppleSpeech" }),
      getAppleSpeechStatus: () => ({ authorization: "Authorized", available: true, on_device: true, locale: "en_US" }),
      getSecretKeyStatus: keys,
      startConfiguredSession: start,
    });
    const user = userEvent.setup();
    render(<MainApp />);
    await screen.findByRole("heading", { name: "Semua siap." });
    await user.click(screen.getByRole("button", { name: "Mulai sesi" }));
    const audioCheck = await screen.findByRole("dialog", { name: "Cek audio" });
    await within(audioCheck).findByText("Terdengar");
    await user.click(within(audioCheck).getByRole("button", { name: "Mulai" }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(keys).not.toHaveBeenCalledWith({ provider: "ElevenLabs" });
  });

  it("names what blocks a session and offers the fix before anything can start", async () => {
    let signedIn = false;
    const login = vi.fn(() => {
      signedIn = true;
      return { available: true, signed_in: true, message: "" };
    });
    mockCommands({
      getAnswerSettings: () => ({ provider: "Codex", model: "", base_url: "", language: "Auto", length: "Standard" }),
      getAccountStatus: () => ({ available: true, signed_in: signedIn, message: "" }),
      loginAccount: login,
      getCandidateProfile: () => ({ ...createProfile(), resume_text: "" }),
    });
    const user = userEvent.setup();
    render(<MainApp />);

    expect(await screen.findByRole("heading", { name: "Tinggal satu hal sebelum mulai." })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mulai sesi" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tambah CV" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Masuk ke ChatGPT / Codex" }));
    expect(login).toHaveBeenCalledWith({ provider: "Codex" });
    expect(await screen.findByRole("heading", { name: "Semua siap." })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mulai sesi" })).toBeEnabled();
  });

  it("keeps the preparation across reloads and completes an offline practice", async () => {
    mockCommands();
    const user = userEvent.setup();
    const app = render(<MainApp />);
    await user.click(screen.getByRole("button", { name: "Persiapan lengkap" }));
    await user.click(screen.getByRole("radio", { name: "Diskusi klien" }));
    await user.type(screen.getByLabelText("Nama perusahaan"), "Studio RYA");
    await user.selectOptions(screen.getByLabelText("Bahasa wawancara"), "id");
    await user.type(screen.getByLabelText("Instruksi khusus"), "Konfirmasi lingkup pekerjaan.");
    await user.upload(
      screen.getByLabelText("Impor Bank jawaban"),
      new File(["Jadwal dan ruang lingkup."], "bank-klien.txt", { type: "text/plain" }),
    );
    expect(await screen.findByText("bank-klien.txt")).toBeInTheDocument();

    app.unmount();
    render(<MainApp />);
    await user.click(screen.getByRole("button", { name: "Persiapan lengkap" }));
    expect(screen.getByLabelText("Nama perusahaan")).toHaveValue("Studio RYA");
    expect(screen.getByRole("radio", { name: "Diskusi klien" })).toBeChecked();
    expect(screen.getByLabelText("Instruksi khusus")).toHaveValue("Konfirmasi lingkup pekerjaan.");
    expect(screen.getByText("bank-klien.txt")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Latihan simulasi" }));
    expect(screen.getByRole("heading", { name: /memperkirakan jadwal proyek/ })).toBeVisible();
    for (const response of ["Tentukan lingkup.", "Tinjau tradeoff.", "Sepakati penerimaan."]) {
      await user.type(screen.getByLabelText("Jawaban latihan"), response);
      await user.click(screen.getByRole("button", { name: /^(Lanjut|Tinjau jawaban)$/ }));
    }
    expect(screen.getByRole("heading", { name: "Tinjau latihan Anda" })).toBeVisible();
    expect(screen.getByText("Tentukan lingkup.")).toBeVisible();
    expect(screen.getByText("Sepakati penerimaan.")).toBeVisible();
  });

  it("changes overlay settings, records a shortcut, runs diagnostics, and switches language", async () => {
    let overlay = createDefaultOverlayState();
    let shortcuts = createAllShortcuts();
    const toggleVisibleSpy = vi.fn(() => (overlay = { ...overlay, visible: !overlay.visible }));
    const toggleClickThroughSpy = vi.fn(() => (overlay = { ...overlay, click_through: !overlay.click_through }));
    const toggleProtectedSpy = vi.fn(
      () => (overlay = { ...overlay, content_protected: !overlay.content_protected }),
    );
    const updateShortcutSpy = vi.fn(
      ({ action, accelerator }: { action: ShortcutAction; accelerator: string }) => {
        shortcuts = shortcuts.map((item) => (item.action === action ? { ...item, accelerator } : item));
        return shortcuts;
      },
    );
    const probeReport: OverlayDiagnosticReport_Serialize = {
      overlay_exists: true, visible: true, decorated: false, always_on_top: true, content_protected: true,
      click_through: false, os_content_protected: true, os_ignores_mouse_events: false, os_transparent: true,
      macos_private_api_enabled: true, platform: "macos", notes: "ok",
    };
    const permission: SystemAudioPermissionStatus = {
      supported: true, granted: true, display_count: 1, target_sample_rate_hz: 16000, target_channels: 1,
      backend: "ScreenCaptureKit (macOS)", detail: "Ready",
    };
    let audio: SystemAudioSpikeStatus_Serialize = createDefaultAudioStatus();

    mockCommands({
      getOverlayState: () => overlay,
      toggleOverlayVisible: toggleVisibleSpy,
      toggleOverlayClickThrough: toggleClickThroughSpy,
      toggleOverlayContentProtected: toggleProtectedSpy,
      updateShortcutBinding: updateShortcutSpy,
      probeOverlayCapabilities: () => probeReport,
      probeSystemAudioPermission: () => permission,
      getSystemAudioSpikeStatus: () => audio,
      startSystemAudioSpike: () => (audio = { ...audio, capturing: true, buffers_received: 3 }),
    });

    const user = userEvent.setup();
    render(<MainApp />);
    await nav(user, "Pengaturan");
    // Found without a name, because this test also switches the interface language.
    const inDrawer = () => within(screen.getByRole("dialog"));

    const visible = await screen.findByRole("switch", { name: "Tampilkan overlay" });
    await user.click(visible);
    await waitFor(() => expect(visible).toHaveAttribute("aria-checked", "false"));
    const clickThrough = screen.getByRole("switch", { name: "Tembus klik" });
    await user.click(clickThrough);
    await waitFor(() => expect(clickThrough).toHaveAttribute("aria-checked", "true"));
    const protection = screen.getByRole("switch", { name: "Proteksi dari share layar" });
    await user.click(protection);
    await waitFor(() => expect(protection).toHaveAttribute("aria-checked", "false"));

    await user.click(screen.getByRole("radio", { name: "19" }));
    expect(window.localStorage.getItem("rya.answer-size")).toBe("19");

    const row = screen.getByTestId("shortcut-row-TriggerAnswer");
    await user.click(within(row).getByRole("button", { name: /^Rekam/ }));
    await user.keyboard("{Meta>}[Digit1]{/Meta}");
    await waitFor(() =>
      expect(updateShortcutSpy).toHaveBeenCalledWith({
        action: "TriggerAnswer",
        accelerator: "CommandOrControl+1",
      }),
    );

    await user.click(screen.getByRole("button", { name: /Lab Verifikasi/ }));
    await user.click(await screen.findByRole("button", { name: "Uji Status Overlay" }));
    expect(await screen.findByTestId("spike1-report")).toHaveTextContent(/SharingNone/i);
    await user.click(screen.getByRole("button", { name: "Cek Izin (Tanpa Dialog)" }));
    expect(await screen.findByTestId("spike2-permission")).toHaveTextContent(/Izin Tersedia/i);
    await user.click(screen.getByRole("button", { name: "Mulai Tangkap Audio Sistem" }));
    expect(await screen.findByRole("button", { name: "Hentikan Audio Sistem" })).toBeInTheDocument();

    await user.click(inDrawer().getByRole("radio", { name: "English" }));
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeInTheDocument();
    await user.click(inDrawer().getByRole("radio", { name: "Indonesia" }));
    expect(await screen.findByRole("heading", { name: "Pengaturan" })).toBeInTheDocument();
  });

  it("runs what you type in the command palette and closes panels with Escape", async () => {
    mockCommands();
    const user = userEvent.setup();
    render(<MainApp />);
    await screen.findByRole("heading", { name: "Semua siap." });

    await user.keyboard("{Meta>}k{/Meta}");
    const palette = screen.getByRole("dialog", { name: "Perintah" });
    await user.type(within(palette).getByRole("combobox"), "peng{Enter}");
    expect(screen.queryByRole("dialog", { name: "Perintah" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Pengaturan" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(await screen.findByRole("dialog", { name: "Cek audio" })).toBeInTheDocument();
    await user.keyboard("{Meta>}k{/Meta}");
    expect(screen.queryByRole("dialog", { name: "Perintah" })).not.toBeInTheDocument();
  });

  it("shows saved answers per session and deletes one only after the undo window", async () => {
    let sessions: SessionSummary_Serialize[] = [
      { id: "s-new", title: "Newest", started_at_ms: 2000, ended_at_ms: 2500, stt_provider: "elevenlabs", turn_count: 2 },
      { id: "s-old", title: "Older", started_at_ms: 1000, ended_at_ms: 1500, stt_provider: "elevenlabs", turn_count: 1 },
    ];
    const answers: Record<string, SavedAnswer[]> = {
      "s-new": [{ id: "a1", session_id: "s-new", question: "Newest question", text: "Newest answer", provider: "anthropic", first_token_ms: 800 }],
      "s-old": [],
    };
    const listAnswers = vi.fn(({ sessionId }: { sessionId: string }) => answers[sessionId] ?? []);
    const remove = vi.fn(({ sessionId }: { sessionId: string }) => {
      sessions = sessions.filter((session) => session.id !== sessionId);
      return true;
    });
    mockCommands({
      listSavedSessions: () => sessions,
      listSessionAnswers: listAnswers,
      deleteSavedSession: remove,
    });
    const user = userEvent.setup();
    render(<MainApp />);
    await nav(user, "Riwayat");

    const history = await screen.findByTestId("answer-history");
    expect(await within(history).findByText("Newest answer")).toBeInTheDocument();
    expect(history).toHaveTextContent("Token pertama 0.8 dtk");

    await user.click(screen.getByRole("button", { name: /^Older/ }));
    expect(await screen.findByText("Belum ada jawaban tersimpan di sesi ini.")).toBeInTheDocument();
    expect(screen.queryByText("Newest answer")).not.toBeInTheDocument();
    expect(listAnswers).toHaveBeenLastCalledWith({ sessionId: "s-old" });

    await user.click(screen.getByRole("button", { name: "Hapus sesi Older" }));
    expect(screen.queryByRole("button", { name: /^Older/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(screen.getByRole("button", { name: /^Older/ })).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await user.click(screen.getByRole("button", { name: "Hapus sesi Older" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6100);
      });
      expect(remove).toHaveBeenCalledWith({ sessionId: "s-old" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a session error from the backend and lets it be dismissed", async () => {
    const live: SessionStatus_Serialize = {
      ...createIdleSession(),
      phase: "Active",
      session_id: "s1",
      title: "Interview",
      started_at_ms: 1000,
      mic_connection: "Connected",
      system_connection: "Connected",
    };
    mockCommands({ getSessionStatus: () => live });
    const user = userEvent.setup();
    render(<MainApp />);
    await screen.findByRole("heading", { name: /Sesi berjalan/ });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    const failed = { ...live, system_connection: "Error" as const, error: "ElevenLabs closed the stream (code 1008): quota exceeded" };
    await act(async () => {
      await events.sessionStateEvent.emit(failed);
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("quota exceeded");

    await user.click(screen.getByRole("button", { name: "Tutup" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // A different failure is not hidden by the earlier dismissal.
    await act(async () => {
      await events.sessionStateEvent.emit({ ...failed, error: "Your microphone stopped transcribing unexpectedly." });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("microphone stopped");
  });

  it("still loads sessions and shows the Keychain error when the Keychain refuses access", async () => {
    mockCommands({
      getSecretKeyStatus: () => {
        throw { kind: "Storage", message: "Failed to read secret from Keychain: User canceled. Choose Always Allow." };
      },
      listSavedSessions: () => [
        { id: "s-1", title: "Saved interview", started_at_ms: 1000, ended_at_ms: 1500, stt_provider: "elevenlabs", turn_count: 1 },
      ],
    });
    const user = userEvent.setup();
    render(<MainApp />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Always Allow");
    await nav(user, "Riwayat");
    expect(await screen.findByRole("button", { name: /^Saved interview/ })).toBeInTheDocument();
  });
});
