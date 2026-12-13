import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines, Headphones, Mic, Play, RotateCcw, X } from "lucide-react";

import { commands, type AudioDevices } from "../bindings";
import { formatIpcError } from "../utils/error";
import { PermissionGuide } from "./PermissionGuide";

const BARS = [9, 13, 21, 26, 16, 29, 35, 24, 38, 44, 33, 46, 35, 29, 38, 25, 19, 27, 17, 12, 8];
let nextCheck = 0;
let captureQueue = Promise.resolve();

function queueCapture(operation: () => Promise<unknown>) {
  const result = captureQueue.then(operation);
  captureQueue = result.then(() => undefined, () => undefined);
  return result;
}

type Reading = {
  key: string;
  rms: number;
  error: string | null;
};

export function AudioCheckDialog({ keyConfigured, onCancel, onSettings, onStart }: {
  keyConfigured: boolean;
  onCancel: () => void;
  onSettings: () => void;
  onStart: (microphoneId: string | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const checkId = useRef<string | null>(null);
  const [devices, setDevices] = useState<AudioDevices>({ inputs: [], outputs: [] });
  const [microphone, setMicrophone] = useState("");
  const [speaker, setSpeaker] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [reading, setReading] = useState<Reading | null>(null);
  const [deviceError, setDeviceError] = useState("");
  const [speakerStatus, setSpeakerStatus] = useState<"idle" | "playing" | "played">("idle");
  const [speakerError, setSpeakerError] = useState("");
  const [startError, setStartError] = useState("");
  const [starting, setStarting] = useState(false);
  const key = JSON.stringify([microphone, attempt]);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    let active = true;
    commands.listAudioDevices()
      .then((result) => { if (active) { setDevices(result); setDeviceError(""); } })
      .catch((err: unknown) => { if (active) setDeviceError(formatIpcError(err)); });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    let active = true;
    let frame: ReturnType<typeof setTimeout> | undefined;
    const id = `audio-check-${++nextCheck}`;
    checkId.current = id;
    const poll = async () => {
      try {
        const sample = await commands.microphoneCheckReading(id);
        if (!active) return;
        if (!sample) return;
        setReading({ key, rms: sample.rms ?? 0, error: sample.error });
        if (!sample.error) frame = setTimeout(() => void poll(), 85);
      } catch (err) {
        if (active) setReading({ key, rms: 0, error: formatIpcError(err) });
      }
    };
    void queueCapture(() => commands.startMicrophoneCheck(id, microphone || null))
      .then(() => { if (active) void poll(); })
      .catch((err: unknown) => { if (active) setReading({ key, rms: 0, error: formatIpcError(err) }); });
    return () => {
      active = false;
      clearTimeout(frame);
      void queueCapture(() => commands.stopMicrophoneCheck(id)).catch(() => {});
    };
  }, [key, microphone]);

  const current = reading?.key === key ? reading : null;
  const heard = !current?.error && (current?.rms ?? 0) > 0.012;
  const level = heard ? Math.min(1, Math.sqrt(current?.rms ?? 0) * 2.15) : 0;
  const tonePlaying = speakerStatus === "playing";

  async function playTone() {
    setSpeakerStatus("playing");
    setSpeakerError("");
    try {
      await commands.testSpeaker(speaker || null);
      setSpeakerStatus("played");
    } catch (err) {
      setSpeakerError(formatIpcError(err));
      setSpeakerStatus("idle");
    }
  }

  async function start() {
    const id = checkId.current;
    if (!id || starting) return;
    setStarting(true);
    setStartError("");
    try {
      await queueCapture(() => commands.stopMicrophoneCheck(id));
      await onStart(microphone || null);
    } catch (err) {
      setStartError(formatIpcError(err));
      setStarting(false);
      setAttempt((value) => value + 1);
    }
  }

  return (
    <dialog ref={dialog} className="rya-audio-modal" aria-labelledby="audio-check-title"
      aria-describedby="audio-check-description" onCancel={(event) => {
        event.preventDefault();
        if (!starting) onCancel();
      }}>
      <header className="rya-modal-heading">
        <div className="rya-modal-icon"><AudioLines size={22} aria-hidden="true" /></div>
        <button type="button" className="rya-icon-button" aria-label={t("workspace.close")}
          onClick={onCancel} disabled={starting}><X size={21} /></button>
        <div>
          <h2 id="audio-check-title">{t("workspace.audio.title")}</h2>
          <p id="audio-check-description">{t("workspace.audio.description")}</p>
        </div>
      </header>
      <div className="rya-audio-body">
        {deviceError && <p className="rya-error" role="alert">{deviceError}</p>}
        <section className="rya-audio-card" aria-labelledby="mic-label">
          <div className="rya-audio-card-heading">
            <label id="mic-label" htmlFor="rya-microphone"><Mic size={18} />{t("workspace.audio.microphone")}</label>
            <span role="status" className={heard ? "rya-audio-level is-heard" : "rya-audio-level"}>
              {t(!current ? "workspace.audio.connecting" : current.error ? "workspace.audio.unavailable" : heard ? "workspace.audio.detected" : "workspace.audio.quiet")}
            </span>
          </div>
          <select id="rya-microphone" value={microphone} disabled={starting}
            onChange={(event) => setMicrophone(event.target.value)}>
            <option value="">{t("workspace.audio.defaultDevice")}</option>
            {devices.inputs.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
          </select>
          <div className="rya-wave" aria-hidden="true">
            {BARS.map((height, index) => <i key={index} style={{ height: 4 + height * level }} />)}
          </div>
          {current?.error && (
            <div className="rya-audio-feedback">
              <p className="rya-error" role="alert">{current.error}</p>
              <button type="button" className="rya-button" disabled={starting} onClick={() => setAttempt((n) => n + 1)}>
                <RotateCcw size={15} />{t("profile.retry")}
              </button>
            </div>
          )}
        </section>
        <section className="rya-audio-card">
          <label htmlFor="rya-speaker"><Headphones size={18} />{t("workspace.audio.speaker")}</label>
          <div className="rya-speaker-controls">
            <select id="rya-speaker" value={speaker} disabled={starting || tonePlaying}
              onChange={(event) => {
                setSpeaker(event.target.value);
                setSpeakerStatus("idle");
                setSpeakerError("");
              }}>
              <option value="">{t("workspace.audio.defaultDevice")}</option>
              {devices.outputs.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
            </select>
            <button type="button" className="rya-button" onClick={() => void playTone()} disabled={starting || tonePlaying}>
              <Play size={15} />{t(tonePlaying ? "workspace.audio.playing" : "workspace.audio.testSpeaker")}
            </button>
          </div>
          <p className="rya-muted" role="status">{t(speakerStatus === "played" ? "workspace.audio.played" : "workspace.audio.outputHint")}</p>
          {speakerError && <p className="rya-error" role="alert">{speakerError}</p>}
        </section>
        {!keyConfigured && (
          <div className="rya-audio-feedback">
            <p className="rya-muted">{t("workspace.audio.missingKey")}</p>
            <button type="button" className="rya-button" onClick={onSettings}>{t("workspace.aiSettings")}</button>
          </div>
        )}
        <PermissionGuide />
        {startError && <p className="rya-error" role="alert">{startError}</p>}
      </div>
      <footer className="rya-modal-footer">
        <button type="button" className="rya-button rya-quiet" onClick={onCancel} disabled={starting}>{t("workspace.cancel")}</button>
        <button type="button" className="rya-button rya-primary" onClick={() => void start()}
          disabled={!keyConfigured || !current || Boolean(current.error) || starting || tonePlaying}>
          {t(starting ? "workspace.audio.starting" : "workspace.audio.start")}
        </button>
      </footer>
    </dialog>
  );
}
