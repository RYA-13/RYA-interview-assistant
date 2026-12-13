import { useEffect, useState } from "react";

import type { AnswerFormat, AnswerLength, CompanyResearch, SessionMode, SessionSetup } from "../bindings";

const STORAGE_KEY = "rya.session-draft.v1";
export const MODES = ["Interview", "Client", "Sales", "Support", "Presentation", "Conversation", "Translate"] as const satisfies readonly SessionMode[];
export const LENGTHS = ["Short", "Standard", "Detailed"] as const satisfies readonly AnswerLength[];
export const FORMATS = ["Sentences", "Bullets"] as const satisfies readonly AnswerFormat[];
export const LANGUAGES = ["en", "id"] as const;
export const TRANSLATE_TARGETS = ["", "id", "en"] as const;
export const BANK_LIMIT = 24_000;
export const NOTES_LIMIT = 4000;

type Language = (typeof LANGUAGES)[number];

const DEFAULT_DRAFT = {
  mode: "Interview" as SessionMode,
  company: "",
  role: "",
  /** The language of the conversation: both transcripts and the answers. */
  language: "en" as Language,
  /** Empty means translation is off. */
  translateTo: "" as (typeof TRANSLATE_TARGETS)[number],
  length: "Standard" as AnswerLength,
  format: "Sentences" as AnswerFormat,
  notes: "",
  answerBank: { name: "", text: "" },
  jobFileName: "",
  autoAnswer: true,
  researchEnabled: false,
  research: null as (CompanyResearch & { key: string }) | null,
};

export type SessionDraft = typeof DEFAULT_DRAFT;

/** Drafts saved before there was a single interview language. */
type LegacyDraft = { interviewerLanguage?: string; yourLanguage?: string; autoTranslate?: boolean };

function oneOf<T extends string>(values: readonly T[], value: unknown, fallback: T) {
  return values.includes(value as T) ? (value as T) : fallback;
}

function fromStorage(): SessionDraft {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as
      | (Partial<SessionDraft> & LegacyDraft)
      | null;
    if (!saved) return DEFAULT_DRAFT;
    const string = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : "";
    const research = saved.research;
    const legacy = saved.language === undefined;
    const yours = oneOf(LANGUAGES, saved.yourLanguage, DEFAULT_DRAFT.language);
    return {
      mode: oneOf(MODES, saved.mode, DEFAULT_DRAFT.mode),
      company: string(saved.company, 120),
      role: string(saved.role, 120),
      language: oneOf(LANGUAGES, legacy ? saved.interviewerLanguage : saved.language, yours),
      translateTo: oneOf(TRANSLATE_TARGETS, legacy ? (saved.autoTranslate ? yours : "") : saved.translateTo, ""),
      length: oneOf(LENGTHS, saved.length, DEFAULT_DRAFT.length),
      format: oneOf(FORMATS, saved.format, DEFAULT_DRAFT.format),
      notes: string(saved.notes, NOTES_LIMIT),
      answerBank: { name: string(saved.answerBank?.name, 255), text: string(saved.answerBank?.text, BANK_LIMIT * 2) },
      jobFileName: string(saved.jobFileName, 255),
      // "Off" used to be the default, not a choice, so old drafts move to the new default.
      autoAnswer: legacy || saved.autoAnswer !== false,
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

/** Translate-only mode always has a target: the other language unless one was chosen. */
export function translateTarget(draft: SessionDraft): Language | "" {
  if (draft.mode !== "Translate") return draft.translateTo;
  if (draft.translateTo && draft.translateTo !== draft.language) return draft.translateTo;
  return draft.language === "en" ? "id" : "en";
}

/** What each transcript stream listens for. In translate-only mode you speak your own language. */
export function streamLanguages(draft: SessionDraft): { interviewer: Language; microphone: Language } {
  const target = translateTarget(draft);
  return {
    interviewer: draft.language,
    microphone: draft.mode === "Translate" && target ? target : draft.language,
  };
}

const toAnswerLanguage = (language: Language) => (language === "id" ? "Id" : "En");

export function sessionSetup(draft: SessionDraft): SessionSetup {
  const translate = draft.mode === "Translate";
  const target = translateTarget(draft);
  return {
    mode: draft.mode,
    company: translate ? "" : draft.company.trim(),
    role: translate ? "" : draft.role.trim(),
    answer_language: toAnswerLanguage(draft.language),
    translate_language: target ? toAnswerLanguage(target) : null,
    answer_length: draft.length,
    answer_format: draft.format,
    custom_instructions: translate ? "" : draft.notes,
    answer_bank: translate ? "" : draft.answerBank.text,
    company_research: translate ? "" : Array.from(currentResearch(draft)?.summary ?? "").slice(0, 16_000).join(""),
    auto_answer: !translate && draft.autoAnswer,
    auto_translate: translate || target !== "",
  };
}
