import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { mockCommands, type CandidateProfile_Serialize } from "../bindings";
import { setAppLanguage } from "../i18n";
import { ProfileMaterials } from "./MaterialField";

const EMPTY: CandidateProfile_Serialize = {
  resume_text: "", resume_file_name: null, resume_format: null, job_description: "", updated_at_ms: null,
};

beforeEach(async () => {
  await setAppLanguage("en");
});

it("keeps text through picker cancellation, parse and storage errors, and enforces the Unicode limit", async () => {
  const save = vi.fn((): CandidateProfile_Serialize => { throw new Error("Storage unavailable"); });
  mockCommands({
    getCandidateProfile: () => EMPTY,
    getProfileLimits: () => ({ max_resume_chars: 2, max_job_description_chars: 20, max_resume_file_bytes: 100 }),
    importResumeFile: vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce({ kind: "Parse", message: "Unreadable PDF" }),
    saveCandidateProfile: save,
  });
  const user = userEvent.setup();
  render(<ProfileMaterials onSaved={() => {}} onJobFile={() => {}} jobFileName="" />);

  await user.click(await screen.findByRole("button", { name: "Paste Resume / profile" }));
  const field = screen.getByLabelText("Resume text");
  await user.click(field);
  await user.paste("🧪ab");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("button", { name: "Save profile" })).toBeDisabled();
  await user.tab();
  expect(save).not.toHaveBeenCalled();

  await user.type(field, "{Backspace}");
  await user.click(screen.getByRole("button", { name: "Import resume" }));
  expect(field).toHaveValue("🧪a");

  await user.click(screen.getByRole("button", { name: "Import resume" }));
  expect(await screen.findByText(/Unreadable PDF/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save profile" }));
  expect(await screen.findByText(/Storage unavailable/)).toBeVisible();
  expect(field).toHaveValue("🧪a");
});

it("saves an imported resume and the edited job description", async () => {
  let stored: CandidateProfile_Serialize = { ...EMPTY, job_description: "Existing role", updated_at_ms: 1 };
  const onSaved = vi.fn();
  mockCommands({
    getCandidateProfile: () => stored,
    getProfileLimits: () => ({ max_resume_chars: 500, max_job_description_chars: 500, max_resume_file_bytes: 100 }),
    importResumeFile: () => ({
      text: "Engineer", file_name: "cv.pdf", format: "pdf", char_count: 8, word_count: 1,
      page_count: 1, warnings: ["low_text_density"],
    }),
    saveCandidateProfile: ({ input }) => {
      stored = { ...stored, ...input, updated_at_ms: 2 };
      return stored;
    },
  });
  const user = userEvent.setup();
  render(<ProfileMaterials onSaved={onSaved} onJobFile={() => {}} jobFileName="" />);

  await user.click(await screen.findByRole("button", { name: "Import resume" }));
  expect(await screen.findByText(/Little text/)).toBeVisible();
  expect(screen.getByText("cv.pdf · 8 characters")).toBeVisible();
  expect(stored.resume_text).toBe("Engineer");

  await user.click(screen.getByRole("button", { name: "Edit Job description" }));
  await user.type(screen.getByLabelText("Job description"), " II");
  await user.click(screen.getByRole("button", { name: "Edit Job description" }));
  await waitFor(() => expect(stored.job_description).toBe("Existing role II"));
  expect(stored.resume_text).toBe("Engineer");
  expect(onSaved).toHaveBeenCalled();
});
