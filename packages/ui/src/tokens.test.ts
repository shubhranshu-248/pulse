import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { color } from './tokens';

describe('tokens.css mirrors tokens.json', () => {
  const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8').toLowerCase();
  it.each(Object.entries(color))('%s is present in the stylesheet', (_name, hex) => {
    expect(css).toContain(hex.toLowerCase());
  });
  it('never uses pure black as a base', () => {
    expect(color.bg.toLowerCase()).not.toBe('#000000');
  });
});
