/**
 * Shared validation for uploaded files (résumés and candidate documents) —
 * PDF, Word, or an image (for ID documents like a driver's license), with a
 * size cap. Meaningful compression of these already-compressed formats isn't
 * feasible server-side, so oversize files are rejected rather than shrunk.
 */

/** 4 MB cap. Uploads go through a Server Action, and Vercel rejects any request
 *  body over 4.5 MB — so this must stay under that (with room for the other
 *  form fields) and under `serverActions.bodySizeLimit` in next.config.ts.
 *  ponytail: larger files need direct-to-Blob client uploads (@vercel/blob/client). */
export const UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

/** Accepted formats — matched by MIME type, with a filename-extension fallback
 *  (some browsers send an empty `type`). */
export const UPLOAD_ALLOWED_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/jpeg",
  "image/png",
];
const UPLOAD_ALLOWED_EXTS = [".pdf", ".doc", ".docx", ".jpg", ".jpeg", ".png"];

/** The `accept` attribute for a file input. */
export const UPLOAD_ACCEPT = [...UPLOAD_ALLOWED_EXTS, ...UPLOAD_ALLOWED_TYPES].join(",");

/** File-input `onChange`: flags a bad pick (too big / wrong type) on the input
 *  itself, so the browser blocks the submit with the message instead of the
 *  oversized body crashing the Server Action. */
export function checkUploadInput(e: { currentTarget: HTMLInputElement }): void {
  const input = e.currentTarget;
  const file = input.files?.[0];
  input.setCustomValidity(file ? (uploadFileError(file) ?? "") : "");
  input.reportValidity();
}

/** Validates an uploaded file; returns an error message or null. */
export function uploadFileError(file: {
  name: string;
  size: number;
  type: string;
}): string | null {
  if (!file || file.size === 0) return "Choose a file to upload.";
  if (file.size > UPLOAD_MAX_BYTES)
    return `File is too large — the limit is ${Math.round(
      UPLOAD_MAX_BYTES / (1024 * 1024),
    )} MB.`;
  const name = file.name.toLowerCase();
  const okType = UPLOAD_ALLOWED_TYPES.includes(file.type);
  const okExt = UPLOAD_ALLOWED_EXTS.some((ext) => name.endsWith(ext));
  if (!okType && !okExt)
    return "Upload a PDF, Word document, or image (.pdf, .doc, .docx, .jpg, .jpeg, .png).";
  return null;
}
