const prefix = 'cram-coach-shell-';
const shell = prefix + '2126aa3349ddffc1';
const snapshots = 'cram-coach-snapshots-v1';
const files = [
  '/', '/theme.js', '/markdown.js', '/manifest.webmanifest', '/favicon.ico',
  '/assets/mascot-welcome.webp', "/assets/AIWorkbench-nPxnyP0H.js","/assets/CheatsheetDrawer-Df3eLOjf.js","/assets/Combination-Dw4FChtq.js","/assets/CommandPalette-DgUIXqqL.js","/assets/ConceptEditModal-AlIwRLPp.js","/assets/DataTable-Blgt-uYJ.js","/assets/DraftSlot-DIhBghYe.js","/assets/DropzoneField-CXIdNHQM.js","/assets/EvidenceThinkingBar-CyFgjd8J.js","/assets/GraphView-A8AYwT3M.js","/assets/InlineMediaText-Btgk3ud2.js","/assets/LanPairingDrawer-CzgY3QNV.js","/assets/LensRunnerModal-cnq1nOrk.js","/assets/LensSelector-W0ANXjYl.js","/assets/LensStudioDrawer-Cze8N1ES.js","/assets/LittleTutor-BVU8s6jc.js","/assets/MemoryDrawer-CSymanQk.js","/assets/MobilePocketShell-CcTkuIMK.js","/assets/MockExamView-CYntDZk_.js","/assets/NodeDigestDrawer-ugVnwEfv.js","/assets/OnboardingModal-BqgLF4w_.js","/assets/PracticeView--y5M3qkx.js","/assets/RecallControls-D8ZDOlaZ.js","/assets/SearchAndImportModals-DELHSwIh.js","/assets/SettingsDrawer-D8szFEBk.js","/assets/StreamMarkdown-C4py6hrh.js","/assets/StrictMermaidDiagram-C-2WWYT2.js","/assets/TraceCapsule-Y9O-l6nf.js","/assets/TutorView-CfZN_bUy.js","/assets/VaulDrawerShell-Cwh5nqyC.js","/assets/VisionSolverView-Ds-R3wq1.js","/assets/_commonjsHelpers-CqkleIqs.js","/assets/calendar-BvLMorlF.js","/assets/cmdk-DkrvZSp6.js","/assets/dnd-DSj4uDHM.js","/assets/floating-ui-C_4EZTW5.js","/assets/flow-C9tq_G87.js","/assets/icons-SVf22qgo.js","/assets/index-CW7rlxa8.js","/assets/index-CrfEQ6UW.css","/assets/katex-C5jXJg4s.js","/assets/motion-BHJTMnO4.js","/assets/react-vendor-DpIFPdzr.js","/assets/table-smEkyh-4.js","/assets/with-selector-Ci3j6yv4.js","/vendor/katex/katex.min.css","/vendor/katex/fonts/KaTeX_AMS-Regular.woff2","/vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff2","/vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff2","/vendor/katex/fonts/KaTeX_Fraktur-Bold.woff2","/vendor/katex/fonts/KaTeX_Fraktur-Regular.woff2","/vendor/katex/fonts/KaTeX_Main-Bold.woff2","/vendor/katex/fonts/KaTeX_Main-BoldItalic.woff2","/vendor/katex/fonts/KaTeX_Main-Italic.woff2","/vendor/katex/fonts/KaTeX_Main-Regular.woff2","/vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2","/vendor/katex/fonts/KaTeX_Math-Italic.woff2","/vendor/katex/fonts/KaTeX_SansSerif-Bold.woff2","/vendor/katex/fonts/KaTeX_SansSerif-Italic.woff2","/vendor/katex/fonts/KaTeX_SansSerif-Regular.woff2","/vendor/katex/fonts/KaTeX_Script-Regular.woff2","/vendor/katex/fonts/KaTeX_Size1-Regular.woff2","/vendor/katex/fonts/KaTeX_Size2-Regular.woff2","/vendor/katex/fonts/KaTeX_Size3-Regular.woff2","/vendor/katex/fonts/KaTeX_Size4-Regular.woff2","/vendor/katex/fonts/KaTeX_Typewriter-Regular.woff2"
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(shell).then(cache => cache.addAll(files)));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== shell) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function cacheFirst(request) {
  const cache = await caches.open(shell);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

// Never cache pairing data, live exam state, conversations or general RPC results.
async function networkFirst(request) {
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const cached = await (await caches.open(snapshots)).match(request);
    if (cached) return cached;
    throw error;
  }
  const cache = await caches.open(snapshots);
  if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
    await cache.put(request, response.clone()).catch(() => {});
  } else if ([401, 403, 404, 423].includes(response.status)) {
    await cache.delete(request);
  }
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const path = url.pathname;
  if (/^\/api\/mobile\/snapshot\/[^/]+$/.test(path) && !url.search) {
    event.respondWith(networkFirst(request));
  } else if (path === '/' || path === '/index.html') {
    event.respondWith(cacheFirst('/'));
  } else if (!url.search && (files.includes(path) || /^\/(assets|vendor)\//.test(path))) {
    event.respondWith(cacheFirst(request));
  }
});
