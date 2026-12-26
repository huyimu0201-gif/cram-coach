import { preloadable } from './preloadable';
import { memo } from 'react';
import type { MainView } from './types';

// Loading the module is always safe. Never start a lesson or exam on hover.
const modules = {
  tutor: preloadable(() => import('@/views/TutorView').then(module => ({ default: module.TutorView }))),
  graph: preloadable(() => import('@/views/GraphView').then(module => ({ default: module.GraphView }))),
  practice: preloadable(() => import('@/views/PracticeView').then(module => ({ default: module.PracticeView }))),
  vision: preloadable(() => import('@/views/VisionSolverView').then(module => ({ default: module.VisionSolverView }))),
  mock: preloadable(() => import('@/views/MockExamView').then(module => ({ default: module.MockExamView }))),
  library: preloadable(() => import('@/views/LibraryView').then(module => ({ default: module.LibraryView }))),
  mobilePocket: preloadable(() => import('@/components/MobilePocketShell').then(module => ({ default: module.MobilePocketShell }))),
};

export const TutorView = memo(modules.tutor);
export const GraphView = memo(modules.graph);
export const MockExamView = memo(modules.mock);
export const PracticeView = memo(modules.practice);
export const VisionSolverView = memo(modules.vision);
export const LibraryView = memo(modules.library);
export const MobilePocketShell = memo(modules.mobilePocket);

export function warmView(view: MainView) {
  if (view !== 'dashboard') modules[view].preload();
}
