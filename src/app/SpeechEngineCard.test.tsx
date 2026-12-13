import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockCommands, type AppleSpeechStatus } from "../bindings";
import { setAppLanguage } from "../i18n";
import { SpeechEngineCard } from "./SpeechEngineCard";

const READY: AppleSpeechStatus = {
  authorization: "Authorized",
  available: true,
  on_device: true,
  locale: "id_ID",
};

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

  it("is localized in Indonesian", async () => {
    await setAppLanguage("id");
    mockCommands({ getSttSettings: () => ({ engine: "ElevenLabs" }) });
    render(<SpeechEngineCard />);

    expect(await screen.findByRole("heading", { name: "Pengenalan suara" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Apple Speech/ })).toBeInTheDocument();
  });
});
