import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft, ArrowRight, ArrowUpRight, BriefcaseBusiness, Check, ChevronDown,
  Handshake, Headphones, Languages, ListChecks, MessageCircle, Mic,
  Presentation, Search, SlidersHorizontal, Sparkles, TrendingUp,
} from "lucide-react";

import { commands, type SessionMode } from "../bindings";
import { formatIpcError } from "../utils/error";
import { SessionContextForm, SessionToggle } from "./SessionContextForm";
import { SessionPractice } from "./SessionPractice";
import {
  currentResearch, FORMATS, LENGTHS, MODES, OTHER_LANGUAGES, researchKey, YOUR_LANGUAGES,
  type SessionDraft,
} from "./sessionDraft";

const MODE_ICONS = {
  Interview: BriefcaseBusiness,
  Client: Handshake,
  Sales: TrendingUp,
  Support: Headphones,
  Presentation,
  Conversation: MessageCircle,
  Translate: Languages,
} satisfies Record<SessionMode, typeof Mic>;

interface Props {
  draft: SessionDraft;
  setDraft: Dispatch<SetStateAction<SessionDraft>>;
  onPreflight: () => void;
  onSettings: () => void;
  onShortcuts: () => void;
  onProfileChanged: () => void;
  sessionRunning: boolean;
}

