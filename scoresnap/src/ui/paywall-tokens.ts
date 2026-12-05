import { COLORS, RADII } from "./theme";

export const PAYWALL = {
  paper: COLORS.bg, card: COLORS.surface, rule: COLORS.outline, ink: COLORS.text, muted: COLORS.textDim,
  green: COLORS.primary, tint: COLORS.surfaceHighest, neutral: COLORS.surfaceMid, dot: '#A39C8E', radioOff: '#B9B2A4',
  radius: RADII.md, padding: 20, gap: 10, ctaHeight: 56,
  regular: 'Inter_400Regular', medium: 'Inter_500Medium', semibold: 'Inter_600SemiBold', bold: 'Inter_700Bold',
} as const;
