import { useState } from "react";
import { useTranslation } from "react-i18next";

import { commands, type PermissionState, type PrivacyPane } from "../bindings";
import { formatIpcError } from "../utils/error";
import type { Permissions } from "./usePermissionStatus";

export function PermissionRequestButton({ pane, state, label, permissions, onError, className = "btn" }: {
  pane: PrivacyPane;
  state: PermissionState;
  label: string;
  permissions: Permissions;
  onError: (message: string) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const requestScreen = pane === "ScreenRecording" && state === "Denied" && !permissions.screenRequested;
  const requestMicrophone = pane === "Microphone" && state === "NotDetermined";
  const requestSpeech = pane === "SpeechRecognition" && state === "NotDetermined";

  if (!requestScreen && !requestMicrophone && !requestSpeech) return null;

  async function request() {
    onError("");
    setPending(true);
    try {
      if (requestScreen) {
        await commands.requestSystemAudioPermission();
      } else if (requestMicrophone) {
        await commands.requestMicrophonePermission();
      } else {
        await commands.requestAppleSpeechPermission();
      }
      permissions.onRequested(pane);
    } catch (error) {
      onError(formatIpcError(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <button type="button" className={className} disabled={pending}
      aria-label={`${t("permissions.request")}: ${label}`}
      onClick={() => void request()}>
      {t("permissions.request")}
    </button>
  );
}
