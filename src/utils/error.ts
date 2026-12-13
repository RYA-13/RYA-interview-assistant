export function formatIpcError(err: unknown): string {
  if (typeof err === "string") {
    return err;
  }
  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    if (typeof record.message === "string") {
      return typeof record.kind === "string"
        ? `${record.kind}: ${record.message}`
        : record.message;
    }
    if (err instanceof Error) {
      return err.message;
    }
  }
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
