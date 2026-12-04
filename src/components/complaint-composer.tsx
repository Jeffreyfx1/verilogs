import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { formatClock } from "@/components/complaint-view";
import { Button, inputClass } from "@/components/ui";
import { replyAdminComplaint, replyComplaint } from "@/lib/shop-fns";

const IMAGE_MAX = 1_200_000;
const AUDIO_MAX = 1_200_000;
const RECORD_MAX_MS = 120_000;

type PreviewImage = { name: string; dataUrl: string };
type PreviewAudio = { url: string; dataUrl: string; durationMs: number };

function recorderMime() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4", "audio/aac", "audio/wav"];
  return types.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read that recording."));
    reader.readAsDataURL(blob);
  });
}

export function ComplaintComposer({
  complaintId,
  mode,
  onSent,
}: {
  complaintId: string;
  mode: "admin" | "customer";
  onSent: () => void;
}) {
  const [body, setBody] = useState("");
  const [closeAs, setCloseAs] = useState<"awaiting_customer" | "resolved">("awaiting_customer");
  const [image, setImage] = useState<PreviewImage | null>(null);
  const [audio, setAudio] = useState<PreviewAudio | null>(null);
  const [phase, setPhase] = useState<"idle" | "recording" | "paused">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [canPause, setCanPause] = useState(true);
  const key = useRef(crypto.randomUUID());
  const fileRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const discardRef = useRef(false);
  const elapsedRef = useRef(0);
  const startedRef = useRef(0);

  const stopTracks = () => {
    const rec = recorderRef.current;
    rec?.stream.getTracks().forEach((track) => track.stop());
  };

  useEffect(() => () => {
    discardRef.current = true;
    if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
    else stopTracks();
  }, []);

  useEffect(() => {
    if (phase === "idle") return;
    const timer = window.setInterval(() => {
      const now = phase === "paused" ? elapsedRef.current : elapsedRef.current + (Date.now() - startedRef.current);
      setElapsed(now);
      if (now >= RECORD_MAX_MS && recorderRef.current && recorderRef.current.state === "recording") recorderRef.current.stop();
    }, 200);
    return () => window.clearInterval(timer);
  }, [phase]);

  const clearAudio = () => {
    setAudio((current) => {
      if (current) URL.revokeObjectURL(current.url);
      return null;
    });
  };

  const cancelRecording = () => {
    discardRef.current = true;
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") rec.stop();
    else stopTracks();
    setPhase("idle");
    setElapsed(0);
    elapsedRef.current = 0;
  };

  const startRecording = async () => {
    setError("");
    if (!window.isSecureContext) {
      setError("Voice notes need a secure page (https).");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser cannot record voice notes.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = recorderMime();
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const chunks: Blob[] = [];
      discardRef.current = false;
      elapsedRef.current = 0;
      startedRef.current = Date.now();
      setElapsed(0);
      setCanPause(typeof rec.pause === "function" && typeof rec.resume === "function");
      rec.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      rec.onerror = () => {
        setError("Recording was interrupted.");
        discardRef.current = true;
        setPhase("idle");
      };
      stream.getTracks().forEach((track) => {
        track.onended = () => {
          if (rec.state !== "inactive") rec.stop();
        };
      });
      rec.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        setPhase("idle");
        if (discardRef.current) return;
        const type = rec.mimeType || mime || "audio/webm";
        const blob = new Blob(chunks, { type });
        const durationMs = Math.min(RECORD_MAX_MS, Math.max(0, elapsedRef.current + (startedRef.current ? Date.now() - startedRef.current : 0)));
        if (!blob.size) {
          setError("That recording was empty. It was not sent.");
          return;
        }
        if (blob.size > AUDIO_MAX) {
          setError("Voice note must be under 1.2MB. It was not sent.");
          return;
        }
        void blobToDataUrl(blob).then((dataUrl) => {
          if (!dataUrl.startsWith("data:")) {
            setError("Could not read that recording. It was not sent.");
            return;
          }
          clearAudio();
          setImage(null);
          setAudio({ url: URL.createObjectURL(blob), dataUrl, durationMs });
        }).catch((err: unknown) => {
          setError(err instanceof Error ? err.message : "Could not read that recording. It was not sent.");
        });
      };
      recorderRef.current = rec;
      rec.start();
      setImage(null);
      clearAudio();
      setPhase("recording");
    } catch (err) {
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
        setError("Microphone permission was denied.");
      } else if (name === "NotFoundError") {
        setError("No microphone was found.");
      } else {
        setError("Could not start the microphone.");
      }
      setPhase("idle");
    }
  };

  const pauseRecording = () => {
    const rec = recorderRef.current;
    if (!rec || rec.state !== "recording" || typeof rec.pause !== "function") return;
    elapsedRef.current += Date.now() - startedRef.current;
    rec.pause();
    setPhase("paused");
    setElapsed(elapsedRef.current);
  };

  const resumeRecording = () => {
    const rec = recorderRef.current;
    if (!rec || rec.state !== "paused" || typeof rec.resume !== "function") return;
    startedRef.current = Date.now();
    rec.resume();
    setPhase("recording");
  };

  const stopRecording = () => {
    const rec = recorderRef.current;
    if (!rec || rec.state === "inactive") return;
    if (rec.state === "paused") elapsedRef.current = elapsedRef.current;
    else elapsedRef.current += Date.now() - startedRef.current;
    startedRef.current = 0;
    discardRef.current = false;
    rec.stop();
  };

  const send = () => {
    if (busy) return;
    if (phase !== "idle") {
      setError("Stop the recording before you send it.");
      return;
    }
    const text = body.trim();
    if (text.length < 2 && !image && !audio) {
      setError("Write a reply or attach a file.");
      return;
    }
    setBusy(true);
    setError("");
    const payload = {
      id: complaintId,
      body,
      image: image?.dataUrl || "",
      audio: audio?.dataUrl || "",
      durationMs: audio?.durationMs || 0,
      clientKey: key.current,
    };
    const request = mode === "admin"
      ? replyAdminComplaint({ data: { ...payload, status: closeAs } })
      : replyComplaint({ data: payload });
    void request
      .then((res) => {
        if (res.error) {
          setError(res.error);
          toast.error(res.error);
          return;
        }
        toast.success(res.duplicate ? "Already sent" : "Reply sent");
        key.current = crypto.randomUUID();
        setBody("");
        setImage(null);
        clearAudio();
        if (fileRef.current) fileRef.current.value = "";
        onSent();
      })
      .catch(() => {
        setError("Could not send that reply. Nothing was saved.");
        toast.error("Could not send that reply.");
      })
      .finally(() => setBusy(false));
  };

  return (
    <form
      className="complaint-composer space-y-3 rounded-2xl border border-line bg-card p-3 shadow-card"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <label className="block text-sm">
        <span className="mb-1.5 block font-medium">Message</span>
        <textarea
          className={inputClass}
          rows={3}
          maxLength={4000}
          value={body}
          placeholder="Write a reply"
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
      {image ? (
        <div className="rounded-xl border border-line bg-paper p-2">
          <img src={image.dataUrl} alt="Preview of the image you are about to send" className="max-h-48 rounded-lg object-contain" />
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="truncate text-xs text-muted">{image.name}</p>
            <button type="button" className="text-xs font-semibold text-danger" onClick={() => { setImage(null); if (fileRef.current) fileRef.current.value = ""; }}>Remove image</button>
          </div>
        </div>
      ) : null}
      {audio ? (
        <div className="rounded-xl border border-line bg-paper p-2">
          <p className="text-xs font-semibold text-[#174C70]">Voice preview · {formatClock(audio.durationMs)}</p>
          <audio controls preload="metadata" src={audio.url} className="mt-1 w-full" />
          <button type="button" className="mt-1 text-xs font-semibold text-danger" onClick={clearAudio}>Remove voice note</button>
        </div>
      ) : null}
      {phase !== "idle" ? (
        <div className="rounded-xl bg-[#E5F2F8] px-3 py-2 text-sm">
          <p className="font-semibold text-[#174C70]">{phase === "paused" ? "Paused" : "Recording"} · {formatClock(elapsed)}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {canPause && phase === "recording" ? <Button type="button" tone="soft" onClick={pauseRecording}>Pause</Button> : null}
            {canPause && phase === "paused" ? <Button type="button" tone="soft" onClick={resumeRecording}>Resume</Button> : null}
            <Button type="button" tone="soft" onClick={stopRecording}>Stop</Button>
            <Button type="button" tone="soft" onClick={cancelRecording}>Cancel</Button>
          </div>
          {!canPause ? <p className="mt-2 text-xs text-muted">This browser cannot pause a recording. Stop it to preview.</p> : null}
        </div>
      ) : null}
      {mode === "admin" ? (
        <label className="block text-sm">
          <span className="mb-1.5 block font-medium">After sending</span>
          <select className={inputClass} value={closeAs} onChange={(event) => setCloseAs(event.target.value === "resolved" ? "resolved" : "awaiting_customer")}>
            <option value="awaiting_customer">Mark as awaiting customer</option>
            <option value="resolved">Mark as resolved</option>
          </select>
        </label>
      ) : null}
      {busy ? (
        <div>
          <p className="text-xs font-semibold text-muted">Uploading…</p>
          <div className="mt-1 h-1 overflow-hidden rounded bg-paper"><div className="complaint-upload h-full w-1/3 bg-primary" /></div>
        </div>
      ) : null}
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" busy={busy} disabled={phase !== "idle"}>{busy ? "Sending…" : "Send"}</Button>
        <label className="inline-flex min-h-11 cursor-pointer items-center rounded-xl border border-line bg-card px-4 text-sm font-semibold">
          Attach image
          <input
            ref={fileRef}
            className="sr-only"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              if (phase !== "idle") cancelRecording();
              if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
                setError("Use a JPG, PNG or WebP image.");
                event.target.value = "";
                return;
              }
              if (file.size > IMAGE_MAX) {
                setError("Image must be under 1.2MB.");
                event.target.value = "";
                return;
              }
              const reader = new FileReader();
              reader.onload = () => {
                const dataUrl = String(reader.result || "");
                if (!dataUrl.startsWith("data:image/")) {
                  setError("Could not read that image.");
                  return;
                }
                clearAudio();
                setImage({ name: file.name || "image", dataUrl });
                setError("");
              };
              reader.onerror = () => setError("Could not read that image.");
              reader.readAsDataURL(file);
            }}
          />
        </label>
        {phase === "idle" ? <Button type="button" tone="soft" onClick={() => void startRecording()}>Record voice</Button> : null}
      </div>
    </form>
  );
}
