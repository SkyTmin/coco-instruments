import { describe, expect, it } from 'vitest';
import { parseAmount } from './format';

describe('v2.187: parseAmount reads amounts with spaces', () => {
  it('thousands with spaces of any kind', () => {
    expect(parseAmount('1 500')).toBe(1500);
    expect(parseAmount('1\u00a0500')).toBe(1500);
    expect(parseAmount('1\u202f234\u202f567')).toBe(1234567);
    expect(parseAmount(' 12 000 ')).toBe(12000);
  });
  it('comma or dot decimals, currency suffix', () => {
    expect(parseAmount('1 500,50')).toBe(1500.5);
    expect(parseAmount('9.99')).toBe(9.99);
    expect(parseAmount('2 000 ₽')).toBe(2000);
    expect(parseAmount('350руб')).toBe(350);
  });
  it('junk is 0', () => {
    expect(parseAmount('')).toBe(0);
    expect(parseAmount('abc')).toBe(0);
  });
});
