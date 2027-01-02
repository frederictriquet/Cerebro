import { MAX_IMAGE_BYTES } from '../../../shared/attachments.ts';
import { errorMessage } from '../format.ts';
import { draw, pagePicture } from './page-picture.ts';

// [SPEC-BR-3] The screenshot of a report: the page as the user sees it, taken without asking for a permission.

/** What the panel says of a capture that failed. `kept`: the report still has the one taken before. */
export function captureFailure(cause: unknown, kept: boolean): string {
  const reason = errorMessage(cause).replace(/\.$/, '');
  return `Capture échouée : ${reason}. ${kept ? 'La précédente reste jointe.' : 'Reprends-la, ou colle ou choisis une image.'}`;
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

/** One picture of the page, without the widget. */
export const capturePage = async (): Promise<Blob> => acceptedPng(await pagePicture('.bug-report'));
