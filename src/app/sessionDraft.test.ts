import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";

import { acceleratorFrom } from "./accelerator";
import { sessionSetup, streamLanguages, useSessionDraft } from "./sessionDraft";

beforeEach(() => window.localStorage.clear());

const load = () => renderHook(() => useSessionDraft()).result.current[0];
const store = (value: object) => window.localStorage.setItem("rya.session-draft.v1", JSON.stringify(value));

it("starts with automatic answers on and translation off", () => {
  const draft = load();
  expect(draft.autoAnswer).toBe(true);
  expect(sessionSetup(draft)).toMatchObject({
    auto_answer: true, auto_translate: false, translate_language: null, answer_language: "En",
  });
});

it("moves a draft with two language choices to one interview language plus a target", () => {
  store({ interviewerLanguage: "en", yourLanguage: "id", autoTranslate: true, autoAnswer: false });
  const draft = load();
  expect(draft).toMatchObject({ language: "en", translateTo: "id", autoAnswer: true });
  expect(sessionSetup(draft)).toMatchObject({
    answer_language: "En", translate_language: "Id", auto_translate: true,
  });
});

it("keeps a deliberate off choice for automatic answers", () => {
  store({ language: "id", translateTo: "", autoAnswer: false });
  expect(load()).toMatchObject({ language: "id", autoAnswer: false });
});

it("always has a target in translate-only mode and listens to you in that language", () => {
  store({ mode: "Translate", language: "en", translateTo: "" });
  const draft = load();
  expect(sessionSetup(draft)).toMatchObject({ auto_answer: false, auto_translate: true, translate_language: "Id" });
  expect(streamLanguages(draft)).toEqual({ interviewer: "en", microphone: "id" });
});

it("records shortcuts from the physical keys and refuses bare letters", () => {
  const press = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  expect(acceleratorFrom({ ...press, code: "Digit1", metaKey: true, shiftKey: true })).toBe("CommandOrControl+Shift+1");
  expect(acceleratorFrom({ ...press, code: "KeyH", altKey: true })).toBe("Alt+H");
  expect(acceleratorFrom({ ...press, code: "ArrowUp", metaKey: true })).toBe("CommandOrControl+ArrowUp");
  expect(acceleratorFrom({ ...press, code: "KeyH", shiftKey: true })).toBeNull();
  expect(acceleratorFrom({ ...press, code: "MetaLeft", metaKey: true })).toBeNull();
});
