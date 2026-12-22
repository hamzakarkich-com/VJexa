/**
 * Single source of truth for VJexa's visual identity.
 * All brand colors are extracted directly from the original `/public/assets/logo.png`
 * (256x256, 3 unique opaque colors: #15171b, #2fc4d9, #f0a43a).
 */
export const VJEXA_LOGO_COLORS = {
  /** Logo background and play glyph (69.86% of opaque pixels) */
  charcoal: '#15171b',
  /** Logo foreground play frame (24.83% of opaque pixels) */
  cyan: '#2fc4d9',
  /** Logo rear layer frame (5.31% of opaque pixels) */
  amber: '#f0a43a',
} as const;

export const VJEXA_THEME = {
  canvas: '#0d0f12',
  surfaceDim: '#111317',
  surface: '#15171b',
  surfaceElevated: '#1c1f25',
  surfaceHover: '#23272f',
  border: '#262a33',
  borderStrong: '#343945',
  text: '#edf0f3',
  textSecondary: '#bcc3cf',
  textMuted: '#858e9c',
  textOnBrand: '#0c1214',
  primary: '#2fc4d9',
  primaryHover: '#4dd1e3',
  primaryPress: '#22a6b9',
  primaryText: '#5ad4e5',
  primarySoft: '#11282d',
  primaryBorder: '#1f6975',
  secondary: '#f0a43a',
  secondaryHover: '#f5b85e',
  secondaryText: '#f4b961',
  secondarySoft: '#2a2011',
  secondaryBorder: '#6e4c1d',
  success: '#22c55e',
  successText: '#4ade80',
  successSoft: '#0f2418',
  successBorder: '#1f5938',
  warning: '#f0a43a',
  warningText: '#f4b961',
  warningSoft: '#2a2011',
  warningBorder: '#6e4c1d',
  danger: '#e04856',
  dangerHover: '#eb5d6a',
  dangerText: '#f89aa3',
  dangerSoft: '#2b1417',
  dangerBorder: '#6b262e',
} as const;
