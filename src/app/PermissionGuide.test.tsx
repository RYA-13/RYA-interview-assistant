import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockCommands, type PermissionStatus } from "../bindings";
import { setAppLanguage } from "../i18n";
import { missingPermissions, PermissionGuide } from "./PermissionGuide";

const ALL_GRANTED: PermissionStatus = {
  screen_recording: "Granted",
  microphone: "Granted",
  speech_recognition: "NotDetermined",
  speech_required: false,
};

describe("missingPermissions", () => {
  it("lists only blocking permissions, ignoring ones macOS will still ask for", () => {
    expect(missingPermissions(ALL_GRANTED)).toEqual([]);
    expect(
      missingPermissions({ ...ALL_GRANTED, screen_recording: "Denied", microphone: "NotDetermined" }),
    ).toEqual([{ pane: "ScreenRecording", state: "Denied" }]);
  });

  it("only cares about Speech Recognition when Apple Speech is the engine", () => {
    const denied = { ...ALL_GRANTED, speech_recognition: "Denied" } as const;
    expect(missingPermissions(denied)).toEqual([]);
    expect(missingPermissions({ ...denied, speech_required: true })).toEqual([
      { pane: "SpeechRecognition", state: "Denied" },
    ]);
  });
});

describe("PermissionGuide", () => {
  beforeEach(async () => {
    await setAppLanguage("en");
  });

  it("stays out of the way when everything is allowed", async () => {
    const status = vi.fn(() => ALL_GRANTED);
    mockCommands({ getPermissionStatus: status });
    render(<PermissionGuide />);
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(screen.queryByTestId("permission-guide")).not.toBeInTheDocument();
  });

  it("stays hidden when the status cannot be read", async () => {
    mockCommands({
      getPermissionStatus: () => {
        throw new Error("no ipc");
      },
    });
    render(<PermissionGuide />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("permission-guide")).not.toBeInTheDocument();
  });

  it("deep-links to the Screen Recording pane, then offers a restart once it is granted", async () => {
    let status: PermissionStatus = { ...ALL_GRANTED, screen_recording: "Denied" };
    const openSettings = vi.fn(() => null);
    const restart = vi.fn(() => null);
    mockCommands({
      getPermissionStatus: () => status,
      openPrivacySettings: openSettings,
      restartApp: restart,
    });
    const user = userEvent.setup();
    render(<PermissionGuide />);

    const guide = await screen.findByTestId("permission-guide");
    expect(guide).toHaveTextContent("Screen & system audio recording");
    expect(guide).toHaveTextContent("Not allowed");
    expect(guide).toHaveTextContent("quit and reopen RYA");
    await user.click(screen.getByRole("button", { name: "Open System Settings" }));
    await waitFor(() => expect(openSettings).toHaveBeenCalledWith({ pane: "ScreenRecording" }));

    // The user flips the switch in System Settings and comes back.
    status = { ...ALL_GRANTED };
    window.dispatchEvent(new Event("focus"));
    await user.click(await screen.findByRole("button", { name: "Restart RYA" }));
    await waitFor(() => expect(restart).toHaveBeenCalled());
  });

  it("shows a refused microphone without a settings link when macOS blocks it", async () => {
    mockCommands({ getPermissionStatus: () => ({ ...ALL_GRANTED, microphone: "Restricted" }) });
    render(<PermissionGuide />);
    const guide = await screen.findByTestId("permission-guide");
    expect(guide).toHaveTextContent("Blocked by the system");
    expect(screen.queryByRole("button", { name: "Open System Settings" })).not.toBeInTheDocument();
  });

  it("asks macOS for Screen Recording, so RYA appears in the list, then offers a restart", async () => {
    const request = vi.fn(() => ({
      supported: true, granted: false, display_count: 0, target_sample_rate_hz: 16000,
      target_channels: 1, backend: "test", detail: "",
    }));
    mockCommands({
      getPermissionStatus: () => ({ ...ALL_GRANTED, screen_recording: "Denied" }),
      requestSystemAudioPermission: request,
    });
    const user = userEvent.setup();
    render(<PermissionGuide />);

    expect(screen.queryByRole("button", { name: "Restart RYA" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Request access" }));
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "Restart RYA" })).toBeInTheDocument();
  });
});
