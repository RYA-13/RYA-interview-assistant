import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  events,
  mockCommands,
  type AnswerState_Serialize as AnswerState,
  type OverlayState,
  type SessionStatus_Serialize,
  type ShortcutBindingStatus_Serialize,
} from "../bindings";
import { setAppLanguage } from "../i18n";
import { OverlayApp } from "./OverlayApp";

const DEFAULT_SHORTCUTS: ShortcutBindingStatus_Serialize[] = [
  {
    action: "ToggleOverlay",
    accelerator: "CommandOrControl+Backslash",
    registered: true,
    error: null,
  },
  {
    action: "ToggleClickThrough",
    accelerator: "CommandOrControl+Shift+I",
    registered: true,
    error: null,
  },
  {
    action: "ToggleContentProtection",
    accelerator: "CommandOrControl+Shift+H",
    registered: true,
    error: null,
  },
  {
    action: "TriggerAnswer",
    accelerator: "CommandOrControl+Shift+1",
    registered: true,
    error: null,
  },
];

const IDLE_SESSION: SessionStatus_Serialize = {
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

describe("OverlayApp", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await setAppLanguage("id");
  });

  it("shows stealth protected pill, streams live transcripts, and hides overlay on click", async () => {
    const state: OverlayState = {
      visible: true,
      click_through: false,
      content_protected: true,
      always_on_top: true,
      x: 900,
      y: 48,
      width: 440,
      height: 300,
    };
    const setVisibleSpy = vi.fn(({ visible }: { visible: boolean }) => ({ ...state, visible }));

    mockCommands({
      getOverlayState: () => state,
      getShortcutBindings: () => DEFAULT_SHORTCUTS,
      getSystemAudioSpikeStatus: () => ({
        capturing: false,
        buffers_received: 0,
        samples_received: 0,
        last_rms: 0,
        last_peak: 0,
        sample_rate_hz: 16000,
        channels: 1,
        backend: "ScreenCaptureKit (macOS)",
        error: null,
      }),
      getSessionStatus: () => IDLE_SESSION,
      setOverlayVisible: setVisibleSpy,
    });

    const user = userEvent.setup();
    render(<OverlayApp />);

    expect(await screen.findByTestId("overlay-stealth-pill")).toHaveTextContent(
      "Proteksi share layar aktif",
    );

    // Stream live interviewer & user turns
    await act(async () => {
      await events.transcriptTurnCommittedEvent.emit({
        id: "t1",
        session_id: "s1",
        seq: 1,
        speaker: "Interviewer",
        text: "Why do you want to join our team?",
        created_at_ms: 1000,
      });
      await events.transcriptPartialEvent.emit({
        session_id: "s1",
        speaker: "You",
        text: "I enjoy building low-latency",
        updated_at_ms: 1100,
      });
    });

    const feed = await screen.findByTestId("overlay-transcript-feed");
    expect(feed).toHaveTextContent("Pewawancara");
    expect(feed).toHaveTextContent("Why do you want to join our team?");
    expect(feed).toHaveTextContent("Anda");
    expect(feed).toHaveTextContent("I enjoy building low-latency");

    const hideBtn = screen.getByRole("button", { name: /Sembunyikan overlay/i });
    await user.click(hideBtn);
    await waitFor(() => expect(setVisibleSpy).toHaveBeenCalledWith({ visible: false }));
  });

  it("shows a stream that stopped or lost its connection instead of leaving it silent", async () => {
    const live: SessionStatus_Serialize = {
      phase: "Active",
      session_id: "s1",
      title: "Interview",
      started_at_ms: 1000,
      mic_connection: "Connected",
      system_connection: "Connected",
      error: null,
      auto_answer: true,
      answer_language: "En",
    };
    mockCommands({
      getOverlayState: () => ({
        visible: true,
        click_through: false,
        content_protected: true,
        always_on_top: true,
        x: 900,
        y: 48,
        width: 440,
        height: 300,
      }),
      getShortcutBindings: () => DEFAULT_SHORTCUTS,
      getSystemAudioSpikeStatus: () => ({
        capturing: false,
        buffers_received: 0,
        samples_received: 0,
        last_rms: 0,
        last_peak: 0,
        sample_rate_hz: 16000,
        channels: 1,
        backend: "ScreenCaptureKit (macOS)",
        error: null,
      }),
      getSessionStatus: () => live,
      getSessionTranscript: () => [],
    });

    render(<OverlayApp />);
    await screen.findByTestId("overlay-stealth-pill");
    expect(screen.queryByTestId("overlay-session-error")).not.toBeInTheDocument();

    await act(async () => {
      await events.sessionStateEvent.emit({
        ...live,
        system_connection: "Error",
        error: "The interviewer audio stopped transcribing unexpectedly. Stop the session and start it again.",
      });
    });

    expect(await screen.findByTestId("overlay-session-error")).toHaveTextContent(
      "The interviewer audio stopped transcribing unexpectedly",
    );

    await act(async () => {
      await events.sessionStateEvent.emit({ ...live, error: null });
    });
    await waitFor(() => expect(screen.queryByTestId("overlay-session-error")).not.toBeInTheDocument());
  });

  it("shows unverified pill if initial load fails and warns honestly when click-through shortcut is unregistered", async () => {
    mockCommands({
      getOverlayState: () => {
        throw new Error("IPC offline");
      },
    });

    const { unmount } = render(<OverlayApp />);
    expect(await screen.findByTestId("overlay-stealth-pill")).toHaveTextContent(
      "Proteksi belum terverifikasi",
    );
    unmount();

    const unregisteredShortcuts = DEFAULT_SHORTCUTS.map((s) =>
      s.action === "ToggleClickThrough"
        ? { ...s, registered: false, error: "Taken by OS" }
        : s,
    );

    mockCommands({
      getOverlayState: () => ({
        visible: true,
        click_through: true,
        content_protected: false,
        always_on_top: true,
        x: 900,
        y: 48,
        width: 440,
        height: 300,
      }),
      getShortcutBindings: () => unregisteredShortcuts,
      getSystemAudioSpikeStatus: () => ({
        capturing: false,
        buffers_received: 0,
        samples_received: 0,
        last_rms: 0,
        last_peak: 0,
        sample_rate_hz: 16000,
        channels: 1,
        backend: "ScreenCaptureKit (macOS)",
        error: null,
      }),
      getSessionStatus: () => IDLE_SESSION,
    });

    render(<OverlayApp />);
    expect(await screen.findByTestId("overlay-stealth-pill")).toHaveTextContent(
      "TERLIHAT di share layar",
    );
    const banner = await screen.findByTestId("overlay-clickthrough-banner");
    expect(banner).toHaveTextContent(/matikan dari jendela utama/i);
    expect(screen.queryByRole("button", { name: /Sembunyikan overlay/i })).not.toBeInTheDocument();
  });
});

