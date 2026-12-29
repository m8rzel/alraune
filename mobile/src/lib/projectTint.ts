// Background and text color of a project icon without an image, like projectTint in renderer/src/lib/format.ts
// (color-mix does not exist here).
const DEFAULT = '#B8433A'

function rgb(hex: string): [number, number, number] | null {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(hex)
  const full = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : hex
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(full)
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null
}

/** `part` of a, the rest of b. */
function mix(a: string, part: number, b: string): string {
  const [x, y] = [rgb(a), rgb(b)]
  if (!x || !y) return a
  return `#${x.map((v, i) => Math.round(v * part + y[i] * (1 - part)).toString(16).padStart(2, '0')).join('')}`
}

export function projectTint(color: string | null | undefined, background: string, isDark: boolean): { bg: string; fg: string } {
  const base = color && rgb(color) ? color : DEFAULT
  return { bg: mix(base, 0.16, background), fg: isDark ? mix(base, 0.55, '#ffffff') : base }
}
