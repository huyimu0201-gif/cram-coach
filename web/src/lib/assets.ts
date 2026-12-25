import type { ThemeName } from './types';

export const AMBIENT_AURORA = '/assets/ambient-aurora-mesh.webp';

export const HERO_ASSETS: Record<'dark' | 'light', string> = {
  dark: '/assets/hero-dark.webp',
  light: '/assets/hero-light.webp',
};

export function getHeroAssetForTheme(theme: ThemeName): string {
  return theme === 'obsidian' || theme === 'warm' ? HERO_ASSETS.dark : HERO_ASSETS.light;
}

export const COVER_ASSETS = {
  stem: '/assets/cover-stem.webp',
  cs: '/assets/cover-cs.webp',
  humanities: '/assets/cover-humanities.webp',
  sprint: '/assets/cover-sprint.webp',
  cybersec: '/assets/cover-cybersec.webp',
  mathPhys: '/assets/cover-math-phys.webp',
  lawEcon: '/assets/cover-law-econ.webp',
  medBio: '/assets/cover-med-bio.webp',
} as const;

export const LENS_ASSETS: Record<string, string> = {
  explain_twice: '/assets/lens-feynman.webp',
  socratic_probe: '/assets/lens-socratic.webp',
  devil_debate: '/assets/lens-red-team.webp',
  first_principles: '/assets/lens-first-principles.webp',
  steelman_compare: '/assets/lens-edge-case.webp',
  expert_panel: '/assets/lens-exam-setter.webp',
  reverse_engineer: '/assets/lens-reverse-engineer.webp',
  premortem: '/assets/lens-root-cause.webp',
  borrow_solutions: '/assets/lens-analogical.webp',
  zpd_daily: '/assets/lens-memory-palace.webp',
};

export function getLensAsset(lensId: string): string {
  return LENS_ASSETS[lensId] ?? LENS_ASSETS.first_principles;
}

export const BADGE_ASSETS = {
  t0_100: '/assets/badge-t0-100.webp',
  redcard_zero: '/assets/badge-redcard-zero.webp',
  streak_7: '/assets/badge-streak-7.webp',
  mock_ace: '/assets/badge-mock-ace.webp',
  cybersec_guard: '/assets/badge-cybersec-guard.webp',
} as const;

export const ONBOARDING_ASSETS = [
  '/assets/onboarding-1-import.webp',
  '/assets/onboarding-2-t0.webp',
  '/assets/onboarding-3-cli.webp',
] as const;

export const EMPTY_ASSETS = {
  desk: '/assets/empty-desk.webp',
  redcardClear: '/assets/empty-redcard-clear.webp',
  search: '/assets/empty-search.webp',
} as const;

export const MASCOT_ASSETS = {
  welcome: '/assets/mascot-welcome.webp',
  focus: '/assets/mascot-focus.webp',
  thinking: '/assets/mascot-thinking.webp',
  cheer: '/assets/mascot-cheer.webp',
  alert: '/assets/mascot-alert.webp',
} as const;

export const ALL_WEB_ASSETS: readonly string[] = [
  AMBIENT_AURORA,
  HERO_ASSETS.dark,
  HERO_ASSETS.light,
  ...Object.values(COVER_ASSETS),
  ...Object.values(LENS_ASSETS),
  ...Object.values(BADGE_ASSETS),
  ...ONBOARDING_ASSETS,
  ...Object.values(EMPTY_ASSETS),
  ...Object.values(MASCOT_ASSETS),
];

/**
 * Extract and strictly validate the SVG path `d` attribute from backend `lan.py` qr_svg.
 * Allows rendering QR codes as pure React SVG without `dangerouslySetInnerHTML`.
 */
export function extractQrPath(qrSvg: string): string | null {
  if (!qrSvg || typeof qrSvg !== 'string') return null;
  const match = qrSvg.match(/<path\s+[^>]*\bd="([^"]+)"[^>]*\/?>/i);
  if (!match) return null;
  const d = match[1].trim();
  if (!d || !/^M[0-9 mhvz.-]+$/i.test(d)) return null;
  return d;
}
