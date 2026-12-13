import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, ListChecks, RotateCcw } from "lucide-react";

import type { SessionMode } from "../bindings";

export function SessionPractice({ mode, language, onBack }: {
  mode: SessionMode;
  language: "id" | "en";
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<string[]>(["", "", ""]);
  const [completed, setCompleted] = useState(false);
  const isTranslation = mode === "Translate";
  const practiceLanguage = isTranslation ? (language === "id" ? "en" : "id") : language;
  const question = (item: number) => t(`workspace.practiceQuestions.${mode}.${item}`, { lng: practiceLanguage });
  const checks = [0, 1, 2].map((item) => t(`workspace.practiceChecks.${mode}.${item}`));

  return (
    <div className="rya-step-content">
      <div className="rya-page-heading">
        <h1 tabIndex={-1}>{t("workspace.practice")}</h1>
        <p>{t("workspace.practiceDescription", { mode: t(`workspace.modes.${mode}.title`) })}</p>
      </div>
      <div className="rya-practice-card">
        {completed ? (
          <>
            <h2>{t("workspace.practiceCompleted")}</h2>
            <ol className="rya-practice-review">
              {answers.map((answer, item) => <li key={item}>
                <strong>{question(item)}</strong><p>{answer}</p>
              </li>)}
            </ol>
          </>
        ) : (
          <>
            <p className="rya-practice-progress">{t("workspace.practiceProgress", { current: index + 1, total: answers.length })}</p>
            <h2>{question(index)}</h2>
            <label htmlFor="practice-response">{t(isTranslation ? "workspace.practiceTranslation" : "workspace.practiceResponse")}</label>
            <textarea id="practice-response" rows={5} maxLength={4000} value={answers[index]}
              onChange={(event) => {
                const text = event.target.value;
                setAnswers((items) => items.map((item, position) => position === index ? text : item));
              }} />
          </>
        )}
        <details open={completed}>
          <summary><ListChecks size={17} />{t("workspace.practiceGuide")}</summary>
          <ul>{checks.map((item) => <li key={item}>{item}</li>)}</ul>
        </details>
      </div>
      <div className="rya-practice-actions">
        <button type="button" className="rya-button" onClick={() => {
          if (completed) {
            setCompleted(false);
            setIndex(answers.length - 1);
          } else if (index > 0) {
            setIndex(index - 1);
          } else {
            onBack();
          }
        }}><ArrowLeft size={16} />{t("workspace.back")}</button>
        {completed ? (
          <button type="button" className="rya-button rya-primary" onClick={() => {
            setIndex(0); setAnswers(["", "", ""]); setCompleted(false);
          }}><RotateCcw size={16} />{t("workspace.practiceAgain")}</button>
        ) : (
          <button type="button" className="rya-button rya-primary" disabled={!answers[index].trim()}
            onClick={() => index === answers.length - 1 ? setCompleted(true) : setIndex(index + 1)}>
            {t(index === answers.length - 1 ? "workspace.practiceFinish" : "workspace.continue")}<ArrowRight size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
