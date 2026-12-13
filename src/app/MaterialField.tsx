import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  commands, type CandidateProfile_Serialize, type ParseWarning, type ProfileLimits,
} from "../bindings";
import { formatIpcError } from "../utils/error";
import { readText } from "./readText";

type Field = "resume_text" | "job_description";

/** The CV and job description, edited in place and stored in the local database. */
export function ProfileMaterials({ onSaved, onJobFile, jobFileName }: {
  onSaved: () => void;
  onJobFile: (name: string) => void;
  jobFileName: string;
}) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState<CandidateProfile_Serialize | null>(null);
  const [draft, setDraft] = useState<CandidateProfile_Serialize | null>(null);
  const [limits, setLimits] = useState<ProfileLimits | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState<Field | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState<ParseWarning[]>([]);

  useEffect(() => {
    let active = true;
    Promise.all([commands.getCandidateProfile(), commands.getProfileLimits()])
      .then(([profile, profileLimits]) => {
        if (!active) return;
        setSaved(profile);
        setDraft(profile);
        setLimits(profileLimits);
        setError("");
      })
      .catch((err: unknown) => { if (active) setError(formatIpcError(err)); });
    return () => { active = false; };
  }, [attempt]);

  const persist = useCallback(async (next: CandidateProfile_Serialize) => {
    setBusy(true);
    setError("");
    try {
      const { resume_text, resume_file_name, resume_format, job_description } = next;
      const profile = await commands.saveCandidateProfile({ resume_text, resume_file_name, resume_format, job_description });
      setSaved(profile);
      // Keep anything typed while the save was in flight.
      setDraft((current) => (current === next ? profile : current));
      onSaved();
    } catch (err) {
      setError(formatIpcError(err));
    } finally {
      setBusy(false);
    }
  }, [onSaved]);

  if (!draft || !saved || !limits) {
    return error ? (
      <div className="flex flex-wrap items-center gap-3 py-2">
        <p role="alert" className="flex-1 text-bad">{error}</p>
        <button type="button" className="btn" onClick={() => { setError(""); setAttempt(attempt + 1); }}>
          {t("profile.retry")}
        </button>
      </div>
    ) : <p role="status" className="hint py-2">{t("profile.loading")}</p>;
  }

  const max: Record<Field, number> = {
    resume_text: limits.max_resume_chars,
    job_description: limits.max_job_description_chars,
  };
  const length = (field: Field) => Array.from(draft[field]).length;
  const over = (field: Field) => length(field) > max[field];
  const dirty = draft.resume_text !== saved.resume_text || draft.job_description !== saved.job_description;

  // Buttons stay enabled during a save: leaving a textarea saves it, and disabling them then would
  // swallow the very click that moved the focus.
  function saveIfValid(next: CandidateProfile_Serialize) {
    if (!dirty || busy || over("resume_text") || over("job_description")) return;
    void persist(next);
  }

  async function importResume() {
    if (!draft) return;
    setError("");
    setWarnings([]);
    try {
      const file = await commands.importResumeFile();
      if (!file) return;
      if (!file.text.trim()) throw new Error(t("workspace.emptyResume"));
      const next = { ...draft, resume_text: file.text, resume_file_name: file.file_name, resume_format: file.format };
      setDraft(next);
      setWarnings(file.warnings);
      await persist(next);
    } catch (err) {
      setError(formatIpcError(err));
    }
  }

  async function importJob(file: File) {
    if (!draft || !limits) return;
    setError("");
    try {
      const limit = limits.max_job_description_chars;
      const text = await readText(file, limit, t("workspace.invalidText"), t("workspace.textTooLong", { limit }));
      const next = { ...draft, job_description: text };
      setDraft(next);
      onJobFile(file.name);
      await persist(next);
    } catch (err) {
      setError(formatIpcError(err));
    }
  }

  function row(field: Field, name: string, fileName: string | null, importButton: React.ReactNode) {
    if (!draft) return null;
    const count = length(field);
    const expanded = open === field;
    return (
      <div className="border-b border-line">
        <div className="flex min-h-[42px] flex-wrap items-center gap-2.5 py-1">
          <span className="w-32 flex-none">{name}</span>
          <span className={`min-w-0 flex-1 truncate ${count ? "text-muted" : "text-warn"}`}>
            {count
              ? [fileName, t("profile.count", { total: count })].filter(Boolean).join(" · ")
              : t("prep.missing")}
          </span>
          {importButton}
          <button type="button" className="btn btn-quiet" aria-expanded={expanded}
            aria-label={`${t(count ? "prep.editText" : "prep.paste")} ${name}`}
            onClick={() => {
              if (expanded) saveIfValid(draft);
              setOpen(expanded ? null : field);
            }}>
            {t(expanded ? "prep.done" : count ? "prep.editText" : "prep.paste")}
          </button>
        </div>
        {expanded && (
          <div className="pb-3">
            <textarea rows={8} className="field resize-y text-[13px] leading-5"
              aria-label={t(field === "resume_text" ? "profile.resume" : "profile.jd")}
              placeholder={t(field === "resume_text" ? "profile.resumeHint" : "profile.jdHint")}
              value={draft[field]} aria-invalid={over(field)}
              onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
              onBlur={() => saveIfValid(draft)} />
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <span className={`flex-1 text-xs ${over(field) ? "text-bad" : "text-subtle"}`}>
                {t("profile.characters", { used: count, limit: max[field] })}
              </span>
              <span role="status" className="hint">{t(dirty ? "profile.unsaved" : "profile.saved")}</span>
              {count > 0 && (
                <button type="button" className="btn btn-quiet btn-danger" disabled={busy}
                  onClick={() => {
                    const next = field === "resume_text"
                      ? { ...draft, resume_text: "", resume_file_name: null, resume_format: null }
                      : { ...draft, job_description: "" };
                    setDraft(next);
                    if (field === "job_description") onJobFile("");
                    void persist(next);
                  }}>
                  {t("workspace.removeFile", { file: name })}
                </button>
              )}
              <button type="button" className="btn" disabled={busy || !dirty || over(field)}
                onClick={() => saveIfValid(draft)}>
                {t("profile.save")}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      {row("resume_text", t("workspace.upload.resume"), draft.resume_file_name,
        <button type="button" className="btn" aria-label={t("profile.import")}
          onClick={() => void importResume()}>
          {t("prep.import")}
        </button>)}
      {row("job_description", t("workspace.upload.vacancy"), jobFileName || null,
        <label className="btn has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
          {t("prep.import")}
          <input type="file" accept=".txt,text/plain" className="sr-only"
            aria-label={`${t("prep.import")} ${t("workspace.upload.vacancy")}`}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void importJob(file);
            }} />
        </label>)}
      {warnings.map((warning) => (
        <p key={warning} role="status" className="py-1 text-xs text-warn">{t(`profile.${warning}`)}</p>
      ))}
      {error && <p role="alert" className="py-1 text-xs text-bad">{error}</p>}
    </div>
  );
}
