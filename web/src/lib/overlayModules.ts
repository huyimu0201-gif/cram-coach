import { LENS_ASSETS } from './assets';
import { preloadable } from './preloadable';

const studioModule = preloadable(() => import('@/components/LensStudioDrawer').then(m => ({ default: m.LensStudioDrawer })));

const modules = {
  memory: preloadable(() => import('@/components/MemoryDrawer').then(m => ({ default: m.MemoryDrawer }))),
  settings: preloadable(() => import('@/components/SettingsDrawer').then(m => ({ default: m.SettingsDrawer }))),
  little: preloadable(() => import('@/components/LittleTutor').then(m => ({ default: m.LittleTutorOverlay }))),
  onboarding: preloadable(() => import('@/components/OnboardingModal').then(m => ({ default: m.OnboardingModal }))),
  lens: preloadable(() => import('@/components/LensRunnerModal').then(m => ({ default: m.LensRunnerModal }))),
  studio: studioModule,
  lensStudio: studioModule,
  cheatsheet: preloadable(() => import('@/components/CheatsheetDrawer').then(m => ({ default: m.CheatsheetDrawer }))),
  command: preloadable(() => import('@/components/CommandPalette').then(m => ({ default: m.CommandPalette }))),
  concept: preloadable(() => import('@/components/ConceptEditModal').then(m => ({ default: m.ConceptEditModal }))),
  importer: preloadable(() => import('@/components/SearchAndImportModals').then(m => ({ default: m.ImportDrawer }))),
  bridge: preloadable(() => import('@/components/SearchAndImportModals').then(m => ({ default: m.OfflineBridgeModal }))),
  nodeDigest: preloadable(() => import('@/components/NodeDigestDrawer').then(m => ({ default: m.NodeDigestDrawer }))),
  lanPairing: preloadable(() => import('@/components/LanPairingDrawer').then(m => ({ default: m.LanPairingDrawer }))),
};

export function warmOverlay(name: keyof typeof modules) {
  modules[name].preload();
}

let lensAssetsWarmed = false;
const decodedLensImages: HTMLImageElement[] = [];

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
};

export function warmLensStudioAssets(): void {
  if (lensAssetsWarmed || typeof window === 'undefined' || typeof Image === 'undefined') return;
  lensAssetsWarmed = true;
  const urls = Object.values(LENS_ASSETS);
  const win = window as IdleWindow;
  let index = 0;

  const scheduleNext = () => {
    if (index >= urls.length) return;
    const runBatch = () => {
      const batch = urls.slice(index, index + 2);
      index += batch.length;
      for (const url of batch) {
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
        decodedLensImages.push(img);
        if (typeof img.decode === 'function') {
          void img.decode().catch(() => {});
        }
      }
      scheduleNext();
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(runBatch, { timeout: 2000 });
    } else {
      window.setTimeout(runBatch, 120);
    }
  };

  scheduleNext();
}

export const MemoryDrawer = modules.memory;
export const SettingsDrawer = modules.settings;
export const LittleTutorOverlay = modules.little;
export const OnboardingModal = modules.onboarding;
export const LensRunnerModal = modules.lens;
export const LensStudioDrawer = modules.studio;
export const CheatsheetDrawer = modules.cheatsheet;
export const CommandPalette = modules.command;
export const ConceptEditModal = modules.concept;
export const ImportDrawer = modules.importer;
export const OfflineBridgeModal = modules.bridge;
export const NodeDigestDrawer = modules.nodeDigest;
export const LanPairingDrawer = modules.lanPairing;
