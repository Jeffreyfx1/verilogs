import { useEffect, useRef, useState } from "react";
import { adminStatusLabel, customerStatusLabel, statusTone, type ComplaintAttachment, type ComplaintEvent, type ComplaintMessage } from "@/lib/complaints";
import { when } from "@/lib/money";
import { readComplaintFile } from "@/lib/shop-fns";

export function StatusPill({ status, admin = false }: { status: string; admin?: boolean }) {
  const label = admin ? adminStatusLabel(status) : customerStatusLabel(status);
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-extrabold ${statusTone(status)}`}>{label}</span>;
}

export function formatClock(ms: number) {
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function ComplaintThread({ messages, viewer }: { messages: ComplaintMessage[]; viewer: "customer" | "admin" }) {
  const visible = messages.filter((item) => viewer === "admin" || !item.internal);
  if (!visible.length) return <p className="text-sm text-muted">No messages yet.</p>;
  return (
    <div className="space-y-3">
      {visible.map((item) => {
        const mine = viewer === "admin" ? item.role === "admin" : item.role === "customer";
        const who = item.internal ? "Internal note" : item.role === "admin" ? (viewer === "admin" ? "Verilogs" : "Verilogs support") : viewer === "customer" ? "You" : "Customer";
        return (
          <article key={item.id} className={`max-w-[92%] rounded-2xl px-3 py-2 text-sm ${item.internal ? "border border-dashed border-amber-400 bg-amber-50" : mine ? "ml-auto bg-[#E5F2F8]" : "bg-paper"}`}>
            <p className="text-xs font-extrabold text-[#174C70]">{who}</p>
            {item.body ? <p className="mt-1 whitespace-pre-wrap">{item.body}</p> : null}
            {item.attachments?.map((file) => <AttachmentView key={file.id} file={file} />)}
            <p className="mt-1 text-xs text-muted">{when(item.createdAt)}</p>
          </article>
        );
      })}
    </div>
  );
}

function AttachmentView({ file }: { file: ComplaintAttachment }) {
  if (file.kind === "audio") return <VoiceNote file={file} />;
  return <ComplaintImage file={file} />;
}

function ComplaintImage({ file }: { file: ComplaintAttachment }) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setSrc("");
    setError("");
    void readComplaintFile({ data: { id: file.id } })
      .then((res) => {
        if (!live) return;
        if (res.error || !res.dataUrl) {
          setError(res.error || "Could not load that image.");
          return;
        }
        setSrc(res.dataUrl);
      })
      .catch(() => {
        if (live) setError("Could not load that image.");
      });
    return () => {
      live = false;
    };
  }, [file.id]);
  if (error) return <p className="mt-2 text-xs text-danger">{error}</p>;
  if (!src) return <p className="mt-2 text-xs text-muted">Loading image…</p>;
  return (
    <div className="mt-2">
      <img src={src} alt="Image attached to this message" className="max-h-72 rounded-xl border border-line object-contain" />
      <button type="button" className="mt-1 text-xs font-semibold text-primary" onClick={() => openData(src)}>Open image</button>
    </div>
  );
}

function VoiceNote({ file }: { file: ComplaintAttachment }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (src) return src;
    setBusy(true);
    setError("");
    try {
      const res = await readComplaintFile({ data: { id: file.id } });
      if (res.error || !res.dataUrl) {
        setError(res.error || "Could not load that voice note.");
        return "";
      }
      setSrc(res.dataUrl);
      return res.dataUrl;
    } catch {
      setError("Could not load that voice note.");
      return "";
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 rounded-xl bg-card/80 px-2 py-2">
      <p className="text-xs font-semibold text-[#174C70]">Voice note{file.durationMs ? ` · ${formatClock(file.durationMs)}` : ""}</p>
      {src ? (
        <audio ref={audioRef} controls preload="metadata" src={src} className="mt-1 w-full max-w-xs" />
      ) : (
        <button type="button" className="mt-1 text-xs font-semibold text-primary" disabled={busy} onClick={() => void load()}>
          {busy ? "Loading voice note…" : "Play voice note"}
        </button>
      )}
      {src ? (
        <button
          type="button"
          className="mt-1 block text-xs font-semibold text-primary"
          onClick={() => {
            const audio = audioRef.current;
            if (!audio) return;
            audio.currentTime = 0;
            void audio.play().catch(() => setError("Could not play that voice note."));
          }}
        >
          Replay
        </button>
      ) : null}
      {error ? <p className="mt-1 text-xs text-danger">{error}</p> : null}
    </div>
  );
}

function openData(dataUrl: string) {
  void fetch(dataUrl)
    .then((res) => res.blob())
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener");
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    })
    .catch(() => undefined);
}

export function StatusHistory({ events, admin = false }: { events: ComplaintEvent[]; admin?: boolean }) {
  if (!events.length) return null;
  return (
    <section className="rounded-card border border-line bg-card p-4 shadow-card">
      <h2 className="font-bold">Status history</h2>
      <ol className="mt-3 space-y-2">
        {events.map((event) => (
          <li key={event.id} className="text-sm">
            <p className="font-semibold">{event.note || "Updated"} · {event.toStatus ? (admin ? adminStatusLabel(event.toStatus) : customerStatusLabel(event.toStatus)) : ""}</p>
            <p className="text-xs text-muted">{event.actorRole === "admin" ? "Verilogs" : "Customer"} · {when(event.createdAt)}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
