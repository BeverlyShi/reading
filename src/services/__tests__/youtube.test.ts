// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getYouTubeVideoId, isYouTubeUrl } from '@/services/youtube';

const ID = 'dQw4w9WgXcQ';

describe('YouTube URL helpers', () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`, ID],
    [`HTTPS://www.youtube.com/watch?si=x&v=${ID}`, ID],
    [`https://youtu.be/${ID}?t=42`, ID],
    [`https://youtube.com/shorts/${ID}`, ID],
  ])('extracts ids from supported URL shape: %s', (url, expected) => {
    expect(getYouTubeVideoId(url)).toBe(expected);
    expect(isYouTubeUrl(url)).toBe(true);
  });

  it.each([
    'https://youtube.example/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch',
    'https://youtu.be/',
    'ftp://www.youtube.com/watch?v=dQw4w9WgXcQ',
  ])('rejects unsupported or malformed URL: %s', url => {
    expect(getYouTubeVideoId(url)).toBeNull();
    expect(isYouTubeUrl(url)).toBe(false);
  });
});
