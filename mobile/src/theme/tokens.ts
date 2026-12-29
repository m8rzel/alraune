// Color tokens from the screen design (alraune-mobile.css), there from the desktop's src/renderer/src/styles.css.
// Light and dark with identical keys; shadows separate, because React Native does not know them as a CSS string.

export interface Palette {
  bg: string
  side: string
  raised: string
  raised2: string
  hover: string
  pop: string
  ink: string
  text2: string
  muted: string
  line: string
  line2: string
  bubble: string
  accent: string
  accentSoft: string
  link: string
  run: string
  runRing: string
  ok: string
  okBg: string
  wait: string
  warn: string
  warnBg: string
  warnLine: string
  danger: string
  dangerBg: string
  code: string
  scrim: string
  /** Runa: lilac like the figure, only in her views (as --c-runa* on the desktop) */
  runa: string
  runa2: string
  runaLine: string
  runaInk: string
  runaBar: string
  shadowColor: string
  shadowOpacity: number
}

export const light: Palette = {
  bg: '#ffffff',
  side: '#f5f5f6',
  raised: '#f5f5f6',
  raised2: '#f0f0f2',
  hover: '#ebebed',
  pop: '#ffffff',
  ink: '#111113',
  text2: '#3f3f46',
  muted: '#5f5f67',
  line: '#e2e2e5',
  line2: '#dcdce0',
  bubble: '#f0f0f2',
  accent: '#3e63ff',
  accentSoft: '#e8edff',
  link: '#3e63ff',
  run: '#2fbf71',
  runRing: 'rgba(47,191,113,0.18)',
  ok: '#177a45',
  okBg: '#e4f5ec',
  wait: '#f5a524',
  warn: '#9a5b00',
  warnBg: '#fff8eb',
  warnLine: '#edd49e',
  danger: '#bf2b28',
  dangerBg: '#fdf2f2',
  code: '#f0f0f2',
  scrim: 'rgba(17,17,19,0.32)',
  runa: '#f1eefb',
  runa2: '#e2dbf7',
  runaLine: '#9d8fe0',
  runaInk: '#5a45b5',
  runaBar: '#b6a8ea',
  shadowColor: '#000000',
  shadowOpacity: 0.1,
}

export const dark: Palette = {
  bg: '#0e0e10',
  side: '#0b0b0d',
  raised: '#161618',
  raised2: '#1f1f23',
  hover: '#1a1a1e',
  pop: '#18181b',
  ink: '#ededef',
  text2: '#bdbdc4',
  muted: '#9a9aa2',
  line: '#2a2a2e',
  line2: '#303035',
  bubble: '#1f1f23',
  accent: '#3e63ff',
  accentSoft: 'rgba(62,99,255,0.18)',
  link: '#7b93ff',
  run: '#2fbf71',
  runRing: 'rgba(47,191,113,0.18)',
  ok: '#2fbf71',
  okBg: 'rgba(47,191,113,0.14)',
  wait: '#f5a524',
  warn: '#f5a524',
  warnBg: 'rgba(245,165,36,0.08)',
  warnLine: 'rgba(245,165,36,0.32)',
  danger: '#f0524f',
  dangerBg: 'rgba(240,82,79,0.1)',
  code: '#1f1f23',
  scrim: 'rgba(0,0,0,0.55)',
  runa: '#27233a',
  runa2: '#3a3358',
  runaLine: '#7c68d6',
  runaInk: '#b9a9f5',
  runaBar: '#6d5cb0',
  shadowColor: '#000000',
  shadowOpacity: 0.55,
}

/** Terminal surface is dark in both modes (as in the design). */
export const term = { bg: '#0b0b0d', text: '#d8d8de', prompt: '#7b93ff', ok: '#2fbf71' }

/**
 * Font families per weight. React Native picks the weight via the family name, not via fontWeight –
 * hence a separate name per weight here (loaded in src/app/_layout.tsx).
 */
export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  italic: 'Inter_400Regular_Italic',
  displayMedium: 'SpaceGrotesk_500Medium',
  display: 'SpaceGrotesk_600SemiBold',
  displayBold: 'SpaceGrotesk_700Bold',
  label: 'SpaceMono_400Regular',
  mono: 'JetBrainsMono_400Regular',
  monoMedium: 'JetBrainsMono_500Medium',
} as const

/** Type scale from the design (px = pt). */
export const type = {
  body: 15,
  small: 13,
  meta: 12.5,
  tiny: 12,
  label: 11,
  title: 16,
  display: 34,
  displaySm: 28,
  stat: 24,
} as const

/** Spacing rhythm from the design. */
export const space = { screen: 16, gap: 18, groupGap: 8, rowY: 12, rowX: 14 } as const

export const radius = { card: 16, group: 14, chip: 15, button: 12, sheet: 28, composer: 22, icon: 8 } as const
