import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { events, mockCommands, type AnswerState_Serialize as AnswerState, type SavedAnswer_Serialize as SavedAnswer } from "../bindings";
import { setAppLanguage } from "../i18n";
import { AnswerHistory } from "./AnswerHistory";

function saved(overrides: Partial<SavedAnswer> = {}): SavedAnswer {
  return {
    id: "ans-1",
    session_id: "s1",
    question: "Tell me about a hard bug",
    text: "I traced a race condition.\nThen I fixed it.",
    provider: "openai",
    first_token_ms: 1240,
    ...overrides,
  };
}

function terminal(overrides: Partial<AnswerState> = {}): AnswerState {
  return {
    id: "a1",
    session_id: "s1",
    question: "q",
    text: "t",
    phase: "Complete",
    error: null,
    revision: 3,
    ...overrides,
  };
}

describe("AnswerHistory", () => {
  beforeEach(async () => {
    await setAppLanguage("en");
  });

  it("asks to select a session when none is selected", () => {
    mockCommands({});
    render(<AnswerHistory sessionId={null} />);
    expect(screen.getByText("Select a session to see its saved answers.")).toBeInTheDocument();
  });

  it("lists saved answers with provider and first-token time", async () => {
    const list = vi.fn(() => [saved(), saved({ id: "ans-2", question: "Salary?", first_token_ms: null })]);
    mockCommands({ listSessionAnswers: list });
    render(<AnswerHistory sessionId="s1" />);

    const items = await screen.findAllByTestId("answer-history-item");
    expect(list).toHaveBeenCalledWith({ sessionId: "s1" });
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Tell me about a hard bug");
    expect(items[0]).toHaveTextContent("I traced a race condition.");
    expect(items[0]).toHaveTextContent("openai");
    expect(items[0]).toHaveTextContent("First token 1.2 s");
    expect(items[1]).toHaveTextContent("First token time unknown");
  });

  it("shows an empty state", async () => {
    mockCommands({ listSessionAnswers: () => [] });
    render(<AnswerHistory sessionId="s1" />);
    expect(await screen.findByText("No saved answers in this session yet.")).toBeInTheDocument();
  });

  it("never shows answers of a previously selected session, even if its response arrives late", async () => {
    let releaseFirst: (answers: SavedAnswer[]) => void = () => {};
    mockCommands({
      listSessionAnswers: ({ sessionId }) =>
        sessionId === "s1"
          ? new Promise<SavedAnswer[]>((resolve) => {
              releaseFirst = resolve;
            })
          : [saved({ id: "b", session_id: "s2", question: "Second session question" })],
    });
    const view = render(<AnswerHistory sessionId="s1" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading answers…");

    view.rerender(<AnswerHistory sessionId="s2" />);
    expect(await screen.findByText("Second session question")).toBeInTheDocument();

    await act(async () => {
      releaseFirst([saved({ question: "First session question" })]);
    });
    expect(screen.queryByText("First session question")).not.toBeInTheDocument();
    expect(screen.getByText("Second session question")).toBeInTheDocument();
  });

  it("clears the previous session's answers while the next one loads", async () => {
    let releaseSecond: (answers: SavedAnswer[]) => void = () => {};
    mockCommands({
      listSessionAnswers: ({ sessionId }) =>
        sessionId === "s1"
          ? [saved({ question: "First session question" })]
          : new Promise<SavedAnswer[]>((resolve) => {
              releaseSecond = resolve;
            }),
    });
    const view = render(<AnswerHistory sessionId="s1" />);
    await screen.findByText("First session question");

    view.rerender(<AnswerHistory sessionId="s2" />);
    expect(screen.queryByText("First session question")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading answers…");
    await act(async () => {
      releaseSecond([]);
    });
    expect(await screen.findByText("No saved answers in this session yet.")).toBeInTheDocument();
  });

  it("reloads when an answer for this session finishes, and ignores other sessions and live tokens", async () => {
    let rows: SavedAnswer[] = [];
    const list = vi.fn(() => rows);
    mockCommands({ listSessionAnswers: list });
    render(<AnswerHistory sessionId="s1" />);
    await screen.findByText("No saved answers in this session yet.");
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    // Give the answer-state subscription a tick to attach.
    await act(async () => {});

    await act(async () => {
      await events.answerStateEvent.emit(terminal({ phase: "Streaming", revision: 2 }));
      await events.answerStateEvent.emit(terminal({ session_id: "other", revision: 4 }));
    });
    expect(list).toHaveBeenCalledTimes(1);

    rows = [saved({ question: "Fresh answer" })];
    await act(async () => {
      await events.answerStateEvent.emit(terminal());
    });
    expect(await screen.findByText("Fresh answer")).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("reports a load error and retries", async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce({ kind: "Storage", message: "Database locked" })
      .mockResolvedValueOnce([saved()]);
    mockCommands({ listSessionAnswers: list });
    const user = userEvent.setup();
    render(<AnswerHistory sessionId="s1" />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Database locked");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Tell me about a hard bug")).toBeInTheDocument();
  });
});
