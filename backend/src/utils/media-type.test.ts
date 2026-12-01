import { describe, it, expect } from 'vitest';
import { isVideoContentType } from './media-type.js';

describe('isVideoContentType', () => {
  it('is true for video types, case-insensitively', () => {
    expect(isVideoContentType('video/mp4')).toBe(true);
    expect(isVideoContentType('VIDEO/WebM')).toBe(true);
    expect(isVideoContentType('video/quicktime')).toBe(true);
  });

  it('is false for audio, unknown and missing types', () => {
    expect(isVideoContentType('audio/mpeg')).toBe(false);
    expect(isVideoContentType('application/octet-stream')).toBe(false);
    expect(isVideoContentType('')).toBe(false);
    expect(isVideoContentType(undefined)).toBe(false);
  });
});