export function SessionWorkspace({ draft, setDraft, onPreflight, onSettings, onShortcuts, onProfileChanged, sessionRunning }: Props) {
  const { t, i18n } = useTranslation();
  const [step, setStep] = useState<"configuration" | "context">("configuration");
  const [practice, setPractice] = useState(false);
  const workspace = useRef<HTMLElement>(null);
  const focusNextHeading = useRef(false);
  const [researching, setResearching] = useState(false);
  const [researchError, setResearchError] = useState<{ key: string; message: string } | null>(null);
  const research = currentResearch(draft);
  const isTranslation = draft.mode === "Translate";

  useLayoutEffect(() => {
    if (!focusNextHeading.current) return;
    focusNextHeading.current = false;
    workspace.current?.scrollIntoView?.({ block: "start" });
    workspace.current?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  }, [step, practice]);

  function edit(patch: Partial<SessionDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  async function researchCompany() {
    if (researching || !draft.company.trim()) return;
    const key = researchKey(draft.company, draft.role);
    setResearching(true);
    setResearchError(null);
    try {
      const result = await commands.researchCompany(draft.company.trim(), draft.role.trim(), i18n.language);
      edit({ research: { ...result, key } });
    } catch (error) {
      setResearchError({ key, message: formatIpcError(error) });
    } finally {
      setResearching(false);
    }
  }

  const gotoStep = (next: typeof step) => {
    if (step === next && !practice) return;
    focusNextHeading.current = true;
    setPractice(false);
    setStep(next);
  };

  return (
    <section className="rya-workspace" ref={workspace}>
      <div className="rya-workspace-content">
        <nav className="rya-steps" aria-label={t("workspace.steps")}>
          <button type="button" aria-current={!practice && step === "configuration" ? "step" : undefined}
            onClick={() => gotoStep("configuration")}>
            <span>{!practice && step === "context" ? <Check size={14} /> : "1"}</span>
            {t("workspace.configuration")}
          </button>
          <ChevronDown size={14} className="rya-step-separator" aria-hidden="true" />
          <button type="button" aria-current={!practice && step === "context" ? "step" : undefined}
            onClick={() => gotoStep("context")}><span>2</span>{t("workspace.context")}</button>
        </nav>
        {practice ? (
          <SessionPractice mode={draft.mode} language={draft.yourLanguage} onBack={() => gotoStep(step)} />
        ) : step === "configuration" ? (
          <div className="rya-step-content">
            <div className="rya-page-heading">
              <h1 tabIndex={-1}>{t("workspace.configurationTitle")}</h1>
              <p>{t("workspace.configurationDescription")}</p>
            </div>
            <fieldset className="rya-mode-fieldset">
              <legend>{t("workspace.mode")}</legend>
              <div className="rya-mode-grid">
                {MODES.map((mode) => {
                  const Icon = MODE_ICONS[mode];
                  return (
                    <label key={mode} className="rya-mode">
                      <input type="radio" name="session-mode" value={mode}
                        checked={draft.mode === mode} onChange={() => edit({ mode })} />
                      <span className="rya-mode-icon"><Icon size={19} aria-hidden="true" /></span>
                      <span className="rya-mode-copy">
                        <strong>{t(`workspace.modes.${mode}.title`)}</strong>
                        <small>{t(`workspace.modes.${mode}.description`)}</small>
                      </span>
                      {draft.mode === mode && <Check className="rya-mode-check" size={15} aria-hidden="true" />}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {!isTranslation && <>
              <div className="rya-fields">
                <label>{t("workspace.company")}
                  <input type="text" maxLength={120} value={draft.company} onChange={(event) => edit({ company: event.target.value })}
                    placeholder={t("workspace.companyPlaceholder")} />
                </label>
                <label>{t("workspace.role")}
                  <input type="text" maxLength={120} value={draft.role} onChange={(event) => edit({ role: event.target.value })}
                    placeholder={t("workspace.rolePlaceholder")} />
                </label>
              </div>
              <div className="rya-research">
                <SessionToggle icon={Search} label={t("workspace.research")} description={t("workspace.researchDescription")}
                  checked={draft.researchEnabled} onChange={(researchEnabled) => edit({ researchEnabled })} />
                {draft.researchEnabled && (
                  <div className="rya-research-body">
                    <div className="rya-research-actions">
                      <span>{t(!draft.company.trim() ? "workspace.researchNeedsCompany" : "workspace.researchUsesKey")}</span>
                      <button type="button" className="rya-button" onClick={() => void researchCompany()}
                        disabled={!draft.company.trim() || researching}>
                        {t(researching ? "workspace.researching" : research ? "workspace.researchAgain" : "workspace.researchStart")}
                      </button>
                    </div>
                    {researchError?.key === researchKey(draft.company, draft.role) && <p role="alert" className="rya-error">{researchError.message}</p>}
                    {research && (
                      <details open>
                        <summary>{t("workspace.researchResult")}</summary>
                        <p className="rya-research-summary">{research.summary}</p>
                        <ul className="rya-source-list">
                          {research.sources.map((source) => <li key={source.url}>
                            <a href={source.url} target="_blank" rel="noreferrer">{source.title} <ArrowUpRight size={13} /></a>
                          </li>)}
                        </ul>
                      </details>
                    )}
                  </div>
                )}
              </div>
            </>}

            <div className="rya-fields">
              <label>{t("workspace.interviewerLanguage")}
                <select value={draft.interviewerLanguage} onChange={(event) => edit({ interviewerLanguage: event.target.value as SessionDraft["interviewerLanguage"] })}>
                  {OTHER_LANGUAGES.map((language) => <option key={language} value={language}>{t(`workspace.languages.${language || "auto"}`)}</option>)}
                </select>
              </label>
              <label>{t("workspace.yourLanguage")}
                <select value={draft.yourLanguage} onChange={(event) => edit({ yourLanguage: event.target.value as SessionDraft["yourLanguage"] })}>
                  {YOUR_LANGUAGES.map((language) => <option key={language} value={language}>{t(`workspace.languages.${language}`)}</option>)}
                </select>
              </label>
              {!isTranslation && <>
                <label>{t("workspace.length")}
                  <select value={draft.length} onChange={(event) => edit({ length: event.target.value as SessionDraft["length"] })}>
                    {LENGTHS.map((length) => <option key={length} value={length}>{t(`settings.lengths.${length}`)}</option>)}
                  </select>
                </label>
                <label>{t("workspace.format")}
                  <select value={draft.format} onChange={(event) => edit({ format: event.target.value as SessionDraft["format"] })}>
                    {FORMATS.map((format) => <option key={format} value={format}>{t(`workspace.formats.${format}`)}</option>)}
                  </select>
                </label>
              </>}
            </div>
          </div>
        ) : (
          <div className="rya-step-content">
            <div className="rya-page-heading">
              <h1 tabIndex={-1}>{t("workspace.contextTitle")}</h1>
              <p>{t(isTranslation ? "workspace.translationDescription" : "workspace.contextDescription")}</p>
            </div>
            {!isTranslation && <SessionContextForm draft={draft} edit={edit} onProfileChanged={onProfileChanged} />}
            <div className="rya-context-automation">
              {!isTranslation && (
                <SessionToggle icon={Sparkles} label={t("workspace.autoAnswer")} description={t("workspace.autoAnswerDescription")}
                  checked={draft.autoAnswer} onChange={(autoAnswer) => edit({ autoAnswer })} />
              )}
              <SessionToggle icon={Languages} label={t("workspace.autoTranslate")} description={t("workspace.autoTranslateDescription")}
                checked={isTranslation || draft.autoTranslate} disabled={isTranslation}
                onChange={(autoTranslate) => edit({ autoTranslate })} />
            </div>
            <div className="rya-settings-links">
              <button type="button" className="rya-button" onClick={onSettings}><SlidersHorizontal size={16} />{t("workspace.aiSettings")}</button>
              <button type="button" className="rya-button" onClick={onShortcuts}><ListChecks size={16} />{t("workspace.shortcuts")}</button>
            </div>
          </div>
        )}
      </div>
      {!practice && (
        <footer className="rya-workspace-footer">
          {step === "context" && <button type="button" className="rya-button rya-quiet" onClick={() => gotoStep("configuration")}>
            <ArrowLeft size={16} />{t("workspace.back")}
          </button>}
          <div className="rya-footer-actions">
            <button type="button" className="rya-button" onClick={() => { focusNextHeading.current = true; setPractice(true); }}>{t("workspace.practice")}</button>
            {step === "configuration" ? (
              <button type="button" className="rya-button rya-primary" onClick={() => gotoStep("context")}>
                {t("workspace.continue")}<ArrowRight size={16} />
              </button>
            ) : (
              <button type="button" className="rya-button rya-primary" onClick={onPreflight}>
                <Mic size={16} />{t(sessionRunning ? "workspace.returnToLive" : "workspace.liveStart")}
              </button>
            )}
          </div>
        </footer>
      )}
    </section>
  );
}
