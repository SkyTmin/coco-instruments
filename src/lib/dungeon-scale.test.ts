import { describe, expect, it } from 'vitest';
import { dungeonScale } from './dungeon-camera';

// v2.192: the camera zoom follows the short side, so a wide monitor is not 4× closer than a phone.
describe('v2.192: dungeon camera scale', () => {
  const view = (w: number, h: number) => {
    const s = dungeonScale(w, h);
    return [Math.round(w / s), Math.round(h / s)];
  };
  it('portrait phones keep the old zoom (width / 150)', () => {
    expect(dungeonScale(1170, 2532)).toBe(Math.floor(1170 / 150)); // iPhone, DPR 3
    expect(dungeonScale(1080, 2400)).toBe(Math.floor(1080 / 150)); // Android, DPR ~2.75
    expect(dungeonScale(390, 844)).toBe(2);
  });
  it('landscape and desktop show about as much as a phone, not a 160 × 90 keyhole', () => {
    expect(view(1920, 1080)).toEqual([320, 180]); // was 160 × 90 at scale 12
    expect(view(2560, 1440)).toEqual([284, 160]);
    expect(view(1366, 768)).toEqual([342, 192]);
    expect(view(2532, 1170)).toEqual([362, 167]); // phone turned sideways (was 158 × 73)
  });
  it('never below 1', () => {
    expect(dungeonScale(100, 100)).toBe(1);
  });
});
