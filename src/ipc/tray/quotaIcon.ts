import type { DesktopSnapshot } from '../../codex/desktopSwitch';

export function trayQuota(snapshot: DesktopSnapshot | null) {
  const active = snapshot?.active;
  if (
    !active ||
    active.health === 'login' ||
    snapshot.state === 'recovery' ||
    snapshot.state === 'pending'
  )
    return null;
  // A missing reading for an existing five-hour window must not show the weekly balance instead.
  return (
    active.quota.find((q) => q.kind === 'fiveHours') ??
    active.quota.find((q) => q.kind === 'weekly') ??
    null
  );
}

// Electron uses premultiplied BGRA on Linux and Windows. Fill by visible
// area so even the narrow tip of the wing represents a useful percentage.
export function fillWing(mask: Buffer, width: number, percent: number) {
  const bitmap = Buffer.from(mask);
  const stride = width * 4;
  let area = 0;
  for (let i = 3; i < mask.length; i += 4) area += mask[i];
  let left = (area * percent) / 100;
  for (let row = mask.length - stride; row >= 0 && left > 0; row -= stride) {
    let coverage = 0;
    for (let i = row; i < row + stride; i += 4) coverage += mask[i + 3];
    if (!coverage) continue;
    const fraction = Math.min(1, left / coverage);
    for (let i = row; i < row + stride; i += 4) {
      const alpha = mask[i + 3] / 255;
      // QuotaWing orange #ff641f, with the original gray retained above the fill.
      bitmap[i] = Math.round(mask[i] * (1 - fraction) + 31 * alpha * fraction);
      bitmap[i + 1] = Math.round(mask[i + 1] * (1 - fraction) + 100 * alpha * fraction);
      bitmap[i + 2] = Math.round(mask[i + 2] * (1 - fraction) + 255 * alpha * fraction);
    }
    left -= coverage;
  }
  return bitmap;
}
