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
  const [screenRequested, setScreenRequested] = useState(false);
  const requestScreen = pane === "ScreenRecording" && state === "Denied" && !screenRequested;
  const requestSpeech = pane === "SpeechRecognition" && state === "NotDetermined";

  if (!requestScreen && !requestSpeech) return null;

  async function request() {
    setPending(true);
    try {
      if (requestScreen) {
        // macOS may silently decline a second request. The user can still enable access in Settings.
        await commands.requestSystemAudioPermission();
        setScreenRequested(true);
      } else {
        await commands.requestAppleSpeechPermission();
      }
      onRequested();
    } catch (error) {
      onError(error);
    } finally {
      setPending(false);
    }
  }

  return (
    <button type="button" className="btn" disabled={pending}
      aria-label={`${t("permissions.request")}: ${label}`}
      onClick={() => void request()}>
      {t("permissions.request")}
    </button>
  );
}
