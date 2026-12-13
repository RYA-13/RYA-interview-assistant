import { useState } from "react";
import { useTranslation } from "react-i18next";

import { commands, type PermissionState, type PrivacyPane } from "../bindings";

export function PermissionRequestButton({ pane, state, label, onRequested, onError }: {
  pane: PrivacyPane;
  state: PermissionState;
  label: string;
  onRequested: () => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const request = pane === "ScreenRecording" && state === "Denied"
    ? commands.requestSystemAudioPermission
    : pane === "SpeechRecognition" && state === "NotDetermined"
      ? commands.requestAppleSpeechPermission
      : null;

  if (!request) return null;

  return (
    <button type="button" className="btn" disabled={pending}
      aria-label={`${t("permissions.request")}: ${label}`}
      onClick={() => {
        setPending(true);
        void request().then(onRequested, onError).finally(() => setPending(false));
      }}>
      {t("permissions.request")}
    </button>
  );
}
