// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { hiddenByKeyboard, opensKeyboard } from './keyboard-scroll';

describe('v2.191: field above the keyboard', () => {
  it('only fields that open a keyboard count', () => {
    const make = (type: string) => Object.assign(document.createElement('input'), { type });
    expect(opensKeyboard(make('text'))).toBe(true);
    expect(opensKeyboard(make('number'))).toBe(true);
    expect(opensKeyboard(make('date'))).toBe(false);
    expect(opensKeyboard(make('checkbox'))).toBe(false);
    expect(opensKeyboard(document.createElement('textarea'))).toBe(true);
    expect(opensKeyboard(document.createElement('button'))).toBe(false);
    const ro = make('text');
    ro.readOnly = true;
    expect(opensKeyboard(ro)).toBe(false);
  });

  it('hidden = below the visible part (keyboard) or above it', () => {
    const view = { offsetTop: 0, height: 400 }; // 844 screen, keyboard took the rest
    expect(hiddenByKeyboard({ top: 600, bottom: 644 }, view)).toBe(true);
    expect(hiddenByKeyboard({ top: 380, bottom: 395 }, view)).toBe(true); // too close to the edge
    expect(hiddenByKeyboard({ top: 200, bottom: 244 }, view)).toBe(false);
    expect(hiddenByKeyboard({ top: 50, bottom: 94 }, { offsetTop: 100, height: 400 })).toBe(true);
  });
});
