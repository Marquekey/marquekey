import type { Pixels } from "./offline.decode.ts";

const PHOTO_MAX_SIDE = 1600;
export const PHOTO_MAX_BYTES = 25 * 1024 * 1024;
export const CAMERA_MAX_SIDE = 720;

function pixelsOf(
  source: CanvasImageSource,
  size: { width: number; height: number; maxSide: number },
  canvas: HTMLCanvasElement,
): Pixels | null {
  const { width, height, maxSide } = size;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return null;
  }
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

export async function imagePixels(file: File): Promise<Pixels | null> {
  const bitmap = await createImageBitmap(file);
  try {
    return pixelsOf(
      bitmap,
      { width: bitmap.width, height: bitmap.height, maxSide: PHOTO_MAX_SIDE },
      document.createElement("canvas"),
    );
  } finally {
    bitmap.close();
  }
}

export function framePixels(video: HTMLVideoElement, canvas: HTMLCanvasElement): Pixels | null {
  return video.videoWidth === 0
    ? null
    : pixelsOf(video, { width: video.videoWidth, height: video.videoHeight, maxSide: CAMERA_MAX_SIDE }, canvas);
}
