import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { FileText, LibraryBig, ListChecks, Sparkles, Upload, X, type LucideIcon } from "lucide-react";

import { commands, type CandidateProfile_Serialize, type ProfileLimits, type ParseWarning } from "../bindings";
import { formatIpcError } from "../utils/error";
import { BANK_LIMIT, currentResearch, type SessionDraft } from "./sessionDraft";

export function SessionToggle({ icon: Icon, label, description, checked, onChange, disabled }: {
  icon: LucideIcon;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="rya-toggle-row">
      <Icon size={19} aria-hidden="true" />
      <span><strong>{label}</strong><small>{description}</small></span>
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled}
        onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

async function readText(file: File, limit: number, invalid: string, tooLong: string) {
  if (!file.name.toLowerCase().endsWith(".txt")) throw new Error(invalid);
  if (file.size > limit * 4 + 3) throw new Error(tooLong);
  const bytes = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  } catch {
    throw new Error(invalid);
  }
  if (!text || text.includes("\u0000")) throw new Error(invalid);
  if (Array.from(text).length > limit) throw new Error(tooLong);
  return text;
}

export function SessionContextForm({ draft, edit, onProfileChanged }: {
  draft: SessionDraft;
  edit: (patch: Partial<SessionDraft>) => void;
  onProfileChanged: () => void;
}) {
  const { t } = useTranslation();
  const [profile, setProfile] = useState<CandidateProfile_Serialize | null>(null);
  const [limits, setLimits] = useState<ProfileLimits | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [warnings, setWarnings] = useState<ParseWarning[]>([]);
  const [busy, setBusy] = useState(false);
  const vacancy = useRef<HTMLInputElement>(null);
  const bank = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    Promise.all([commands.getCandidateProfile(), commands.getProfileLimits()])
      .then(([saved, profileLimits]) => {
        if (active) {
          setProfile(saved);
          setLimits(profileLimits);
        }
      })
      .catch((err: unknown) => { if (active) setError(formatIpcError(err)); });
    return () => { active = false; };
  }, [attempt]);

  async function run(op: () => Promise<void>) {
    setBusy(true);
    setError("");
    setWarnings([]);
    try {
      await op();
    } catch (err) {
      setError(formatIpcError(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile(next: CandidateProfile_Serialize) {
    const { resume_text, resume_file_name, resume_format, job_description } = next;
    const saved = await commands.saveCandidateProfile({ resume_text, resume_file_name, resume_format, job_description });
    setProfile(saved);
    onProfileChanged();
  }

  function importResume() {
    if (!profile) return;
    void run(async () => {
      const file = await commands.importResumeFile();
      if (!file) return;
      if (!file.text.trim()) throw new Error(t("workspace.emptyResume"));
      await saveProfile({ ...profile, resume_text: file.text, resume_file_name: file.file_name, resume_format: file.format });
      setWarnings(file.warnings);
    });
  }

  function importText(event: ChangeEvent<HTMLInputElement>, target: "job" | "bank") {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    const limit = target === "bank" ? BANK_LIMIT : limits?.max_job_description_chars;
    if (!limit) return;
    void run(async () => {
      const text = await readText(file, limit, t("workspace.invalidText"), t("workspace.textTooLong", { limit }));
      if (target === "bank") {
        edit({ answerBank: { text, name: file.name } });
      } else if (profile) {
        await saveProfile({ ...profile, job_description: text });
        edit({ jobFileName: file.name });
      }
    });
  }

  const slots = [
    { id: "resume", Icon: FileText, types: "PDF, DOCX, TXT", name: profile?.resume_text ? profile.resume_file_name || t("workspace.savedContext") : "",
      disabled: !profile,
      remove: () => profile && void run(() => saveProfile({ ...profile, resume_text: "", resume_file_name: null, resume_format: null })) },
    { id: "vacancy", Icon: Upload, types: "TXT", name: profile?.job_description ? draft.jobFileName || t("workspace.savedContext") : "",
      disabled: !profile || !limits,
      remove: () => profile && void run(async () => { await saveProfile({ ...profile, job_description: "" }); edit({ jobFileName: "" }); }) },
    { id: "bank", Icon: LibraryBig, types: "TXT", name: draft.answerBank.name, disabled: false,
      remove: () => edit({ answerBank: { name: "", text: "" } }) },
  ];

  function openPicker(slot: string) {
    if (slot === "resume") importResume();
    if (slot === "vacancy") vacancy.current?.click();
    if (slot === "bank") bank.current?.click();
  }

  const characters = [profile?.resume_text, profile?.job_description, draft.answerBank.text, draft.notes, currentResearch(draft)?.summary]
    .reduce((sum, value) => sum + (value?.length ?? 0), 0);

  return (
    <>
      <section className="rya-context-files" aria-labelledby="context-files-heading">
        <div className="rya-section-heading">
          <h2 id="context-files-heading">{t("workspace.files")}</h2>
          <span>{t("workspace.localStorage")}</span>
        </div>
        <input type="file" ref={vacancy} accept=".txt,text/plain" hidden onChange={(event) => importText(event, "job")} />
        <input type="file" ref={bank} accept=".txt,text/plain" hidden onChange={(event) => importText(event, "bank")} />
        <div className="rya-upload-grid">
          {slots.map(({ id, Icon, types, name, disabled, remove }) => (
            <div className="rya-upload" key={id}>
              <button type="button" onClick={() => openPicker(id)} disabled={disabled || busy} aria-label={t(`workspace.upload.${id}`)}>
                <Icon size={20} aria-hidden="true" />
                <strong>{t(`workspace.upload.${id}`)}</strong>
                <small title={name || undefined}>{name || types}</small>
              </button>
              {name && <button type="button" className="rya-upload-remove" disabled={busy} onClick={remove}
                aria-label={t("workspace.removeFile", { file: t(`workspace.upload.${id}`) })}><X size={15} /></button>}
            </div>
          ))}
        </div>
        {!profile && !error && <p role="status" className="rya-muted">{t("profile.loading")}</p>}
        {busy && <p role="status" className="rya-muted">{t("workspace.savingContext")}</p>}
        {error && (
          <div role="alert" className="rya-error">
            {error}
            {!profile && <button type="button" className="rya-button" onClick={() => { setError(""); setAttempt(attempt + 1); }}>{t("profile.retry")}</button>}
          </div>
        )}
        {warnings.map((warning) => <p role="status" className="rya-muted" key={warning}>{t(`profile.${warning}`)}</p>)}
        <div className="rya-context-count"><span>{t("workspace.contextSize")}</span>
          <strong>{t("workspace.tokens", { count: Math.ceil(characters / 4) })}</strong>
        </div>
      </section>
      <div className="rya-notes">
        <label htmlFor="rya-notes">{t("workspace.notes")}</label>
        <textarea id="rya-notes" rows={4} maxLength={4000} placeholder={t("workspace.notesPlaceholder")}
          value={draft.notes} onChange={(event) => edit({ notes: event.target.value })} />
        <div className="rya-note-actions">
          <button type="button" className="rya-button" disabled={draft.notes.length >= 4000 || draft.notes.includes(t("workspace.templateText"))} onClick={() => {
            const template = t("workspace.templateText");
            edit({ notes: (draft.notes.trim() ? `${draft.notes.trim()}\n\n${template}` : template).slice(0, 4000) });
          }}><Sparkles size={16} />{t("workspace.template")}</button>
          <details><summary><ListChecks size={16} />{t("workspace.rules")}</summary>
            <p>{t("workspace.rulesDescription")}</p>
          </details>
        </div>
      </div>
    </>
  );
}
