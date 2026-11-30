import { describe, expect, it } from 'vitest';
import { ALLOWED_PERMISSIONS, parseSeek } from './xray';

describe('xray args', () => {
  it('parses --xray-seek', () => {
    expect(parseSeek('62.5')).toBe(62.5);
    expect(parseSeek('')).toBeUndefined();
    expect(parseSeek('-3')).toBeUndefined();
    expect(parseSeek('abc')).toBeUndefined();
    expect(parseSeek(undefined)).toBeUndefined();
  });
  it('allows only capture + fullscreen permissions (no geolocation, notifications, ...)', () => {
    expect(ALLOWED_PERMISSIONS.has('media')).toBe(true);
    expect(ALLOWED_PERMISSIONS.has('display-capture')).toBe(true);
    expect(ALLOWED_PERMISSIONS.has('geolocation')).toBe(false);
    expect(ALLOWED_PERMISSIONS.has('notifications')).toBe(false);
  });
});
