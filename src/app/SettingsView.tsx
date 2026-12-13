import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  commands, type OverlayState, type PermissionStatus, type PrivacyPane,
  type ShortcutBindingStatus_Serialize,
} from "../bindings";
import { setAppLanguage, type SupportedLanguage } from "../i18n";
import { ANSWER_SIZE_KEY, ANSWER_SIZES, readAnswerSize } from "../overlay/useAnswerContext";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { formatIpcError } from "../utils/error";
import { PermissionRequestButton } from "./PermissionRequestButton";
import { SettingsTab } from "./SettingsTab";
import { ShortcutsSection } from "./ShortcutsSection";
import { SpeechEngineCard } from "./SpeechEngineCard";

// Risk-spike diagnostics ship only in development builds.
const Diagnostics = import.meta.env.DEV ? lazy(() => import("./Diagnostics")) : null;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function ToggleRow({ label, hint, checked, onChange }: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <div className="flex min-h-[42px] items-center gap-3 border-b border-line py-1.5">
      <p className="flex-1">
        {label}
        {hint && <span className="hint block">{hint}</span>}
      </p>
      <Switch hideLabel label={label} checked={checked} onChange={onChange} />
    </div>
  );
}

function OverlaySection({ overlay, onToggleVisible, onToggleProtection, onToggleClickThrough }: {
  overlay: OverlayState;
  onToggleVisible: () => void;
  onToggleProtection: () => void;
  onToggleClickThrough: () => void;
}) {
  const { t } = useTranslation();
  const [size, setSize] = useState(() => readAnswerSize() as (typeof ANSWER_SIZES)[number]);

  function choose(next: (typeof ANSWER_SIZES)[number]) {
    setSize(next);
    try {
      // The overlay window picks this up through the storage event.
      localStorage.setItem(ANSWER_SIZE_KEY, String(next));
    } catch {
      // The size then applies only until restart.
    }
  }

  return (
    <div>
      <ToggleRow label={t("controls.visible")} checked={overlay.visible} onChange={onToggleVisible} />
      <ToggleRow label={t("controls.contentProtected")} hint={t("controls.contentProtectedHint")}
        checked={overlay.content_protected} onChange={onToggleProtection} />
      <ToggleRow label={t("controls.clickThrough")} hint={t("controls.clickThroughHint")}
        checked={overlay.click_through} onChange={onToggleClickThrough} />
      <div className="flex min-h-[42px] items-center gap-3 py-1.5">
        <p className="flex-1">{t("controls.answerSize")}</p>
        <Segmented label={t("controls.answerSize")} value={size} onChange={choose}
          options={ANSWER_SIZES.map((value) => ({ value, label: String(value) }))} />
      </div>
    </div>
  );
}

function PermissionsSection({ revision, onChanged }: { revision: number; onChanged: () => void }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const refresh = () => {
      commands
        .getPermissionStatus()
        .then((next) => {
          if (active) setStatus(next);
        })
        .catch((err: unknown) => {
          if (active) setError(formatIpcError(err));
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [revision]);

  if (!status) return <p className={error ? "text-xs text-bad" : "hint"}>{error || t("permissions.checking")}</p>;

  const rows: Array<[PrivacyPane, string, PermissionStatus["microphone"]]> = [
    ["ScreenRecording", t("permissions.screenRecording"), status.screen_recording],
    ["Microphone", t("permissions.microphone"), status.microphone],
    ["SpeechRecognition", t("permissions.speechRecognition"), status.speech_recognition],
  ];

  return (
    <div>
      {rows.map(([pane, label, state]) => (
        <div key={pane} className="flex min-h-[42px] flex-wrap items-center gap-2.5 border-b border-line py-1">
          <span className="min-w-40 flex-1">{label}</span>
          <span className={`text-xs ${state === "Granted" ? "text-ok" : "text-warn"}`}>
            {t(`permissions.state.${state}`)}
          </span>
          <PermissionRequestButton pane={pane} state={state} label={label}
            onRequested={() => { setError(""); onChanged(); }}
            onError={(err) => setError(formatIpcError(err))} />
          {(pane !== "SpeechRecognition" || state !== "NotDetermined") && (
            <button type="button" className="btn btn-quiet" aria-label={`${t("permissions.openSettings")}: ${label}`}
              onClick={() => void commands.openPrivacySettings(pane).catch((err: unknown) => setError(formatIpcError(err)))}>
              {t("permissions.openSettings")}
            </button>
          )}
        </div>
      ))}
      {status.screen_recording === "Denied" && (
        <p className="hint mt-2">{t("permissions.screenRecordingAdd")} {t("permissions.restartHint")}</p>
      )}
      {error && <p role="alert" className="text-xs text-bad">{error}</p>}
    </div>
  );
}

interface SettingsViewProps {
  overlay: OverlayState;
  shortcuts: ShortcutBindingStatus_Serialize[];
  onShortcuts: (shortcuts: ShortcutBindingStatus_Serialize[]) => void;
  onToggleVisible: () => void;
  onToggleProtection: () => void;
  onToggleClickThrough: () => void;
  onChanged: () => void;
}

export function SettingsView({ overlay, shortcuts, onShortcuts, onChanged, ...overlayActions }: SettingsViewProps) {
  const { t, i18n } = useTranslation();
  const [diagnostics, setDiagnostics] = useState(false);
  const [permissionRevision, setPermissionRevision] = useState(0);
  const language: SupportedLanguage = i18n.language === "en" ? "en" : "id";

  function refreshPermissions() {
    setPermissionRevision((value) => value + 1);
    onChanged?.();
  }

  return (
    <>
      <h1 className="mb-4 font-serif text-[28px] leading-9 font-medium">{t("nav.settings")}</h1>
      <Section title={t("prefs.answerAi")}><SettingsTab onChanged={onChanged} /></Section>
      <Section title={t("prefs.transcription")}>
        <SpeechEngineCard permissionRevision={permissionRevision} onChanged={refreshPermissions} />
      </Section>
      <Section title={t("prefs.overlay")}><OverlaySection overlay={overlay} {...overlayActions} /></Section>
      <Section title={t("prefs.shortcuts")}>
        <ShortcutsSection shortcuts={shortcuts} onChange={onShortcuts} />
      </Section>
      <Section title={t("prefs.permissions")}>
        <PermissionsSection revision={permissionRevision} onChanged={refreshPermissions} />
      </Section>
      <Section title={t("prefs.general")}>
        <div className="flex items-center gap-3">
          <p className="flex-1">{t("language.label")}</p>
          <Segmented label={t("language.label")} value={language} onChange={(next) => void setAppLanguage(next)}
            options={[{ value: "id", label: "Indonesia" }, { value: "en", label: "English" }]} />
        </div>
      </Section>
      {Diagnostics && (
        <Section title={t("prefs.developer")}>
          <button type="button" className="btn" aria-expanded={diagnostics}
            onClick={() => setDiagnostics((value) => !value)}>
            {t("spikes.title")}
          </button>
          {diagnostics && <Suspense fallback={null}><Diagnostics /></Suspense>}
        </Section>
      )}
    </>
  );
}
