import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  commands, type CandidateProfile_Serialize, type ParseWarning, type ProfileLimits,
} from "../bindings";
import { formatIpcError } from "../utils/error";

const fieldClass = "w-full resize-y rounded-lg border border-slate-700 bg-slate-950 p-3 text-sm leading-relaxed text-white focus:border-indigo-400";
const buttonClass = "rounded-lg border border-slate-700 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50";

export const ProfileTab = memo(function ProfileTab() {
  const { t } = useTranslation();
  const [saved, setSaved] = useState<CandidateProfile_Serialize | null>(null);
  const [draft, setDraft] = useState<CandidateProfile_Serialize | null>(null);
  const [limits, setLimits] = useState<ProfileLimits | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState<ParseWarning[]>([]);

  useEffect(() => {
    let active = true;
    Promise.all([commands.getCandidateProfile(), commands.getProfileLimits()])
      .then(([profile, profileLimits]) => {
        if (active) {
          setSaved(profile);
          setDraft(profile);
          setLimits(profileLimits);
        }
      })
      .catch((err: unknown) => { if (active) setError(formatIpcError(err)); });
    return () => { active = false; };
  }, [attempt]);

  if (!draft || !saved || !limits) {
    return error ? (
      <div className="space-y-2">
        <p role="alert" className="text-rose-300">{error}</p>
        <button className={buttonClass} onClick={() => { setError(""); setAttempt(attempt + 1); }}>
          {t("profile.retry")}
        </button>
      </div>
    ) : <p role="status">{t("profile.loading")}</p>;
  }

  const dirty = draft.resume_text !== saved.resume_text || draft.job_description !== saved.job_description ||
    draft.resume_file_name !== saved.resume_file_name || draft.resume_format !== saved.resume_format;
  const resumeLength = Array.from(draft.resume_text).length;
  const jdLength = Array.from(draft.job_description).length;
  const resumeOver = resumeLength > limits.max_resume_chars;
  const jdOver = jdLength > limits.max_job_description_chars;

  async function importResume() {
    setBusy(true);
    setError("");
    try {
      const parsed = await commands.importResumeFile();
      if (parsed) {
        setDraft(current => current && ({ ...current, resume_text: parsed.text,
          resume_file_name: parsed.file_name, resume_format: parsed.format }));
        setWarnings(parsed.warnings);
      }
    } catch (err) {
      setError(formatIpcError(err));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      const { resume_text, resume_file_name, resume_format, job_description } = draft;
      const profile = await commands.saveCandidateProfile({ resume_text, resume_file_name, resume_format, job_description });
      setSaved(profile);
      setDraft(profile);
      setWarnings([]);
    } catch (err) {
      setError(formatIpcError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-white">{t("tabs.profile")}</h2>
        <button className={buttonClass} disabled={busy} onClick={importResume}>{t("profile.import")}</button>
      </div>
      <div className="space-y-2">
        <label htmlFor="profile-resume" className="block text-sm font-semibold">{t("profile.resume")}</label>
        {draft.resume_file_name && <p className="break-all text-xs text-slate-400">{draft.resume_file_name}</p>}
        {warnings.map(warning => <p key={warning} role="status" className="text-sm text-amber-300">{t(`profile.${warning}`)}</p>)}
        <textarea id="profile-resume" rows={9} className={fieldClass} disabled={busy}
          placeholder={t("profile.resumeHint")} value={draft.resume_text}
          aria-invalid={resumeOver} aria-describedby="resume-count"
          onChange={event => setDraft({ ...draft, resume_text: event.target.value })} />
        <p id="resume-count" className={resumeOver ? "text-xs text-rose-300" : "text-xs text-slate-400"}>
          {t("profile.characters", { used: resumeLength, limit: limits.max_resume_chars })}
        </p>
      </div>
      <div className="space-y-2">
        <label htmlFor="profile-jd" className="block text-sm font-semibold">{t("profile.jd")}</label>
        <textarea id="profile-jd" rows={6} className={fieldClass} disabled={busy}
          placeholder={t("profile.jdHint")} value={draft.job_description}
          aria-invalid={jdOver} aria-describedby="jd-count"
          onChange={event => setDraft({ ...draft, job_description: event.target.value })} />
        <p id="jd-count" className={jdOver ? "text-xs text-rose-300" : "text-xs text-slate-400"}>
          {t("profile.characters", { used: jdLength, limit: limits.max_job_description_chars })}
        </p>
      </div>
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          disabled={busy || !dirty || resumeOver || jdOver} onClick={save}>{t("profile.save")}</button>
        <span role="status" className="text-xs text-slate-300">
          {dirty ? t("profile.unsaved") : saved.updated_at_ms !== null && t("profile.saved")}
        </span>
      </div>
    </section>
  );
});
