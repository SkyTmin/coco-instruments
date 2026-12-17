import { describe, expect, it } from 'vitest';
import { parseISO, toISO } from './date';

describe('v2.190: parseISO rejects days that do not exist', () => {
  it('real dates parse as before', () => {
    expect(toISO(parseISO('2026-02-28')!)).toBe('2026-02-28');
    expect(toISO(parseISO('2028-02-29')!)).toBe('2028-02-29');
    expect(toISO(parseISO('2026-12-31')!)).toBe('2026-12-31');
    // extra parts (time) are ignored as before
    expect(toISO(parseISO('2026-05-01-x')!)).toBe('2026-05-01');
  });
  it('31.02, 29.02 in a common year, month 13, day 0 → null', () => {
    expect(parseISO('2026-02-31')).toBeNull();
    expect(parseISO('2026-02-29')).toBeNull();
    expect(parseISO('2026-04-31')).toBeNull();
    expect(parseISO('2026-13-01')).toBeNull();
    expect(parseISO('2026-01-00')).toBeNull();
    expect(parseISO('')).toBeNull();
    expect(parseISO('abc')).toBeNull();
  });
});
