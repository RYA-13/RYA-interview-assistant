/** Turns a raw backend message into one of a few causes the UI can explain. */
export type ErrorCause = "noQuestion" | "key" | "signIn" | "quota" | "timeout" | "network" | "unknown";

const RULES: ReadonlyArray<readonly [ErrorCause, RegExp]> = [
  ["noQuestion", /no interviewer speech/i],
  ["signIn", /not signed in|sign in under|sign-in/i],
  ["key", /api key|\b401\b|\b403\b|unauthorized/i],
  ["quota", /\b429\b|rate.?limit|quota/i],
  ["timeout", /timed? ?out|too long/i],
  ["network", /network|connect|dns|offline|unreachable/i],
];

export function errorCause(message: string): ErrorCause {
  return RULES.find(([, pattern]) => pattern.test(message))?.[0] ?? "unknown";
}

/** Why a live session is in trouble, from the backend's session error. */
export type SessionCause = "interviewer" | "microphone" | "quota" | "permission" | "key" | "network" | "unknown";

const SESSION_RULES: ReadonlyArray<readonly [SessionCause, RegExp]> = [
  ["quota", /\b429\b|rate.?limit|quota/i],
  ["key", /api key|\b401\b|\b403\b|unauthorized/i],
  ["permission", /permission/i],
  ["interviewer", /interviewer|system audio/i],
  ["microphone", /microphone/i],
  ["network", /network|connect|dns|offline|unreachable/i],
];

export function sessionCause(message: string): SessionCause {
  return SESSION_RULES.find(([, pattern]) => pattern.test(message))?.[0] ?? "unknown";
}
