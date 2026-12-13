import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockCommands as registerMocks, type AppleSpeechStatus } from "../bindings";
import { setAppLanguage } from "../i18n";
import { SpeechEngineCard } from "./SpeechEngineCard";

const READY: AppleSpeechStatus = {
  authorization: "Authorized",
  available: true,
  on_device: true,
  locale: "id_ID",
};

// ElevenLabs shows its key below the choice; tests that do not care get a quiet default.
const mockCommands = (handlers: Parameters<typeof registerMocks>[0]) =>
  registerMocks({
    getSecretKeyStatus: ({ provider }) => ({ provider, configured: false, source: "None" }),
    ...handlers,
  });

describe("SpeechEngineCard", () => {
  beforeEach(async () => {
    await setAppLanguage("en");
  });

  it("shows the saved engine and no Apple details while ElevenLabs is selected", async () => {
    const status = vi.fn(() => READY);
    mockCommands({ getSttSettings: () => ({ engine: "ElevenLabs" }), getAppleSpeechStatus: status });
    render(<SpeechEngineCard />);

    expect(await screen.findByRole("radio", { name: /ElevenLabs Scribe/ })).toBeChecked();
    expect(screen.queryByTestId("apple-speech-status")).not.toBeInTheDocument();
    expect(status).not.toHaveBeenCalled();
  });

  it("saves the choice and shows Apple Speech readiness", async () => {
    const save = vi.fn(({ settings }: { settings: { engine: "ElevenLabs" | "AppleSpeech" } }) => settings);
    mockCommands({
      getSttSettings: () => ({ engine: "ElevenLabs" }),
      saveSttSettings: save,
      getAppleSpeechStatus: () => READY,
    });
    const user = userEvent.setup();
    render(<SpeechEngineCard />);

    await user.click(await screen.findByRole("radio", { name: /Apple Speech/ }));

    await waitFor(() => expect(save).toHaveBeenCalledWith({ settings: { engine: "AppleSpeech" } }));
    const panel = await screen.findByTestId("apple-speech-status");
    expect(panel).toHaveTextContent("Allowed");
    expect(panel).toHaveTextContent("id_ID");
    expect(panel).toHaveTextContent("audio is not sent to Apple");
    expect(screen.getByRole("radio", { name: /Apple Speech/ })).toBeChecked();
    expect(screen.queryByRole("button", { name: "Allow speech recognition" })).not.toBeInTheDocument();
  });

  it("asks for permission only on request and refreshes the status", async () => {
    let status: AppleSpeechStatus = { ...READY, authorization: "NotDetermined" };
    const request = vi.fn(() => {
      status = READY;
      return "Authorized" as const;
    });
    mockCommands({
      getSttSettings: () => ({ engine: "AppleSpeech" }),
      getAppleSpeechStatus: () => status,
      requestAppleSpeechPermission: request,
    });
    const user = userEvent.setup();
    render(<SpeechEngineCard />);

    const allow = await screen.findByRole("button", { name: "Allow speech recognition" });
    expect(request).not.toHaveBeenCalled();
    await user.click(allow);

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Allowed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Allow speech recognition" })).not.toBeInTheDocument();
  });

  it("explains how to recover when permission was denied", async () => {
    mockCommands({
      getSttSettings: () => ({ engine: "AppleSpeech" }),
      getAppleSpeechStatus: () => ({ ...READY, authorization: "Denied" }),
    });
    render(<SpeechEngineCard />);

    expect(await screen.findByRole("note")).toHaveTextContent("System Settings");
    expect(screen.queryByRole("button", { name: "Allow speech recognition" })).not.toBeInTheDocument();
  });

  it("reads the status again when the user returns from System Settings", async () => {
    let authorization: AppleSpeechStatus["authorization"] = "Denied";
    mockCommands({
      getSttSettings: () => ({ engine: "AppleSpeech" }),
      getAppleSpeechStatus: () => ({ ...READY, authorization }),
    });
    render(<SpeechEngineCard />);
    expect(await screen.findByRole("note")).toHaveTextContent("System Settings");

    authorization = "Authorized";
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(screen.queryByRole("note")).not.toBeInTheDocument());
  });

  it("explains a system restriction without asking the user to grant access", async () => {
    mockCommands({
      getSttSettings: () => ({ engine: "AppleSpeech" }),
      getAppleSpeechStatus: () => ({ ...READY, authorization: "Restricted" }),
    });
    render(<SpeechEngineCard />);

    const note = await screen.findByRole("note");
    expect(note).toHaveTextContent(/Screen Time|administrator/i);
    expect(note).not.toHaveTextContent("System Settings");
    expect(screen.queryByRole("button", { name: "Allow speech recognition" })).not.toBeInTheDocument();
  });

  it("keeps the previous engine and reports the error when saving fails", async () => {
    mockCommands({
      getSttSettings: () => ({ engine: "ElevenLabs" }),
      saveSttSettings: () => {
        throw { kind: "Storage", message: "disk full" };
      },
      getAppleSpeechStatus: () => READY,
    });
    const user = userEvent.setup();
    render(<SpeechEngineCard />);

    await user.click(await screen.findByRole("radio", { name: /Apple Speech/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
    expect(screen.getByRole("radio", { name: /ElevenLabs Scribe/ })).toBeChecked();
  });

  it("manages the ElevenLabs key next to the engine that uses it", async () => {
    const status = vi.fn(({ provider }) => ({ provider, configured: false, source: "None" as const }));
    mockCommands({ getSttSettings: () => ({ engine: "ElevenLabs" }), getSecretKeyStatus: status });
    render(<SpeechEngineCard />);

    expect(await screen.findByLabelText("ElevenLabs API key")).toBeInTheDocument();
    expect(await screen.findByTestId("elevenlabs-key-status")).toHaveTextContent("Not configured");
    expect(status).toHaveBeenCalledWith({ provider: "ElevenLabs" });
  });

  it("is localized in Indonesian", async () => {
    await setAppLanguage("id");
    mockCommands({ getSttSettings: () => ({ engine: "ElevenLabs" }) });
    render(<SpeechEngineCard />);

    expect(await screen.findByRole("radiogroup", { name: "Mesin transkripsi" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Apple Speech/ })).toBeInTheDocument();
  });
});
