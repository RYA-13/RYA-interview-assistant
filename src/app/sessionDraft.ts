import { useEffect, useState } from "react";

import type { AnswerFormat, AnswerLength, CompanyResearch, SessionMode, SessionSetup } from "../bindings";

const STORAGE_KEY = "rya.session-draft.v1";
export const MODES = ["Interview", "Client", "Sales", "Support", "Presentation", "Conversation", "Translate"] as const satisfies readonly SessionMode[];
export const LENGTHS = ["Short", "Standard", "Detailed"] as const satisfies readonly AnswerLength[];
export const FORMATS = ["Sentences", "Bullets"] as const satisfies readonly AnswerFormat[];
export const OTHER_LANGUAGES = ["", "en", "id"] as const;
export const YOUR_LANGUAGES = ["en", "id"] as const;
export const BANK_LIMIT = 24_000;

const DEFAULT_DRAFT = {
  mode: "Interview" as SessionMode,
  company: "",
  role: "",
  interviewerLanguage: "" as (typeof OTHER_LANGUAGES)[number],
  yourLanguage: "en" as (typeof YOUR_LANGUAGES)[number],
  length: "Standard" as AnswerLength,
  format: "Sentences" as AnswerFormat,
  notes: "",
  answerBank: { name: "", text: "" },
  jobFileName: "",
  autoAnswer: false,
  autoTranslate: false,
  researchEnabled: false,
  research: null as (CompanyResearch & { key: string }) | null,
};

export type SessionDraft = typeof DEFAULT_DRAFT;

function oneOf<T extends string>(values: readonly T[], value: unknown, fallback: T) {
  return values.includes(value as T) ? (value as T) : fallback;
}

function fromStorage(): SessionDraft {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<SessionDraft> | null;
    if (!saved) return DEFAULT_DRAFT;
    const string = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : "";
    const research = saved.research;
    return {
      mode: oneOf(MODES, saved.mode, DEFAULT_DRAFT.mode),
      company: string(saved.company, 120),
      role: string(saved.role, 120),
      interviewerLanguage: oneOf(OTHER_LANGUAGES, saved.interviewerLanguage, DEFAULT_DRAFT.interviewerLanguage),
      yourLanguage: oneOf(YOUR_LANGUAGES, saved.yourLanguage, DEFAULT_DRAFT.yourLanguage),
      length: oneOf(LENGTHS, saved.length, DEFAULT_DRAFT.length),
      format: oneOf(FORMATS, saved.format, DEFAULT_DRAFT.format),
      notes: string(saved.notes, 4000),
      answerBank: { name: string(saved.answerBank?.name, 255), text: string(saved.answerBank?.text, BANK_LIMIT * 2) },
      jobFileName: string(saved.jobFileName, 255),
      autoAnswer: saved.autoAnswer === true,
      autoTranslate: saved.autoTranslate === true,
      researchEnabled: saved.researchEnabled === true,
      research: research && typeof research.key === "string" && typeof research.summary === "string" &&
        Array.isArray(research.sources) && research.sources.every((source) =>
          typeof source?.title === "string" && typeof source.url === "string" && source.url.startsWith("https://"))
        ? research : null,
    };
  } catch {
    return DEFAULT_DRAFT;
  }
}

export function useSessionDraft() {
  const [draft, setDraft] = useState(fromStorage);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    } catch {
      // The current draft remains available when the webview's storage is disabled.
    }
  }, [draft]);
  return [draft, setDraft] as const;
}

export function researchKey(company: string, role: string) {
  return JSON.stringify([company.trim().toLowerCase(), role.trim().toLowerCase()]);
}

export function currentResearch(draft: SessionDraft) {
  return draft.researchEnabled && draft.research?.key === researchKey(draft.company, draft.role)
    ? draft.research : null;
}

export function sessionSetup(draft: SessionDraft): SessionSetup {
  const translate = draft.mode === "Translate";
  return {
    mode: draft.mode,
    company: translate ? "" : draft.company.trim(),
    role: translate ? "" : draft.role.trim(),
    answer_language: draft.yourLanguage === "id" ? "Id" : "En",
    answer_length: draft.length,
    answer_format: draft.format,
    custom_instructions: translate ? "" : draft.notes,
    answer_bank: translate ? "" : draft.answerBank.text,
    company_research: translate ? "" : Array.from(currentResearch(draft)?.summary ?? "").slice(0, 16_000).join(""),
    auto_answer: !translate && draft.autoAnswer,
    auto_translate: translate || draft.autoTranslate,
  };
}
