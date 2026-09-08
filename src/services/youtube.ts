/** Utilities for trusted YouTube video URLs used by import and the reader. */

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Return the video id for the supported canonical YouTube URL shapes. */
export function getYouTubeVideoId(value: string | null | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let id = '';
  if (host === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0] ?? '';
  } else if (host === 'youtube.com' && url.pathname === '/watch') {
    id = url.searchParams.get('v') ?? '';
  } else if (host === 'youtube.com' && url.pathname.startsWith('/shorts/')) {
    id = url.pathname.split('/')[2] ?? '';
  }
  return VIDEO_ID.test(id) ? id : null;
}

export function isYouTubeUrl(value: string | null | undefined): boolean {
  return getYouTubeVideoId(value) !== null;
}
