import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { Camera, CameraOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { framePixels } from "./offline.image.ts";

type CameraState = "idle" | "starting" | "scanning" | "blocked" | "unsupported";

const decoder = () => import("./offline.decode.ts");

const SCAN_INTERVAL_MS = 200;

export function CameraScanner({ onText }: { onText: (text: string) => void }) {
  const { t } = useLingui();
  const runRef = useRef(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const frameRef = useRef(0);
  const [state, setState] = useState<CameraState>(() =>
    typeof navigator.mediaDevices?.getUserMedia === "function" ? "idle" : "unsupported",
  );

  const stop = useCallback(() => {
    runRef.current += 1;
    cancelAnimationFrame(frameRef.current);
    for (const track of streamRef.current?.getTracks() ?? []) {
      track.stop();
    }
    streamRef.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  async function start() {
    setState("starting");
    const run = ++runRef.current;
    const [stream, { qrTextOf }] = await Promise.all([
      navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false }).catch(() => null),
      decoder(),
    ]);
    const video = videoRef.current;
    if (run !== runRef.current) {
      for (const track of stream?.getTracks() ?? []) {
        track.stop();
      }
      return;
    }
    if (!(stream && video)) {
      setState("blocked");
      return;
    }
    streamRef.current = stream;
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    if (run !== runRef.current) {
      return;
    }
    setState("scanning");
    canvasRef.current ??= document.createElement("canvas");
    const canvas = canvasRef.current;
    let lastAttempt = Number.NEGATIVE_INFINITY;
    const scan = (now: number) => {
      if (now - lastAttempt >= SCAN_INTERVAL_MS) {
        lastAttempt = now;
        const pixels = framePixels(video, canvas);
        const text = pixels ? qrTextOf(pixels, "dontInvert") : null;
        if (text) {
          stop();
          setState("idle");
          onText(text);
          return;
        }
      }
      frameRef.current = requestAnimationFrame(scan);
    };
    frameRef.current = requestAnimationFrame(scan);
  }

  if (state === "unsupported") {
    return (
      <p className="flex items-start gap-2 rounded-lg border bg-muted px-3.5 py-2.5 text-sm">
        <CameraOff aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <Trans>The camera is not available in this browser. Choose a photo of the QR code instead.</Trans>
      </p>
    );
  }
  const isLive = state === "scanning" || state === "starting";
  return (
    <div className="flex flex-col gap-3">
      <div className="relative aspect-square w-full max-w-sm self-center overflow-hidden rounded-xl border bg-muted">
        <video
          ref={videoRef}
          muted
          playsInline
          aria-label={t`Camera preview`}
          className={isLive ? "size-full object-cover" : "hidden"}
        />
        {isLive ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-[18%] rounded-lg border-2 border-white/80 shadow-[0_0_0_9999px_rgb(0_0_0/0.35)]"
          />
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-3 p-6 text-center">
            <Camera aria-hidden="true" className="size-8 text-ring" />
            <p className="text-pretty text-muted-foreground text-sm">
              <Trans>Point the camera at the QR code shown by the product.</Trans>
            </p>
          </div>
        )}
      </div>
      <p aria-live="polite" className="text-center text-muted-foreground text-sm">
        {state === "scanning" && <Trans>Looking for a QR code…</Trans>}
        {state === "blocked" && (
          <span className="text-destructive">
            <Trans>The camera could not start. Allow camera access for this site, or use a photo instead.</Trans>
          </span>
        )}
      </p>
      <div className="flex justify-center">
        {isLive ? (
          <Button
            variant="outline"
            onClick={() => {
              stop();
              setState("idle");
            }}
          >
            <Trans>Stop camera</Trans>
          </Button>
        ) : (
          <Button onClick={() => void start()}>
            <Camera aria-hidden="true" />
            <Trans>Start camera</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}
