import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  mockCommands as registerMocks,
  type AccountStatus,
  type AnswerSettings,
  type SecretKeyStatus,
} from "../bindings";
import { setAppLanguage } from "../i18n";
import { SettingsTab } from "./SettingsTab";

// The speech engine card lives in this tab; tests that do not care about it get a quiet default.
const mockCommands = (handlers: Parameters<typeof registerMocks>[0]) =>
  registerMocks({ getSttSettings: () => ({ engine: "ElevenLabs" }), ...handlers });

const DEFAULTS: AnswerSettings = {
  provider: "OpenAi",
  model: "",
  base_url: "",
  language: "Auto",
  length: "Standard",
};

const NO_KEY = (provider: SecretKeyStatus["provider"]): SecretKeyStatus => ({
  provider,
  configured: false,
  source: "None",
});

function signedIn(message = "Signed in as test@example.com"): AccountStatus {
  return { available: true, signed_in: true, message };
}

describe("SettingsTab", () => {
  beforeEach(async () => {
    await setAppLanguage("en");
  });

  it("saves trimmed settings, keeps edits made during the save, and shows OpenAI-only base URL", async () => {
    let release: (value: AnswerSettings) => void = () => {};
    const save = vi.fn(
      ({ settings }: { settings: AnswerSettings }) =>
        new Promise<AnswerSettings>((resolve) => {
          release = resolve;
          void settings;
        }),
    );
    mockCommands({
      getAnswerSettings: () => DEFAULTS,
      saveAnswerSettings: save,
      getSecretKeyStatus: ({ provider }) => NO_KEY(provider),
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    const model = await screen.findByLabelText("Model");
    const saveButton = screen.getByRole("button", { name: "Save settings" });
    expect(saveButton).toBeDisabled();
    expect(screen.getByLabelText("Base URL")).toBeInTheDocument();

    await user.type(model, "  gpt-test  ");
    await user.type(screen.getByLabelText("Base URL"), " https://api.groq.com/openai/v1 ");
    await user.selectOptions(screen.getByLabelText("Answer language"), "Id");
    await user.selectOptions(screen.getByLabelText("Answer length"), "Detailed");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

    await user.click(saveButton);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        settings: {
          provider: "OpenAi",
          model: "gpt-test",
          base_url: "https://api.groq.com/openai/v1",
          language: "Id",
          length: "Detailed",
        },
      }),
    );
    expect(screen.getByText("Saving…")).toBeInTheDocument();

    // Typed while the save is in flight: must survive the response.
    await user.type(model, "-2");
    await act(async () => {
      release({
        provider: "OpenAi",
        model: "gpt-test",
        base_url: "https://api.groq.com/openai/v1",
        language: "Id",
        length: "Detailed",
      });
    });
    expect(model).toHaveValue("  gpt-test  -2");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("shows 'saved' after a clean save and hides the base URL for other providers", async () => {
    let stored = DEFAULTS;
    mockCommands({
      getAnswerSettings: () => stored,
      saveAnswerSettings: ({ settings }) => {
        stored = settings;
        return settings;
      },
      getSecretKeyStatus: ({ provider }) => NO_KEY(provider),
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    await user.selectOptions(await screen.findByLabelText("Provider"), "Anthropic");
    expect(screen.queryByLabelText("Base URL")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Settings saved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
  });

  it("rejects a malformed base URL and keeps the draft when saving fails", async () => {
    const save = vi.fn().mockRejectedValue({ kind: "Storage", message: "Disk full" });
    mockCommands({
      getAnswerSettings: () => DEFAULTS,
      saveAnswerSettings: save,
      getSecretKeyStatus: ({ provider }) => NO_KEY(provider),
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    const url = await screen.findByLabelText("Base URL");
    const saveButton = screen.getByRole("button", { name: "Save settings" });
    await user.type(url, "api.groq.com");
    expect(url).toHaveAttribute("aria-invalid", "true");
    expect(saveButton).toBeDisabled();
    expect(save).not.toHaveBeenCalled();

    await user.clear(url);
    await user.type(url, "https://api.groq.com/v1");
    await user.click(saveButton);
    expect(await screen.findByRole("alert")).toHaveTextContent("Disk full");
    expect(url).toHaveValue("https://api.groq.com/v1");
    expect(saveButton).toBeEnabled();
  });

  it("offers a retry when settings fail to load", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("Backend offline"))
      .mockResolvedValueOnce(DEFAULTS);
    mockCommands({ getAnswerSettings: load, getSecretKeyStatus: ({ provider }) => NO_KEY(provider) });
    const user = userEvent.setup();
    render(<SettingsTab />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Backend offline");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByLabelText("Model")).toBeInTheDocument();
  });

  it("manages the API key of the chosen provider without leaking drafts between providers", async () => {
    const keys: Record<string, SecretKeyStatus> = {};
    const save = vi.fn(({ provider, secret }: { provider: SecretKeyStatus["provider"]; secret: string }) => {
      expect(secret).toBe("sk-test");
      keys[provider] = { provider, configured: true, source: "Keychain" };
      return keys[provider];
    });
    mockCommands({
      getAnswerSettings: () => DEFAULTS,
      getSecretKeyStatus: ({ provider }) => keys[provider] ?? NO_KEY(provider),
      saveSecretKey: save,
      deleteSecretKey: ({ provider }) => {
        keys[provider] = NO_KEY(provider);
        return keys[provider];
      },
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    const input = await screen.findByLabelText("OpenAI-compatible API key");
    await waitFor(() => expect(screen.getByTestId("settings-key-status")).toHaveTextContent("Not configured"));
    await user.type(input, "sk-test");
    await user.click(screen.getByRole("button", { name: "Save to Keychain" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ provider: "OpenAi", secret: "sk-test" }));
    expect(await screen.findByText("Saved in Keychain")).toBeInTheDocument();
    expect(input).toHaveValue("");

    await user.type(input, "left-behind");
    await user.selectOptions(screen.getByLabelText("Provider"), "Gemini");
    const geminiInput = await screen.findByLabelText("Google Gemini API key");
    expect(geminiInput).toHaveValue("");
    await waitFor(() => expect(screen.getByTestId("settings-key-status")).toHaveTextContent("Not configured"));

    await user.selectOptions(screen.getByLabelText("Provider"), "OpenAi");
    await waitFor(() => expect(screen.getByTestId("settings-key-status")).toHaveTextContent("Saved in Keychain"));
    await user.click(screen.getByRole("button", { name: "Delete key" }));
    await waitFor(() => expect(screen.getByTestId("settings-key-status")).toHaveTextContent("Not configured"));
  });

  it("does not show a late key status from a provider that is no longer selected", async () => {
    let releaseOpenAi: (status: SecretKeyStatus) => void = () => {};
    mockCommands({
      getAnswerSettings: () => DEFAULTS,
      getSecretKeyStatus: ({ provider }) =>
        provider === "OpenAi"
          ? new Promise<SecretKeyStatus>((resolve) => {
              releaseOpenAi = resolve;
            })
          : NO_KEY(provider),
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    await user.selectOptions(await screen.findByLabelText("Provider"), "Anthropic");
    await waitFor(() => expect(screen.getByTestId("settings-key-status")).toHaveTextContent("Not configured"));
    await act(async () => {
      releaseOpenAi({ provider: "OpenAi", configured: true, source: "Keychain" });
    });
    expect(screen.getByTestId("settings-key-status")).toHaveTextContent("Not configured");
  });

  it("signs in to a CLI-managed account", async () => {
    let status: AccountStatus = { available: true, signed_in: false, message: "Run login" };
    const login = vi.fn(() => {
      status = signedIn();
      return status;
    });
    mockCommands({
      getAnswerSettings: () => ({ ...DEFAULTS, provider: "Codex" }),
      getAccountStatus: () => status,
      loginAccount: login,
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    await waitFor(() => expect(screen.getByTestId("settings-account-status")).toHaveTextContent("Not signed in"));
    await waitFor(() => expect(screen.getByTestId("settings-account-message")).toHaveTextContent("Run login"));
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^(OpenAI|Anthropic|Gemini) API key$/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(login).toHaveBeenCalledWith({ provider: "Codex" }));
    expect(await screen.findByText("Signed in")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  });

  it("asks for confirmation before signing out of a shared account", async () => {
    let status = signedIn();
    const logout = vi.fn(() => {
      status = { available: true, signed_in: false, message: "Signed out" };
      return status;
    });
    mockCommands({
      getAnswerSettings: () => ({ ...DEFAULTS, provider: "Antigravity" }),
      getAccountStatus: () => status,
      logoutAccount: logout,
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("shared with the Antigravity command-line tool");
    expect(dialog).toHaveTextContent("signs them out too");
    expect(logout).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Stay signed in" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Sign out everywhere" }));
    await waitFor(() => expect(logout).toHaveBeenCalledWith({ provider: "Antigravity" }));
    expect(await screen.findByText("Not signed in")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("disables sign-in when the account integration is unavailable and surfaces command errors", async () => {
    mockCommands({
      getAnswerSettings: () => ({ ...DEFAULTS, provider: "Codex" }),
      getAccountStatus: () => ({ available: false, signed_in: false, message: "Codex CLI not found" }),
      loginAccount: () => {
        throw new Error("should not be called");
      },
    });
    render(<SettingsTab />);

    expect(await screen.findByText("Not available")).toBeInTheDocument();
    expect(screen.getByTestId("settings-account-message")).toHaveTextContent("Codex CLI not found");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  });

  it("shows an account error when sign-in fails", async () => {
    mockCommands({
      getAnswerSettings: () => ({ ...DEFAULTS, provider: "Codex" }),
      getAccountStatus: () => ({ available: true, signed_in: false, message: "" }),
      listProviderModels: () => [],
      loginAccount: () => {
        throw { kind: "Network", message: "Login timed out" };
      },
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Login timed out");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("renders Indonesian copy", async () => {
    await setAppLanguage("id");
    mockCommands({ getAnswerSettings: () => DEFAULTS, getSecretKeyStatus: ({ provider }) => NO_KEY(provider) });
    render(<SettingsTab />);
    expect(await screen.findByLabelText("Bahasa jawaban")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Simpan pengaturan" })).toBeDisabled();
  });

  it("loads the provider's model list for the entered base URL and fills the model field", async () => {
    const list = vi.fn(({ baseUrl }: { baseUrl: string }) =>
      baseUrl === "https://router.example/v1" ? ["deepseek-chat", "deepseek-reasoner"] : [],
    );
    mockCommands({
      getAnswerSettings: () => ({ ...DEFAULTS, base_url: "https://router.example/v1" }),
      getSecretKeyStatus: ({ provider }) => NO_KEY(provider),
      listProviderModels: list,
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    await user.click(await screen.findByRole("button", { name: "Load model list" }));
    await user.selectOptions(await screen.findByRole("combobox", { name: "Pick from 2 models" }), "deepseek-reasoner");

    expect(list).toHaveBeenCalledWith({ provider: "OpenAi", baseUrl: "https://router.example/v1" });
    expect(screen.getByLabelText("Model")).toHaveValue("deepseek-reasoner");
  });

  it.each(["Codex", "ClaudeCode"] as const)("lists the %s tool's models without a click", async (provider) => {
    const list = vi.fn(() => ["model-a", "model-b"]);
    mockCommands({
      getAnswerSettings: () => ({ ...DEFAULTS, provider }),
      getSecretKeyStatus: ({ provider: key }) => NO_KEY(key),
      getAccountStatus: () => ({ available: true, signed_in: true, message: "" }),
      listProviderModels: list,
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    await user.selectOptions(await screen.findByRole("combobox", { name: "Pick from 2 models" }), "model-b");

    expect(list).toHaveBeenCalledWith({ provider, baseUrl: "" });
    expect(screen.getByLabelText("Model")).toHaveValue("model-b");
  });

  it("does not carry a model name over to another provider", async () => {
    mockCommands({
      getAnswerSettings: () => ({ ...DEFAULTS, model: "deepseek-chat" }),
      getSecretKeyStatus: ({ provider }) => NO_KEY(provider),
      getAccountStatus: () => ({ available: true, signed_in: true, message: "" }),
      listProviderModels: () => [],
    });
    const user = userEvent.setup();
    render(<SettingsTab />);

    const provider = await screen.findByRole("combobox", { name: "Provider" });
    await user.selectOptions(provider, "ClaudeCode");
    expect(screen.getByLabelText("Model")).toHaveValue("");
    await user.selectOptions(provider, "OpenAi");
    expect(screen.getByLabelText("Model")).toHaveValue("deepseek-chat");
  });
});