const IDLE_ANSWER: AnswerState = {
  id: "",
  session_id: "",
  question: "",
  text: "",
  phase: "Idle",
  error: null,
  revision: 0,
};

function answerState(overrides: Partial<AnswerState> = {}): AnswerState {
  return {
    id: "a1",
    session_id: "s1",
    question: "Why do you want to join our team?",
    text: "",
    phase: "Streaming",
    error: null,
    revision: 1,
    ...overrides,
  };
}

function overlayBase(extra: Parameters<typeof mockCommands>[0] = {}) {
  return {
    getOverlayState: () => ({
      visible: true,
      click_through: false,
      content_protected: true,
      always_on_top: true,
      x: 900,
      y: 48,
      width: 440,
      height: 300,
    }),
    getShortcutBindings: () => DEFAULT_SHORTCUTS,
    getSystemAudioSpikeStatus: () => ({
      capturing: false,
      buffers_received: 0,
      samples_received: 0,
      last_rms: 0,
      last_peak: 0,
      sample_rate_hz: 16000,
      channels: 1,
      backend: "ScreenCaptureKit (macOS)",
      error: null,
    }),
    getSessionStatus: () => IDLE_SESSION,
    getAnswerState: () => IDLE_ANSWER,
    ...extra,
  };
}

const emitAnswer = (state: AnswerState) =>
  act(async () => {
    await events.answerStateEvent.emit(state);
  });

