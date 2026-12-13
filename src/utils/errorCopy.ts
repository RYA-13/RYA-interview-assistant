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
