import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  events,
  mockCommands,
  type CandidateProfile_Serialize,
  type OverlayDiagnosticReport_Serialize,
  type OverlayState,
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
  };
}

describe("MainApp", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await setAppLanguage("id");
  });

  it("manages ElevenLabs Keychain, starts/stops live session, and streams live transcript events", async () => {
    let keyStatus: SecretKeyStatus = {
      provider: "ElevenLabs",
      configured: false,
      source: "None",
    };
    let sessionStatus = createIdleSession();
    const sessions: SessionSummary_Serialize[] = [];
    const turnsBySession: Record<string, TranscriptTurn[]> = {};

    const saveKeySpy = vi.fn(({ secret }: { secret: string }) => {
      expect(secret).toBe("xi-test-key");
      keyStatus = { provider: "ElevenLabs", configured: true, source: "Keychain" };
      return keyStatus;
    });

    const startSessionSpy = vi.fn(({ title }: { title: string | null }) => {
      sessionStatus = {
        phase: "Active",
        session_id: "sess-1",
        title: title ?? "Interview Session",
        started_at_ms: 1000,
        mic_connection: "Connected",
        system_connection: "Connected",
        error: null,
      };
      sessions.unshift({
        id: "sess-1",
        title: sessionStatus.title!,
        started_at_ms: 1000,
        ended_at_ms: null,
        stt_provider: "elevenlabs",
        turn_count: 0,
      });
      turnsBySession["sess-1"] = [];
      return sessionStatus;
    });

    const stopSessionSpy = vi.fn(() => {
      sessionStatus = createIdleSession();
      return sessionStatus;
    });

    mockCommands({
      getOverlayState: () => createDefaultOverlayState(),
      getShortcutBindings: () => createAllShortcuts(),
      getSystemAudioSpikeStatus: () => createDefaultAudioStatus(),
      getSecretKeyStatus: () => keyStatus,
      saveSecretKey: saveKeySpy,
      getSessionStatus: () => sessionStatus,
      listSavedSessions: () => [...sessions],
      listSessionAnswers: () => [],
      getSessionTranscript: ({ sessionId }) => turnsBySession[sessionId] ?? [],
      startConfiguredSession: startSessionSpy,
      listAudioDevices: () => ({
        inputs: [{ id: "internal-mic", name: "Mikrofon internal" }],
        outputs: [{ id: "headphones", name: "Headphone USB" }],
      }),
      startMicrophoneCheck: () => null,
      microphoneCheckReading: () => ({ rms: 0.12, error: null }),
      stopMicrophoneCheck: () => null,
      testSpeaker: ({ deviceId }) => { expect(deviceId).toBe("headphones"); return null; },
      getAnswerState: () => ({ id: "", session_id: "", question: "", text: "", phase: "Idle", error: null, revision: 0 }),
      getCandidateProfile: () => ({ resume_text: "", resume_file_name: null, resume_format: null, job_description: "", updated_at_ms: null }),
      getProfileLimits: () => ({ max_resume_chars: 60000, max_job_description_chars: 30000, max_resume_file_bytes: 100000 }),
      stopInterviewSession: stopSessionSpy,
    });

    const user = userEvent.setup();
    render(<MainApp />);

    await user.click(screen.getByRole("button", { name: "Sesi Wawancara" }));
    expect(await screen.findByTestId("elevenlabs-key-status")).toHaveTextContent(/Belum diatur/i);

    // Save ElevenLabs API key
    await user.type(
      screen.getByPlaceholderText(/Masukkan API key ElevenLabs/i),
      "xi-test-key",
    );
    await user.click(screen.getByRole("button", { name: /Simpan ke Keychain/i }));
    await waitFor(() => expect(saveKeySpy).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("elevenlabs-key-status")).toHaveTextContent(/Tersimpan di Keychain/i);

    // Configure the session and confirm the audio check before starting.
    await user.click(screen.getByRole("button", { name: "Persiapan sesi" }));
    await user.type(screen.getByLabelText("Posisi target"), "Rust Engineer");
    await user.selectOptions(screen.getByLabelText("Bahasa lawan bicara"), "id");
    await user.selectOptions(screen.getByLabelText("Format jawaban"), "Bullets");
    await user.click(screen.getByRole("button", { name: "Lanjut" }));
    await user.click(screen.getByRole("switch", { name: "Jawaban otomatis" }));
    await user.click(screen.getByRole("button", { name: "Cek audio & mulai" }));

    const audioCheck = await screen.findByRole("dialog", { name: "Cek mikrofon & speaker" });
    expect(startSessionSpy).not.toHaveBeenCalled();
    await within(audioCheck).findByText("Suara terdeteksi");
    await user.selectOptions(within(audioCheck).getByRole("combobox", { name: "Mikrofon" }), "internal-mic");
    await user.selectOptions(within(audioCheck).getByLabelText("Speaker / output suara"), "headphones");
    await user.click(within(audioCheck).getByRole("button", { name: "Tes speaker" }));
    await within(audioCheck).findByText("Nada uji sudah diputar.");
    await user.click(within(audioCheck).getByRole("button", { name: "Mulai sesi" }));

    await waitFor(() =>
      expect(startSessionSpy).toHaveBeenCalledWith({
        title: "Rust Engineer",
        interviewerLanguage: "id",
        microphoneLanguage: "en",
        microphoneId: "internal-mic",
        setup: expect.objectContaining({ mode: "Interview", answer_format: "Bullets", auto_answer: true }),
      }),
    );
    expect(await screen.findByRole("button", { name: /Akhiri Sesi/i })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // The quick start button on the transcript page keeps automatic replies on.
    await user.click(screen.getByRole("button", { name: /Akhiri Sesi/i }));
    await user.click(await screen.findByRole("button", { name: "Mulai Sesi Live" }));
    const quickCheck = await screen.findByRole("dialog", { name: "Cek mikrofon & speaker" });
    await within(quickCheck).findByText("Suara terdeteksi");
    await user.click(within(quickCheck).getByRole("button", { name: "Mulai sesi" }));
    await waitFor(() => expect(startSessionSpy).toHaveBeenCalledTimes(2));
    expect(startSessionSpy.mock.calls[1][0]).toEqual(
      expect.objectContaining({ setup: expect.objectContaining({ auto_answer: true }) }),
    );
    expect(await screen.findByRole("button", { name: /Akhiri Sesi/i })).toBeInTheDocument();

    // Emit partial + committed transcript events from Rust
    await act(async () => {
      await events.transcriptPartialEvent.emit({
        session_id: "sess-1",
        speaker: "Interviewer",
        text: "Apa pengalaman Anda dengan",
        updated_at_ms: 1100,
      });
    });
    // The live transcript is shown only in the overlay, not in the main window.
    expect(await screen.findByTestId("live-in-overlay")).toBeInTheDocument();
    expect(screen.queryByTestId("main-transcript-feed")).not.toBeInTheDocument();

    await act(async () => {
      await events.transcriptTurnCommittedEvent.emit({
        id: "turn-1",
        session_id: "sess-1",
        seq: 1,
        speaker: "Interviewer",
        text: "Apa pengalaman Anda dengan Rust async?",
        created_at_ms: 1200,
      });
    });
    expect(screen.queryByText(/Apa pengalaman Anda dengan Rust async\?/i)).not.toBeInTheDocument();

    // Stop live session
    await user.click(screen.getByRole("button", { name: /Akhiri Sesi/i }));
    await waitFor(() => expect(stopSessionSpy).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: /Mulai Sesi Live/i })).toBeInTheDocument();
    // Once the session has ended, the saved transcript is readable in the main window.
    expect(await screen.findByTestId("main-transcript-feed")).toHaveTextContent(/Rust async/);
  });

  it("keeps uploaded session context across reloads and completes an offline practice", async () => {
    mockCommands({
      getOverlayState: createDefaultOverlayState,
      getShortcutBindings: createAllShortcuts,
      getSystemAudioSpikeStatus: createDefaultAudioStatus,
      getSecretKeyStatus: ({ provider }) => ({ provider, configured: false, source: "None" }),
      getSessionStatus: createIdleSession,
      listSavedSessions: () => [],
      getCandidateProfile: () => ({
        resume_text: "", resume_file_name: null, resume_format: null, job_description: "", updated_at_ms: null,
      }),
      getProfileLimits: () => ({ max_resume_chars: 60000, max_job_description_chars: 30000 }),
    });

    const user = userEvent.setup();
    const app = render(<MainApp />);
    await user.click(screen.getByRole("radio", { name: /Diskusi klien/ }));
    await user.type(screen.getByLabelText("Nama perusahaan"), "Studio RYA");
    await user.selectOptions(screen.getByLabelText("Bahasa Anda dan keluaran AI"), "id");
    await user.click(screen.getByRole("button", { name: "Lanjut" }));
    await user.type(screen.getByLabelText("Instruksi khusus"), "Konfirmasi lingkup pekerjaan.");
    const input = app.container.querySelectorAll<HTMLInputElement>('input[type="file"]')[1];
    await user.upload(input, new File(["Jadwal dan ruang lingkup."], "bank-klien.txt", { type: "text/plain" }));
    expect(await screen.findByText("bank-klien.txt")).toBeVisible();

    app.unmount();
    render(<MainApp />);
    expect(screen.getByLabelText("Nama perusahaan")).toHaveValue("Studio RYA");
    expect(screen.getByRole("radio", { name: /Diskusi klien/ })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Lanjut" }));
    expect(screen.getByLabelText("Instruksi khusus")).toHaveValue("Konfirmasi lingkup pekerjaan.");
    expect(await screen.findByText("bank-klien.txt")).toBeVisible();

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

  it("handles overlay toggles, 9-action shortcut rebinding, Spike 1/2 diagnostics, and ID/EN switch", async () => {
    let overlay = createDefaultOverlayState();
    let shortcuts = createAllShortcuts();
    let audioStatus = createDefaultAudioStatus();

    const toggleVisibleSpy = vi.fn(() => {
      overlay = { ...overlay, visible: !overlay.visible };
      return overlay;
    });
    const toggleClickThroughSpy = vi.fn(() => {
      overlay = { ...overlay, click_through: !overlay.click_through };
      return overlay;
    });
    const toggleProtectedSpy = vi.fn(() => {
      overlay = { ...overlay, content_protected: !overlay.content_protected };
      return overlay;
    });
    const updateShortcutSpy = vi.fn(
      ({ action, accelerator }: { action: ShortcutAction; accelerator: string }) => {
        shortcuts = shortcuts.map((item) =>
          item.action === action ? { ...item, accelerator } : item,
        );
        return shortcuts;
      },
    );

    const probeReport: OverlayDiagnosticReport_Serialize = {
      overlay_exists: true,
      visible: true,
      decorated: false,
      always_on_top: true,
      content_protected: true,
      click_through: false,
      os_content_protected: true,
      os_ignores_mouse_events: false,
      os_transparent: true,
      macos_private_api_enabled: true,
      platform: "macos",
      notes: "ok",
    };

    const permissionStatus: SystemAudioPermissionStatus = {
      supported: true,
      granted: true,
      display_count: 1,
      target_sample_rate_hz: 16000,
      target_channels: 1,
      backend: "ScreenCaptureKit (macOS)",
      detail: "Ready",
    };

    mockCommands({
      getOverlayState: () => overlay,
      getShortcutBindings: () => shortcuts,
      getSystemAudioSpikeStatus: () => audioStatus,
      getSecretKeyStatus: () => ({ provider: "ElevenLabs", configured: false, source: "None" }),
      getSessionStatus: () => createIdleSession(),
      listSavedSessions: () => [],
      toggleOverlayVisible: toggleVisibleSpy,
      toggleOverlayClickThrough: toggleClickThroughSpy,
      toggleOverlayContentProtected: toggleProtectedSpy,
      updateShortcutBinding: updateShortcutSpy,
      probeOverlayCapabilities: () => probeReport,
      probeSystemAudioPermission: () => permissionStatus,
      startSystemAudioSpike: () => {
        audioStatus = { ...audioStatus, capturing: true, buffers_received: 3, samples_received: 960 };
        return audioStatus;
      },
      stopSystemAudioSpike: () => {
        audioStatus = { ...audioStatus, capturing: false };
        return audioStatus;
      },
    });

    const user = userEvent.setup();
    render(<MainApp />);

    // Switch to Overlay & Shortcuts tab
    await user.click(await screen.findByRole("button", { name: /Overlay & Shortcut/i }));

    const visibleBtn = await screen.findByRole("button", { name: /Tampilkan Overlay/i });
    const clickThroughBtn = screen.getByRole("button", { name: /Mode Tembus Klik/i });
    const stealthBtn = screen.getByRole("button", { name: /Sembunyikan dari Screen Share/i });

    await user.click(visibleBtn);
    await waitFor(() => expect(toggleVisibleSpy).toHaveBeenCalledTimes(1));
    expect(visibleBtn).toHaveAttribute("aria-pressed", "false");

    await user.click(clickThroughBtn);
    await waitFor(() => expect(toggleClickThroughSpy).toHaveBeenCalledTimes(1));
    expect(clickThroughBtn).toHaveAttribute("aria-pressed", "true");

    await user.click(stealthBtn);
    await waitFor(() => expect(toggleProtectedSpy).toHaveBeenCalledTimes(1));
    expect(stealthBtn).toHaveAttribute("aria-pressed", "false");

    // Rebind TriggerAnswer by row testid (not positional index)
    const triggerRow = screen.getByTestId("shortcut-row-TriggerAnswer");
    await user.click(within(triggerRow).getByRole("button", { name: /^Ubah$/i }));
    const input = within(triggerRow).getByPlaceholderText(/CommandOrControl\+1/i);
    await user.clear(input);
    await user.type(input, "CommandOrControl+1");
    await user.click(within(triggerRow).getByRole("button", { name: /Simpan/i }));
    await waitFor(() =>
      expect(updateShortcutSpy).toHaveBeenCalledWith({
        action: "TriggerAnswer",
        accelerator: "CommandOrControl+1",
      }),
    );

    // Switch to Diagnostics Spike tab
    await user.click(screen.getByRole("button", { name: /Diagnostik Spike/i }));
    await user.click(screen.getByRole("button", { name: /Uji Status Overlay/i }));
    const report = await screen.findByTestId("spike1-report");
    expect(report).toHaveTextContent(/NSWindow SharingNone/i);

    await user.click(screen.getByRole("button", { name: /Cek Izin \(Tanpa Dialog\)/i }));
    expect(await screen.findByTestId("spike2-permission")).toHaveTextContent(/Izin Tersedia/i);

    await user.click(screen.getByRole("button", { name: /Mulai Tangkap Audio Sistem/i }));
    expect(await screen.findByRole("button", { name: /Hentikan Audio Sistem/i })).toBeInTheDocument();

    // Verify systemAudioStateEvent updates capturing state truthfully
    await act(async () => {
      await events.systemAudioStateEvent.emit({
        ...createDefaultAudioStatus(),
        capturing: false,
        error: "Stream stopped",
      });
    });
    expect(
      await screen.findByRole("button", { name: /Mulai Tangkap Audio Sistem/i }),
    ).toBeInTheDocument();

    // Switch language ID -> EN -> ID
    await user.click(screen.getByRole("button", { name: "EN" }));
    expect(await screen.findByRole("button", { name: /Spike Diagnostics/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "ID" }));
    expect(await screen.findByRole("button", { name: /Diagnostik Spike/i })).toBeInTheDocument();
  });

  it("keeps the imported resume and edited JD across tabs until explicitly saved", async () => {
    let stored: CandidateProfile_Serialize = {
      resume_text: "Old resume", resume_file_name: null, resume_format: null,
      job_description: "Existing role", updated_at_ms: 1,
    };
    const save = vi.fn();
    mockCommands({
      getOverlayState: createDefaultOverlayState,
      getShortcutBindings: createAllShortcuts,
      getSystemAudioSpikeStatus: createDefaultAudioStatus,
      getSecretKeyStatus: () => ({ provider: "ElevenLabs", configured: false, source: "None" }),
      getSessionStatus: createIdleSession,
      listSavedSessions: () => [],
      getCandidateProfile: () => stored,
      getProfileLimits: () => ({ max_resume_chars: 500, max_job_description_chars: 500 }),
      importResumeFile: () => ({
        text: "Engineer", file_name: "cv.pdf", format: "pdf", char_count: 8, word_count: 1,
        page_count: 1, warnings: ["low_text_density"],
      }),
      saveCandidateProfile: ({ input }) => {
        save(input);
        stored = { ...stored, ...input, updated_at_ms: 2 };
        return stored;
      },
    });
    const user = userEvent.setup();
    const app = render(<MainApp />);
    const openProfile = () => user.click(screen.getByRole("button", { name: "Profil" }));
    await openProfile();
    expect(await screen.findByLabelText("Teks resume")).toHaveValue("Old resume");
    await user.click(screen.getByRole("button", { name: "Impor resume" }));
    expect(await screen.findByText(/Hanya sedikit teks/)).toBeVisible();
    await user.type(screen.getByLabelText("Teks resume"), " II");
    await user.type(screen.getByLabelText("Deskripsi pekerjaan"), " II");
    await user.click(screen.getByRole("button", { name: "Sesi Wawancara" }));
    await openProfile();
    expect(screen.getByLabelText("Teks resume")).toHaveValue("Engineer II");
    expect(save).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Simpan profil" }));
    expect(await screen.findByText("Profil tersimpan di perangkat ini")).toBeVisible();
    expect(save).toHaveBeenCalledWith({ resume_text: "Engineer II", resume_file_name: "cv.pdf",
      resume_format: "pdf", job_description: "Existing role II" });
    app.unmount();
    render(<MainApp />);
    await openProfile();
    expect(await screen.findByLabelText("Deskripsi pekerjaan")).toHaveValue("Existing role II");
    expect(screen.getByLabelText("Teks resume")).toHaveValue("Engineer II");
  });
  it("shows saved answers for the selected session and opens the answer settings tab", async () => {
    const sessions: SessionSummary_Serialize[] = [
      { id: "s-new", title: "Newest", started_at_ms: 2000, ended_at_ms: 2500, stt_provider: "elevenlabs", turn_count: 2 },
      { id: "s-old", title: "Older", started_at_ms: 1000, ended_at_ms: 1500, stt_provider: "elevenlabs", turn_count: 1 },
    ];
    const answers: Record<string, SavedAnswer[]> = {
      "s-new": [{ id: "a1", session_id: "s-new", question: "Newest question", text: "Newest answer", provider: "anthropic", first_token_ms: 800 }],
      "s-old": [],
    };
    const listAnswers = vi.fn(({ sessionId }: { sessionId: string }) => answers[sessionId] ?? []);
    mockCommands({
      getOverlayState: createDefaultOverlayState,
      getShortcutBindings: createAllShortcuts,
      getSystemAudioSpikeStatus: createDefaultAudioStatus,
      getSecretKeyStatus: ({ provider }) => ({ provider, configured: false, source: "None" }),
      getSessionStatus: createIdleSession,
      listSavedSessions: () => sessions,
      getSessionTranscript: () => [],
      listSessionAnswers: listAnswers,
      getAnswerSettings: () => ({
        provider: "Anthropic", model: "", base_url: "", language: "Auto", length: "Standard",
      }),
    });
    const user = userEvent.setup();
    render(<MainApp />);

    await user.click(screen.getByRole("button", { name: "Sesi Wawancara" }));
    const history = await screen.findByTestId("answer-history");
    expect(await within(history).findByText("Newest answer")).toBeInTheDocument();
    expect(history).toHaveTextContent("Token pertama 0.8 dtk");

    await user.click(screen.getByRole("button", { name: /^Older/ }));
    expect(await within(history).findByText("Belum ada jawaban tersimpan di sesi ini.")).toBeInTheDocument();
    expect(within(history).queryByText("Newest answer")).not.toBeInTheDocument();
    expect(listAnswers).toHaveBeenLastCalledWith({ sessionId: "s-old" });

    await user.click(screen.getByRole("button", { name: "Pengaturan" }));
    expect(await screen.findByLabelText("Bahasa jawaban")).toBeVisible();
    expect(screen.getByLabelText("Provider")).toHaveValue("Anthropic");
    expect(await screen.findByLabelText("API key Anthropic (Claude)")).toBeInTheDocument();
    expect(screen.queryByLabelText("API key Google Gemini")).not.toBeInTheDocument();
  });

  it("shows a session error from the backend on the setup page and lets it be dismissed", async () => {
    const live: SessionStatus_Serialize = {
      phase: "Active",
      session_id: "s1",
      title: "Interview",
      started_at_ms: 1000,
      mic_connection: "Connected",
      system_connection: "Connected",
      error: null,
    };
    mockCommands({
      getOverlayState: createDefaultOverlayState,
      getShortcutBindings: createAllShortcuts,
      getSystemAudioSpikeStatus: createDefaultAudioStatus,
      getSecretKeyStatus: ({ provider }) => ({ provider, configured: true, source: "Keychain" }),
      getSessionStatus: () => live,
      listSavedSessions: () => [],
      getSessionTranscript: () => [],
    });
    const user = userEvent.setup();
    render(<MainApp />);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());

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
      getOverlayState: createDefaultOverlayState,
      getShortcutBindings: createAllShortcuts,
      getSystemAudioSpikeStatus: createDefaultAudioStatus,
      getSecretKeyStatus: () => {
        throw { kind: "Storage", message: "Failed to read secret from Keychain: User canceled. Choose Always Allow." };
      },
      getSessionStatus: createIdleSession,
      listSavedSessions: () => [
        { id: "s-1", title: "Saved interview", started_at_ms: 1000, ended_at_ms: 1500, stt_provider: "elevenlabs", turn_count: 1 },
      ],
      getSessionTranscript: () => [],
    });
    const user = userEvent.setup();
    render(<MainApp />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Always Allow");
    await user.click(screen.getByRole("button", { name: "Sesi Wawancara" }));
    expect(await screen.findByText("Saved interview")).toBeInTheDocument();
  });
});
