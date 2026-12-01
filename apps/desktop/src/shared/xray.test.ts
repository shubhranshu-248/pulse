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

import { parseList, parseSize, safeName, soakCoverage } from './harness';
describe('harness args', () => {
  it('parses sizes, lists and refuses path-like file names', () => {
    expect(parseSize('1920x1080', [1, 1])).toEqual([1920, 1080]);
    expect(parseSize('big', [640, 360])).toEqual([640, 360]);
    expect(parseList('2,10.5,x,24')).toEqual([2, 10.5, 24]);
    expect(parseList('10 19.9 20.25')).toEqual([10, 19.9, 20.25]);
    expect(safeName('columns-ultra-flash.json')).toBe('columns-ultra-flash.json');
    expect(safeName('../evil.json')).toBeNull();
    expect(safeName('a/b.png')).toBeNull();
  });
  it('fails a soak whose window stopped rendering (Card 16: 36 s of frames in a 600 s run)', () => {
    expect(soakCoverage(599_000, 33, 600)).toEqual({ fraction: 0.998, ok: true });
    expect(soakCoverage(35_600, 33, 600).ok).toBe(false); // rAF paused for good, no gap recorded
    expect(soakCoverage(590_000, 148_145, 600).ok).toBe(false); // one long stall
    expect(soakCoverage(0, 0, 0).ok).toBe(false);
  });
});
