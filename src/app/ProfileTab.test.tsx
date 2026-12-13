import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockCommands } from "../bindings";
import { setAppLanguage } from "../i18n";
import { ProfileTab } from "./ProfileTab";

it("preserves edits on picker cancellation, parsing and storage errors, and validates Unicode length", async () => {
  await setAppLanguage("en");
  mockCommands({
    getCandidateProfile: () => ({ resume_text: "", resume_file_name: null, resume_format: null,
      job_description: "", updated_at_ms: null }),
    getProfileLimits: () => ({ max_resume_chars: 2, max_job_description_chars: 20 }),
    importResumeFile: vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce({ kind: "Parse", message: "Unreadable PDF" }),
    saveCandidateProfile: () => { throw new Error("Storage unavailable"); },
  });
  const user = userEvent.setup();
  render(<ProfileTab />);
  const field = await screen.findByLabelText("Resume text");
  const save = screen.getByRole("button", { name: "Save profile" });
  await user.click(field);
  await user.paste("🧪a");
  expect(save).toBeEnabled();
  await user.type(field, "x");
  expect(save).toBeDisabled();
  expect(field).toHaveAttribute("aria-invalid", "true");
  await user.type(field, "{Backspace}");
  const pick = screen.getByRole("button", { name: "Import resume" });
  await user.click(pick);
  expect(field).toHaveValue("🧪a");
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(pick);
  expect(await screen.findByRole("alert")).toHaveTextContent("Unreadable PDF");
  await user.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("Storage unavailable");
  expect(field).toHaveValue("🧪a");
  expect(save).toBeEnabled();
});
