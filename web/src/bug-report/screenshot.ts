import { MAX_IMAGE_BYTES } from '../../../shared/attachments.ts';
import { errorMessage } from '../format.ts';

// [SPEC-BR-3] The screenshot of a report, taken with the browser's own screen capture.

const FRAME_TIMEOUT_MS = 5_000;
/**
 * Between the first frame and the picture: Chrome slides its « sharing this tab » bar in, which resizes the page for
 * about a quarter of a second, and the widget has just been hidden.
 */
const SETTLE_MS = 500;

/** Options that TypeScript does not know, or that only some browsers follow; the others ignore them. */
interface CaptureOptions extends DisplayMediaStreamOptions {
  preferCurrentTab?: boolean;
  selfBrowserSurface?: 'include' | 'exclude';
  controller?: unknown;
}

interface FocusController {
  setFocusBehavior: (behavior: 'no-focus-change') => void;
}

/** Why this page cannot capture the screen at all, or null when it can. */
export function captureUnavailable(): string | null {
  const devices = navigator.mediaDevices as Partial<MediaDevices> | undefined;
  if (devices?.getDisplayMedia !== undefined) return null;
  return window.isSecureContext
    ? 'Capture indisponible dans ce navigateur. Colle ou choisis une image.'
    : 'Capture indisponible : la page n’est pas servie en HTTPS ni depuis localhost. Colle ou choisis une image.';
}

/** What the panel says of a capture that failed. `kept`: the report still has the one taken before. */
export function captureFailure(cause: unknown, kept: boolean): string {
  const refused = cause instanceof DOMException && cause.name === 'NotAllowedError';
  const what = refused ? 'Capture refusée' : `Capture échouée : ${errorMessage(cause).replace(/\.$/, '')}`;
  return `${what}. ${kept ? 'La précédente reste jointe.' : 'Reprends-la, ou colle ou choisis une image.'}`;
}

function captureOptions(): CaptureOptions {
  const options: CaptureOptions = {
    video: { displaySurface: 'browser' },
    audio: false,
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
  };
  const { CaptureController } = window as { CaptureController?: new () => Partial<FocusController> };
  if (CaptureController !== undefined) {
    // Another tab chosen in the picker would come to the front, and leave the panel behind it.
    const controller = new CaptureController();
    controller.setFocusBehavior?.('no-focus-change');
    options.controller = controller;
  }
  return options;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function draw(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('le navigateur ne peut pas dessiner l’image');
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function picture(stream: MediaStream): Promise<HTMLCanvasElement> {
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = stream;
  try {
    await Promise.race([
      video.play(),
      wait(FRAME_TIMEOUT_MS).then(() => {
        throw new Error('aucune image reçue du navigateur');
      }),
    ]);
    await wait(SETTLE_MS);
    return draw(video, video.videoWidth, video.videoHeight);
  } finally {
    video.srcObject = null;
  }
}

function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (png) => (png === null ? reject(new Error('le navigateur n’a pas pu produire l’image PNG')) : resolve(png)),
      'image/png',
    ),
  );
}

/** The PNG of the canvas, made smaller until the server accepts it. */
async function acceptedPng(canvas: HTMLCanvasElement): Promise<Blob> {
  let png = await toPng(canvas);
  for (let scale = 1; png.size > MAX_IMAGE_BYTES;) {
    scale *= Math.min(0.9, Math.sqrt(MAX_IMAGE_BYTES / png.size));
    png = await toPng(draw(canvas, canvas.width * scale, canvas.height * scale));
  }
  return png;
}

/**
 * One picture of the surface the user chooses, the current tab when the browser offers it. To be called straight from a
 * click: the browser refuses it otherwise. The sharing stops as soon as the picture is taken, or fails.
 */
export async function captureScreen(): Promise<Blob> {
  const stream = await navigator.mediaDevices.getDisplayMedia(captureOptions());
  let canvas: HTMLCanvasElement;
  try {
    canvas = await picture(stream);
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
  return acceptedPng(canvas);
}
