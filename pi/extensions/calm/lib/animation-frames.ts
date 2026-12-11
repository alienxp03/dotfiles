export function bounce(step: number, distance: number) {
  if (distance <= 0) return 0;
  const phase = step % (2 * distance);
  return Math.min(phase, 2 * distance - phase);
}

export function place(track: string, sprite: string, column: number) {
  return (track.slice(0, column) + sprite + track.slice(column + sprite.length)).slice(0, track.length);
}

export function drawFireflies(width: number, frame: number): string[] {
  const first = bounce(Math.floor(frame / 2), width - 1);
  const second = bounce(width - 1 + frame, width - 1);
  const sky = place(" ".repeat(width), frame % 8 < 5 ? "✦" : "·", first);
  return [place(sky, frame % 11 < 7 ? "✧" : "·", second)];
}
