import { useState } from "react";
import { useTranslation } from "react-i18next";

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
    <div>
      <h1 className="font-serif text-[28px] leading-9 font-medium">{t("workspace.practice")}</h1>
      <p className="mt-1 text-muted">
        {t("workspace.practiceDescription", { mode: t(`workspace.modes.${mode}.title`) })}
      </p>
      <div className="mt-5 rounded-panel bg-surface px-6 py-5">
        {completed ? (
          <>
            <h2 className="font-serif text-lg font-semibold">{t("workspace.practiceCompleted")}</h2>
            <ol className="mt-3 space-y-3">
              {answers.map((answer, item) => (
                <li key={item} className="border-t border-line pt-3">
                  <strong className="font-medium">{question(item)}</strong>
                  <p className="mt-1 whitespace-pre-wrap text-muted select-text">{answer}</p>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <>
            <p className="hint">{t("workspace.practiceProgress", { current: index + 1, total: answers.length })}</p>
            <h2 className="mt-1 font-serif text-xl leading-7 font-semibold">{question(index)}</h2>
            <label htmlFor="practice-response" className="field-label mt-4">
              {t(isTranslation ? "workspace.practiceTranslation" : "workspace.practiceResponse")}
            </label>
            <textarea id="practice-response" className="field" rows={5} maxLength={4000} value={answers[index]}
              onChange={(event) => {
                const text = event.target.value;
                setAnswers((items) => items.map((item, position) => position === index ? text : item));
              }} />
          </>
        )}
        <details className="mt-4" open={completed}>
          <summary className="cursor-pointer text-[13px] text-muted">{t("workspace.practiceGuide")}</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">{checks.map((item) => <li key={item}>{item}</li>)}</ul>
        </details>
      </div>
      <div className="mt-4 flex justify-between gap-2">
        <button type="button" className="btn btn-large" onClick={() => {
          if (completed) {
            setCompleted(false);
            setIndex(answers.length - 1);
          } else if (index > 0) {
            setIndex(index - 1);
          } else {
            onBack();
          }
        }}>{t("workspace.back")}</button>
        {completed ? (
          <button type="button" className="btn btn-primary btn-large" onClick={() => {
            setIndex(0); setAnswers(["", "", ""]); setCompleted(false);
          }}>{t("workspace.practiceAgain")}</button>
        ) : (
          <button type="button" className="btn btn-primary btn-large" disabled={!answers[index].trim()}
            onClick={() => index === answers.length - 1 ? setCompleted(true) : setIndex(index + 1)}>
            {t(index === answers.length - 1 ? "workspace.practiceFinish" : "workspace.continue")}
          </button>
        )}
      </div>
    </div>
  );
}
