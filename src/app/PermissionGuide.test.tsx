import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockCommands, type PermissionStatus } from "../bindings";
import { setAppLanguage } from "../i18n";
import { PermissionGuide } from "./PermissionGuide";
import { missingPermissions, usePermissionStatus } from "./usePermissionStatus";

function Guide() {
  const permissions = usePermissionStatus(0);
  return <PermissionGuide permissions={permissions} />;
}

const ALL_GRANTED: PermissionStatus = {
  screen_recording: "Granted",
  microphone: "Granted",
  speech_recognition: "NotDetermined",
  speech_required: false,
};

describe("missingPermissions", () => {
  it("lists the microphone before its first request and leaves the speech prompt to session start", () => {
    expect(missingPermissions(ALL_GRANTED)).toEqual([]);
    expect(
      missingPermissions({ ...ALL_GRANTED, screen_recording: "Denied", microphone: "NotDetermined", speech_required: true }),
    ).toEqual([
      { pane: "ScreenRecording", state: "Denied" },
      { pane: "Microphone", state: "NotDetermined" },
    ]);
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
    render(<Guide />);
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(screen.queryByTestId("permission-guide")).not.toBeInTheDocument();
  });

  it("stays hidden when the status cannot be read", async () => {
    mockCommands({
      getPermissionStatus: () => {
        throw new Error("no ipc");
      },
    });
    render(<Guide />);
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
    render(<Guide />);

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
    render(<Guide />);
    const guide = await screen.findByTestId("permission-guide");
    expect(guide).toHaveTextContent("Blocked by the system");
    expect(screen.queryByRole("button", { name: "Open System Settings" })).not.toBeInTheDocument();
  });

  it("requests screen recording permission before a live session can start", async () => {
    let status: PermissionStatus = { ...ALL_GRANTED, screen_recording: "Denied" };
    const request = vi.fn(() => {
      status = ALL_GRANTED;
      return { supported: true, granted: true, display_count: 1, target_sample_rate_hz: 16000,
        target_channels: 1, backend: "ScreenCaptureKit", detail: "" };
    });
    mockCommands({ getPermissionStatus: () => status, requestSystemAudioPermission: request });
    const user = userEvent.setup();
    render(<Guide />);

    await user.click(await screen.findByRole("button", { name: "Request access: Screen & system audio recording" }));

    expect(request).toHaveBeenCalledOnce();
    expect(await screen.findByRole("button", { name: "Restart RYA" })).toBeInTheDocument();
  });

  it("directs the user to Settings when macOS leaves screen access off", async () => {
    const openSettings = vi.fn(() => null);
    mockCommands({
      getPermissionStatus: () => ({ ...ALL_GRANTED, screen_recording: "Denied" }),
      requestSystemAudioPermission: () => ({
        supported: true, granted: false, display_count: 0, target_sample_rate_hz: 16000,
        target_channels: 1, backend: "ScreenCaptureKit", detail: "",
      }),
      openPrivacySettings: openSettings,
    });
    const user = userEvent.setup();
    render(<Guide />);
    const request = await screen.findByRole("button", { name: /Request access/ });
    await user.click(request);

    await waitFor(() => expect(request).not.toBeInTheDocument());
    const guide = screen.getByTestId("permission-guide");
    expect(guide).toHaveTextContent("Not allowed");
    expect(guide).toHaveTextContent("click +");
    expect(screen.queryByRole("button", { name: "Restart RYA" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open System Settings" }));
    expect(openSettings).toHaveBeenCalledWith({ pane: "ScreenRecording" });
  });

  it("withdraws the restart offer if screen access is revoked", async () => {
    const denied = { ...ALL_GRANTED, screen_recording: "Denied" } as const;
    let status: PermissionStatus = denied;
    mockCommands({ getPermissionStatus: () => status });
    render(<Guide />);
    await screen.findByText("Not allowed");
    status = ALL_GRANTED;
    window.dispatchEvent(new Event("focus"));
    const restart = await screen.findByRole("button", { name: "Restart RYA" });

    status = denied;
    window.dispatchEvent(new Event("focus"));
    await screen.findByText("Not allowed");
    expect(restart).not.toBeInTheDocument();
  });

  it("clears the error when the user retries a failed permission request", async () => {
    let failed = false;
    mockCommands({
      getPermissionStatus: () => ({ ...ALL_GRANTED, screen_recording: "Denied" }),
      requestSystemAudioPermission: () => {
        if (!failed) {
          failed = true;
          throw new Error("Permission check failed");
        }
        return { supported: true, granted: false, display_count: 0, target_sample_rate_hz: 16000,
          target_channels: 1, backend: "ScreenCaptureKit", detail: "" };
      },
    });
    const user = userEvent.setup();
    render(<Guide />);
    const request = await screen.findByRole("button", { name: /Request access/ });
    await user.click(request);
    expect(await screen.findByRole("alert")).toHaveTextContent("Permission check failed");
    await user.click(request);
    await waitFor(() => expect(request).not.toBeInTheDocument());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers a restart after the user was sent to Settings, even while access still reads as off", async () => {
    mockCommands({
      getPermissionStatus: () => ({ ...ALL_GRANTED, screen_recording: "Denied" }),
      openPrivacySettings: () => null,
    });
    const user = userEvent.setup();
    render(<Guide />);
    await user.click(await screen.findByRole("button", { name: "Open System Settings" }));
    expect(await screen.findByRole("button", { name: "Restart RYA" })).toBeInTheDocument();
    expect(screen.getByTestId("permission-guide")).toHaveTextContent("Turned it on in System Settings?");
  });
});
