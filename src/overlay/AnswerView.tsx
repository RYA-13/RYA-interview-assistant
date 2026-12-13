import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TriangleAlert } from "lucide-react";

import type { AnswerState, AnswerSettings } from "../bindings";
import { toScript } from "../utils/answerScript";
import { errorCause } from "../utils/errorCopy";
import { Rich } from "../utils/rich";

type Provider = AnswerSettings["provider"];

/** Said aloud while waiting; it follows the interview language, not the interface language. */
const FILLER = {
  En: "That's a good question. Let me think about it for a second.",
  Id: "Pertanyaan yang bagus. Saya pikirkan sebentar, ya.",
} as const;
/** Fast providers answer before this, and a filler that flashes by only distracts. */
const FILLER_DELAY_MS = 1200;

/** The answer as a script: opening line first, the rest below, reading position left at the top. */
export function AnswerScriptView({ answer, size, lang }: { answer: AnswerState; size: number; lang?: string }) {
  const { t } = useTranslation();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState(false);
  const { opener, blocks } = toScript(answer.text);

  const measure = useCallback(() => {
    const box = boxRef.current;
    if (box) setMore(box.scrollHeight - box.scrollTop - box.clientHeight > 4);
  }, []);
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = 0;
  }, [answer.id]);
  useEffect(measure, [measure, answer.text, size]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure]);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={boxRef}
        onScroll={measure}
        data-testid="overlay-answer-text"
        aria-busy={answer.phase === "Streaming"}
        className="h-full select-text overflow-y-auto whitespace-pre-wrap px-3.5 pt-1 pb-3 text-ink"
        style={{ fontSize: size, lineHeight: 1.5 }}
      >
        <span className="block text-xs font-bold text-accent">{t("overlay.startWith")}</span>
        <p lang={lang} className="mb-2.5 font-semibold leading-snug"
          style={{ fontSize: `calc(${size}px + var(--opener-bump, 4px))` }}>
          <Rich text={opener} />{" "}
        </p>
        <div lang={lang} className={blocks.length > 0 ? "border-t border-line pt-2.5" : undefined}>
          {blocks.map((block, index) => block.kind === "text" ? (
            <p key={index} className="mt-2 first:mt-0"><Rich text={block.text} />{" "}</p>
          ) : (
            <ol key={index} className="mt-2 space-y-1.5 first:mt-0">
              {block.items.map((item, position) => (
                <li key={position} className="relative pl-7">
                  <span aria-hidden="true"
                    className="absolute top-[0.15em] left-0 grid h-[19px] w-[19px] place-items-center rounded-[5px] bg-raised font-mono text-[11px] font-bold">
                    {position + 1}
                  </span>
                  <Rich text={item} />{" "}
                </li>
              ))}
            </ol>
          ))}
        </div>
      </div>
      {more && (
        <button
          type="button"
          className="btn absolute right-2 bottom-1.5 min-h-6 rounded-full bg-raised px-2.5 text-xs"
          onClick={() => {
            const box = boxRef.current;
            box?.scrollBy({ top: box.clientHeight * 0.8, behavior: "smooth" });
          }}
        >
          ↓ {t("overlay.more")}
        </button>
      )}
    </div>
  );
}

/** Shown until the first words arrive: the question, something to say, and how long it has been. */
export function WaitingView(props: WaitingProps) {
  // A new question starts the clock again.
  return <Waiting key={props.question} {...props} />;
}

interface WaitingProps {
  question: string;
  provider: Provider | null;
  language: AnswerSettings["language"];
}

function Waiting({ question, provider, language }: WaitingProps) {
  const { t } = useTranslation();
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Date.now() - started), 200);
    return () => window.clearInterval(timer);
  }, []);

  const filler = language === "Id" ? FILLER.Id : FILLER.En;
  const providerName = provider ? t(`settings.providers.${provider}`) : t("overlay.providerFallback");

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pt-2 pb-3">
      <p data-testid="overlay-answer-question" className="select-text text-lg leading-7 text-ink">
        {question}
      </p>
      {elapsed >= FILLER_DELAY_MS && (
        <div className="mt-3 rounded-panel bg-surface px-3.5 py-3">
          <p className="mb-1 text-xs font-semibold text-accent">{t("overlay.fillerLabel")}</p>
          <p className="text-[17px] font-semibold leading-6">{filler}</p>
        </div>
      )}
      <p className="mt-3 flex items-start gap-2 text-xs leading-5 text-muted">
        <span className="live-dot mt-1.5 bg-accent" aria-hidden="true" />
        <span>
          <span className="font-mono tabular-nums">{t("overlay.seconds", { count: Math.floor(elapsed / 1000) })}</span>
          {" · "}
          {t(provider === "Codex" ? "overlay.composingAtOnce" : "overlay.composing", { provider: providerName })}
        </span>
      </p>
    </div>
  );
}

/** One error slot: what happened, where to fix it, and the raw detail. */
export function AnswerProblem({ message, testId }: { message: string; testId: string }) {
  const { t } = useTranslation();
  const cause = errorCause(message);
  if (cause === "noQuestion") {
    return (
      <p data-testid={testId} className="px-4 pt-3 text-sm text-muted">
        {t("overlay.problem.noQuestion")}
      </p>
    );
  }
  return (
    <div role="alert" data-testid={testId} className="flex gap-2.5 px-4 pt-3 pb-2">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-bad" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[17px] font-semibold leading-6">{t("overlay.problem.title")}</p>
        <p className="mt-1 text-sm text-muted">{t(`overlay.problem.${cause}`)}</p>
        <p className="mt-2 select-text break-words font-mono text-xs text-subtle">
          {t("overlay.problem.detail")}: {message}
        </p>
      </div>
    </div>
  );
}
