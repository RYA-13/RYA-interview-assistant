import { useState, type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";

import { commands } from "../bindings";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { formatIpcError } from "../utils/error";
import { ProfileMaterials } from "./MaterialField";
import { readText } from "./readText";
import {
  BANK_LIMIT, currentResearch, FORMATS, LANGUAGES, LENGTHS, MODES, NOTES_LIMIT, researchKey,
  TRANSLATE_TARGETS, translateTarget, type SessionDraft,
} from "./sessionDraft";

interface PreparationProps {
  draft: SessionDraft;
  setDraft: Dispatch<SetStateAction<SessionDraft>>;
  onBack: () => void;
  onPractice: () => void;
  onProfileSaved: () => void;
}

export function Preparation({ draft, setDraft, onBack, onPractice, onProfileSaved }: PreparationProps) {
  const { t, i18n } = useTranslation();
  const [researchOpen, setResearchOpen] = useState(false);
  const [researching, setResearching] = useState(false);
  const [researchError, setResearchError] = useState<{ key: string; message: string } | null>(null);
  const [bankError, setBankError] = useState("");
  const research = currentResearch(draft);
  const translate = draft.mode === "Translate";
  const edit = (patch: Partial<SessionDraft>) => setDraft((current) => ({ ...current, ...patch }));

  async function researchCompany() {
    if (researching || !draft.company.trim()) return;
    const key = researchKey(draft.company, draft.role);
    setResearching(true);
    setResearchError(null);
    try {
      const result = await commands.researchCompany(draft.company.trim(), draft.role.trim(), i18n.language);
      edit({ research: { ...result, key }, researchEnabled: true });
    } catch (error) {
      setResearchError({ key, message: formatIpcError(error) });
    } finally {
      setResearching(false);
    }
  }

  async function importBank(file: File) {
    setBankError("");
    try {
      const text = await readText(file, BANK_LIMIT, t("workspace.invalidText"),
        t("workspace.textTooLong", { limit: BANK_LIMIT }));
      edit({ answerBank: { text, name: file.name } });
    } catch (error) {
      setBankError(formatIpcError(error));
    }
  }

  const template = t("workspace.templateText");

  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <button type="button" className="icon-btn" aria-label={t("workspace.back")} onClick={onBack}>
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <h1 className="font-serif text-[28px] leading-9 font-medium">{t("prep.title")}</h1>
      </div>

      <section className="section">
        <h2>{t("prep.sectionSession")}</h2>
        <div>
          <Segmented chips label={t("workspace.mode")} value={draft.mode} onChange={(mode) => edit({ mode })}
            options={MODES.map((mode) => ({ value: mode, label: t(`workspace.modes.${mode}.title`) }))} />
          <p className="hint mt-2">{t(`workspace.modes.${draft.mode}.description`)}</p>
          {!translate && (
            <div className="mt-3 grid grid-cols-2 gap-3.5">
              <label>
                <span className="field-label">{t("workspace.company")}</span>
                <input className="field" type="text" maxLength={120} value={draft.company}
                  placeholder={t("workspace.companyPlaceholder")}
                  onChange={(event) => edit({ company: event.target.value })} />
              </label>
              <label>
                <span className="field-label">{t("workspace.role")}</span>
                <input className="field" type="text" maxLength={120} value={draft.role}
                  placeholder={t("workspace.rolePlaceholder")}
                  onChange={(event) => edit({ role: event.target.value })} />
              </label>
            </div>
          )}
        </div>
      </section>

      {!translate && (
        <section className="section">
          <h2>{t("prep.sectionMaterial")}</h2>
          <div>
            <ProfileMaterials onSaved={onProfileSaved} jobFileName={draft.jobFileName}
              onJobFile={(jobFileName) => edit({ jobFileName })} />

            <div className="flex min-h-[42px] flex-wrap items-center gap-2.5 border-b border-line py-1">
              <span className="w-32 flex-none">{t("workspace.upload.bank")}</span>
              <span className="min-w-0 flex-1 truncate text-muted">{draft.answerBank.name || t("prep.empty")}</span>
              {draft.answerBank.name && (
                <button type="button" className="btn btn-quiet btn-danger"
                  aria-label={t("workspace.removeFile", { file: t("workspace.upload.bank") })}
                  onClick={() => edit({ answerBank: { name: "", text: "" } })}>
                  {t("prep.remove")}
                </button>
              )}
              <label className="btn has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
                {t("prep.import")}
                <input type="file" accept=".txt,text/plain" className="sr-only"
                  aria-label={`${t("prep.import")} ${t("workspace.upload.bank")}`}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) void importBank(file);
                  }} />
              </label>
            </div>
            {bankError && <p role="alert" className="py-1 text-xs text-bad">{bankError}</p>}

            <div className="border-b border-line">
              <div className="flex min-h-[42px] flex-wrap items-center gap-2.5 py-1">
                <span className="w-32 flex-none">{t("workspace.research")}</span>
                <span className="min-w-0 flex-1 truncate text-muted">
                  {t(research ? "prep.researchUsed" : "prep.researchNone")}
                </span>
                <button type="button" className="btn btn-quiet" aria-expanded={researchOpen}
                  onClick={() => setResearchOpen((value) => !value)}>
                  {t(researchOpen ? "workspace.close" : "prep.open")}
                </button>
              </div>
              {researchOpen && (
                <div className="space-y-2 pb-3">
                  <p className="hint">{t("workspace.researchDescription")}</p>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="hint flex-1">
                      {t(!draft.company.trim() ? "workspace.researchNeedsCompany" : "workspace.researchUsesKey")}
                    </span>
                    <button type="button" className="btn" disabled={!draft.company.trim() || researching}
                      onClick={() => void researchCompany()}>
                      {t(researching ? "workspace.researching" : research ? "workspace.researchAgain" : "workspace.researchStart")}
                    </button>
                  </div>
                  {researchError?.key === researchKey(draft.company, draft.role) && (
                    <p role="alert" className="text-xs text-bad">{researchError.message}</p>
                  )}
                  {research && (
                    <>
                      <p className="text-[13px] leading-5 whitespace-pre-wrap text-muted select-text">{research.summary}</p>
                      <ul className="space-y-1">
                        {research.sources.map((source) => (
                          <li key={source.url}>
                            <a href={source.url} target="_blank" rel="noreferrer" className="text-xs text-accent underline">
                              {source.title}
                            </a>
                          </li>
                        ))}
                      </ul>
                      <Switch label={t("prep.useResearch")} checked={draft.researchEnabled}
                        onChange={(researchEnabled) => edit({ researchEnabled })} />
                    </>
                  )}
                  {!research && draft.research?.key === researchKey(draft.company, draft.role) && (
                    <Switch label={t("prep.useResearch")} checked={false}
                      onChange={() => edit({ researchEnabled: true })} />
                  )}
                </div>
              )}
            </div>

            <label className="mt-3 block">
              <span className="field-label">{t("workspace.notes")}</span>
              <textarea className="field resize-y" rows={3} maxLength={NOTES_LIMIT} value={draft.notes}
                placeholder={t("workspace.notesPlaceholder")}
                onChange={(event) => edit({ notes: event.target.value })} />
            </label>
            <button type="button" className="btn btn-quiet mt-1"
              disabled={draft.notes.length >= NOTES_LIMIT || draft.notes.includes(template)}
              onClick={() => edit({
                notes: (draft.notes.trim() ? `${draft.notes.trim()}\n\n${template}` : template).slice(0, NOTES_LIMIT),
              })}>
              {t("workspace.template")}
            </button>
          </div>
        </section>
      )}

      <section className="section">
        <h2>{t("prep.sectionReply")}</h2>
        <div>
          {!translate && (
            <div className="mb-3 flex items-center gap-3 border-b border-line pb-2.5">
              <p className="flex-1">
                <span className="font-medium">{t("workspace.autoAnswer")}</span>
                <span className="hint block">{t("workspace.autoAnswerDescription")}</span>
              </p>
              <Switch hideLabel label={t("workspace.autoAnswer")} checked={draft.autoAnswer}
                onChange={(autoAnswer) => edit({ autoAnswer })} />
            </div>
          )}
          <div className="grid grid-cols-2 gap-3.5">
            <label>
              <span className="field-label">{t("prep.language")}</span>
              <select className="field" value={draft.language}
                onChange={(event) => edit({ language: event.target.value as SessionDraft["language"] })}>
                {LANGUAGES.map((language) => (
                  <option key={language} value={language}>{t(`workspace.languages.${language}`)}</option>
                ))}
              </select>
            </label>
            <label>
              <span className="field-label">{t("prep.translateTo")}</span>
              <select className="field" value={translateTarget(draft)}
                onChange={(event) => edit({ translateTo: event.target.value as SessionDraft["translateTo"] })}>
                {TRANSLATE_TARGETS
                  .filter((target) => !translate || (target !== "" && target !== draft.language))
                  .map((target) => (
                    <option key={target} value={target}>
                      {target ? t(`workspace.languages.${target}`) : t("prep.translateOff")}
                    </option>
                  ))}
              </select>
            </label>
            {!translate && (
              <>
                <div>
                  <span className="field-label">{t("workspace.length")}</span>
                  <Segmented label={t("workspace.length")} value={draft.length} onChange={(length) => edit({ length })}
                    options={LENGTHS.map((length) => ({ value: length, label: t(`settings.lengths.${length}`) }))} />
                </div>
                <div>
                  <span className="field-label">{t("workspace.format")}</span>
                  <Segmented label={t("workspace.format")} value={draft.format} onChange={(format) => edit({ format })}
                    options={FORMATS.map((format) => ({ value: format, label: t(`workspace.formats.${format}`) }))} />
                </div>
              </>
            )}
          </div>
          <button type="button" className="mt-4 text-[13px] text-accent underline underline-offset-2" onClick={onPractice}>
            {t("workspace.practice")}
          </button>
        </div>
      </section>
    </>
  );
}
