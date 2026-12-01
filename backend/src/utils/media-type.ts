/**
 * True for video content types. On-screen text (slide OCR) is only ever extracted
 * from video, so this decides whether the OCR setting and pipeline apply.
 */
export function isVideoContentType(contentType: string | undefined): boolean {
  return (contentType ?? '').toLowerCase().startsWith('video/');
}
