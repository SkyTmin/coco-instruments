// Dungeon camera zoom — its own module so tests can import it without the art registry.

/**
 * Integer device px per art px (v2.192). It used to follow the WIDTH only (w / 150): a phone in
 * portrait showed ~167 × 361 art px, but a 1920 × 1080 monitor showed 160 × 90 — four times
 * closer than the phone (owner: «на ПК всё очень близко, на телефоне нравится»). Now the
 * SHORT side decides too (like the square's camera): portrait phones are unchanged, landscape
 * screens show ~160 art px of height and as much width as they have.
 */
export function dungeonScale(w: number, h: number): number {
  return Math.max(1, Math.min(Math.floor(w / 150), Math.floor(h / 160)));
}