describe("OverlayApp answer streaming", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await setAppLanguage("id");
  });

  it("shows a ready hint with the shortcut before any answer", async () => {
    mockCommands(overlayBase());
    render(<OverlayApp />);
    const panel = await screen.findByTestId("overlay-answer-panel");
    await waitFor(() => expect(panel).toHaveTextContent("⌘⇧1 meminta jawaban"));
    expect(screen.getByTestId("overlay-answer-phase")).toHaveTextContent("Siap");
    // Keys keep their place, so the hand learns them; they are only unavailable.
    expect(screen.queryByRole("button", { name: /^Batal/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Ulangi/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pendek" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Akhiri sesi…" })).not.toBeInTheDocument();
  });

  it("starts from the button, streams tokens with progress, and completes", async () => {
    const start = vi.fn(({ retry }: { retry: boolean }) => {
      expect(retry).toBe(false);
      return answerState({ revision: 1 });
    });
    mockCommands(overlayBase({ startAnswer: start }));
    const user = userEvent.setup();
    render(<OverlayApp />);

    await user.click(await screen.findByRole("button", { name: /^Jawab/ }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));

    expect(await screen.findByTestId("overlay-answer-phase")).toHaveTextContent("Menulis");
    expect(screen.getByTestId("overlay-answer-panel")).toHaveTextContent("sedang menyusun");
    expect(screen.getByTestId("overlay-answer-question")).toHaveTextContent(
      "Why do you want to join our team?",
    );

    await emitAnswer(answerState({ revision: 2, text: "I admire" }));
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("I admire");
    await emitAnswer(answerState({ revision: 3, text: "I admire your mission." }));
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("I admire your mission.");

    await emitAnswer(answerState({ revision: 4, text: "I admire your mission.", phase: "Complete" }));
    expect(screen.getByTestId("overlay-answer-phase")).toHaveTextContent("Selesai");
    expect(screen.getByRole("button", { name: /^Ulangi/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /^Jawab/ })).toBeEnabled();
  });

  it("leaves starting an answer to the backend when the TriggerAnswer shortcut fires", async () => {
    const start = vi.fn(() => answerState());
    mockCommands(overlayBase({ startAnswer: start }));
    render(<OverlayApp />);
    await screen.findByTestId("overlay-answer-panel");
    await waitFor(() => expect(screen.getByTestId("overlay-answer-phase")).toHaveTextContent("Siap"));

    await act(async () => {
      await events.shortcutTriggeredEvent.emit({
        action: "TriggerAnswer",
        accelerator: "CommandOrControl+Shift+1",
        timestamp_ms: null,
      });
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("cancels a streaming answer and keeps the partial text", async () => {
    const cancel = vi.fn(() => answerState({ revision: 3, text: "Partial", phase: "Cancelled" }));
    mockCommands(
      overlayBase({
        getAnswerState: () => answerState({ revision: 2, text: "Partial" }),
        cancelAnswer: cancel,
      }),
    );
    const user = userEvent.setup();
    render(<OverlayApp />);

    await user.click(await screen.findByRole("button", { name: /^Batal/ }));
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("overlay-answer-phase")).toHaveTextContent("Dibatalkan");
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("Partial");
    expect(screen.getByText(/Jawaban sebagian di atas tetap disimpan/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Batal/ })).not.toBeInTheDocument();
  });

  it("retries the same question and shows failures with a retry path", async () => {
    const start = vi.fn(({ retry }: { retry: boolean }) =>
      retry
        ? answerState({ id: "a2", revision: 1, text: "" })
        : answerState({ revision: 1 }),
    );
    mockCommands(
      overlayBase({
        getAnswerState: () =>
          answerState({ revision: 2, phase: "Failed", error: "API key rejected (401)" }),
        startAnswer: start,
      }),
    );
    const user = userEvent.setup();
    render(<OverlayApp />);

    expect(await screen.findByTestId("overlay-answer-error")).toHaveTextContent(
      "API key rejected (401)",
    );
    expect(screen.getByTestId("overlay-answer-phase")).toHaveTextContent("Gagal");

    await user.click(screen.getByRole("button", { name: /^Ulangi/ }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ retry: true, style: null }));
    await waitFor(() =>
      expect(screen.getByTestId("overlay-answer-phase")).toHaveTextContent("Menulis"),
    );
    expect(screen.queryByTestId("overlay-answer-error")).not.toBeInTheDocument();
    expect(screen.getByTestId("overlay-answer-question")).toHaveTextContent(
      "Why do you want to join our team?",
    );
  });

  it("surfaces a rejected start command and re-enables the button", async () => {
    const start = vi.fn().mockRejectedValue({ kind: "InvalidInput", message: "No transcript yet" });
    mockCommands(overlayBase({ startAnswer: start }));
    const user = userEvent.setup();
    render(<OverlayApp />);

    await user.click(await screen.findByRole("button", { name: /^Jawab/ }));
    expect(await screen.findByTestId("overlay-answer-command-error")).toHaveTextContent(
      "No transcript yet",
    );
    expect(screen.getByRole("button", { name: /^Jawab/ })).toBeEnabled();
  });

  it("ignores stale revisions and late events from a replaced answer", async () => {
    mockCommands(overlayBase());
    render(<OverlayApp />);
    await waitFor(() => expect(screen.getByTestId("overlay-answer-phase")).toHaveTextContent("Siap"));

    await emitAnswer(answerState({ id: "a1", revision: 3, text: "Newest text" }));
    await emitAnswer(answerState({ id: "a1", revision: 2, text: "Older text" }));
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("Newest text");

    await emitAnswer(answerState({ id: "a2", revision: 1, question: "Second question", text: "Fresh" }));
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("Fresh");

    await emitAnswer(answerState({ id: "a1", revision: 9, text: "Late from a1", phase: "Complete" }));
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("Fresh");
    expect(screen.getByTestId("overlay-answer-phase")).toHaveTextContent("Menulis");
  });

  it("does not let a slow initial read overwrite newer streamed tokens", async () => {
    let release: (state: AnswerState) => void = () => {};
    const initial = new Promise<AnswerState>((resolve) => {
      release = resolve;
    });
    mockCommands(overlayBase({ getAnswerState: () => initial }));
    render(<OverlayApp />);
    await screen.findByTestId("overlay-answer-panel");

    await emitAnswer(answerState({ revision: 5, text: "Live tokens" }));
    await act(async () => {
      release(answerState({ revision: 2, text: "Stale snapshot" }));
    });
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("Live tokens");
  });

  const live: SessionStatus_Serialize = {
    ...IDLE_SESSION,
    phase: "Active",
    session_id: "s1",
    mic_connection: "Connected",
    system_connection: "Connected",
    auto_answer: true,
    answer_language: "En",
  };

  const speak = () =>
    act(async () => {
      await events.transcriptPartialEvent.emit({ session_id: "s1", speaker: "You", text: "Well, in my last", updated_at_ms: 1 });
    });

  it("keeps the answer you are reading while you speak, and offers the new one", async () => {
    mockCommands(overlayBase({ getSessionStatus: () => live, getSessionTranscript: () => [] }));
    const user = userEvent.setup();
    render(<OverlayApp />);
    await screen.findByRole("switch", { name: "Otomatis" });

    await emitAnswer(answerState({ id: "a1", revision: 1, text: "First answer.", phase: "Complete" }));
    await speak();
    await emitAnswer(answerState({ id: "a2", revision: 1, question: "Second question", text: "Second answer." }));

    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("First answer.");
    expect(screen.getByText("Pertanyaan baru: Second question")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Lihat" }));
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("Second answer.");

    await user.click(screen.getByRole("button", { name: "Sebelumnya" }));
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("First answer.");
    await user.click(screen.getByRole("button", { name: "Terbaru" }));
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("Second answer.");
  });

  it("shows an answer you asked for right away, even while you speak", async () => {
    mockCommands(overlayBase({ getSessionStatus: () => live, getSessionTranscript: () => [] }));
    render(<OverlayApp />);
    await screen.findByRole("switch", { name: "Otomatis" });

    await emitAnswer(answerState({ id: "a1", revision: 1, text: "First answer.", phase: "Complete" }));
    await speak();
    await act(async () => {
      await events.shortcutTriggeredEvent.emit({ action: "TriggerAnswer", accelerator: "x", timestamp_ms: null });
    });
    await emitAnswer(answerState({ id: "a2", revision: 1, text: "Asked for." }));
    expect(screen.getByTestId("overlay-answer-text")).toHaveTextContent("Asked for.");
  });

  it("asks for the same answer shorter or as points, only while the session runs", async () => {
    const start = vi.fn(() => answerState({ id: "a2", revision: 1 }));
    mockCommands(overlayBase({
      getSessionStatus: () => live,
      getSessionTranscript: () => [],
      getAnswerState: () => answerState({ revision: 2, text: "Long answer.", phase: "Complete" }),
      startAnswer: start,
    }));
    const user = userEvent.setup();
    render(<OverlayApp />);

    const shorter = await screen.findByRole("button", { name: "Pendek" });
    await waitFor(() => expect(shorter).toBeEnabled());
    await user.click(shorter);
    expect(start).toHaveBeenLastCalledWith({ retry: false, style: "Short" });

    await emitAnswer(answerState({ id: "a2", revision: 2, text: "Short.", phase: "Complete" }));
    await user.click(screen.getByRole("button", { name: "Poin" }));
    expect(start).toHaveBeenLastCalledWith({ retry: false, style: "Bullets" });
  });

  it("ends the session from the overlay only after confirming", async () => {
    const stop = vi.fn(() => IDLE_SESSION);
    mockCommands(overlayBase({
      getSessionStatus: () => live,
      getSessionTranscript: () => [],
      stopInterviewSession: stop,
    }));
    const user = userEvent.setup();
    render(<OverlayApp />);

    await user.click(await screen.findByRole("button", { name: "Akhiri sesi…" }));
    expect(stop).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Lanjutkan sesi" }));
    expect(screen.queryByTestId("overlay-end-confirm")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Akhiri sesi…" }));
    await user.click(screen.getByRole("button", { name: "Akhiri sesi" }));
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Akhiri sesi…" })).not.toBeInTheDocument();
  });

  it("says in plain words what broke and keeps the raw detail", async () => {
    mockCommands(overlayBase({
      getSessionStatus: () => ({
        ...live, system_connection: "Error", error: "The interviewer audio stopped transcribing unexpectedly.",
      }),
      getSessionTranscript: () => [],
    }));
    render(<OverlayApp />);

    const problem = await screen.findByTestId("overlay-session-error");
    expect(problem).toHaveTextContent("Suara pewawancara tidak terbaca");
    expect(problem).toHaveTextContent("stopped transcribing unexpectedly");
    expect(screen.getByTestId("overlay-state")).toHaveTextContent("Bermasalah");
  });

  it("switches automatic replies during a session", async () => {
    const set = vi.fn(({ enabled }: { enabled: boolean }) => ({ ...live, auto_answer: enabled }));
    mockCommands(overlayBase({ getSessionStatus: () => live, getSessionTranscript: () => [], setAutoAnswer: set }));
    const user = userEvent.setup();
    render(<OverlayApp />);

    const toggle = await screen.findByRole("switch", { name: "Otomatis" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(set).toHaveBeenCalledWith({ enabled: false });
  });

  it("explains a known failure and keeps the raw detail", async () => {
    mockCommands(
      overlayBase({
        getAnswerState: () => answerState({ revision: 2, phase: "Failed", error: "No interviewer speech has been transcribed yet." }),
      }),
    );
    render(<OverlayApp />);
    expect(await screen.findByTestId("overlay-answer-error")).toHaveTextContent("Belum ada pertanyaan terdengar.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("localizes the panel in English", async () => {
    await setAppLanguage("en");
    mockCommands(
      overlayBase({ getAnswerState: () => answerState({ revision: 2, text: "Hello", phase: "Complete" }) }),
    );
    render(<OverlayApp />);
    expect(await screen.findByRole("button", { name: /^Retry/ })).toBeInTheDocument();
    expect(screen.getByTestId("overlay-answer-phase")).toHaveTextContent("Done");
  });
});
