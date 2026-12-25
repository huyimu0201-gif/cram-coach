const prefix = 'cram-coach-shell-';
const shell = prefix + 'dcbbbd4289d369fe';
const snapshots = 'cram-coach-snapshots-v1';
const files = [
  '/', '/theme.js', '/markdown.js', '/manifest.webmanifest', '/favicon.ico',
  '/assets/mascot-welcome.webp', "/assets/AIWorkbench-Bc826RXg.js","/assets/CheatsheetDrawer-DxFWqLLA.js","/assets/Combination-Dw4FChtq.js","/assets/CommandPalette-DriGEMNQ.js","/assets/ConceptEditModal-9zMrO4CE.js","/assets/DataTable-BInuOPTN.js","/assets/DraftSlot-D5MDlAmy.js","/assets/DropzoneField-BUz6UxYT.js","/assets/EvidenceThinkingBar-B0ZPdWJ4.js","/assets/GraphView-CJcRC4Xv.js","/assets/InlineMediaText-BI7wRQ-c.js","/assets/LanPairingDrawer-CYBN7QOP.js","/assets/LensRunnerModal-upykZhE5.js","/assets/LensSelector-B2kBZ-rT.js","/assets/LensStudioDrawer-D8sGSWkR.js","/assets/LittleTutor-CJN3WOL1.js","/assets/MemoryDrawer-LKxTXSz4.js","/assets/MobilePocketShell-BN6I1Tgx.js","/assets/MockExamView-BlPFM4vW.js","/assets/NodeDigestDrawer-CoLwIERK.js","/assets/OnboardingModal-BOzrhwUz.js","/assets/PracticeView-BZRGp6_d.js","/assets/SearchAndImportModals-B2JKDb0D.js","/assets/SettingsDrawer-DtAjmfl7.js","/assets/StreamMarkdown-D8Z0QDFW.js","/assets/StrictMermaidDiagram-CwZ9vhTt.js","/assets/TraceCapsule-8_WacXeU.js","/assets/TutorView-DMKGHkpB.js","/assets/VaulDrawerShell-DfYpkczq.js","/assets/VisionSolverView-DpaFKX6L.js","/assets/_commonjsHelpers-CqkleIqs.js","/assets/calendar-BvLMorlF.js","/assets/cmdk-DkrvZSp6.js","/assets/dnd-DSj4uDHM.js","/assets/floating-ui-C_4EZTW5.js","/assets/flow-C9tq_G87.js","/assets/icons-SVf22qgo.js","/assets/index-C_xZnCz5.js","/assets/index-CeahMKvV.css","/assets/katex-C5jXJg4s.js","/assets/motion-BHJTMnO4.js","/assets/react-vendor-DpIFPdzr.js","/assets/table-smEkyh-4.js","/assets/with-selector-Ci3j6yv4.js","/vendor/katex/katex.min.css","/vendor/katex/fonts/KaTeX_AMS-Regular.woff2","/vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff2","/vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff2","/vendor/katex/fonts/KaTeX_Fraktur-Bold.woff2","/vendor/katex/fonts/KaTeX_Fraktur-Regular.woff2","/vendor/katex/fonts/KaTeX_Main-Bold.woff2","/vendor/katex/fonts/KaTeX_Main-BoldItalic.woff2","/vendor/katex/fonts/KaTeX_Main-Italic.woff2","/vendor/katex/fonts/KaTeX_Main-Regular.woff2","/vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2","/vendor/katex/fonts/KaTeX_Math-Italic.woff2","/vendor/katex/fonts/KaTeX_SansSerif-Bold.woff2","/vendor/katex/fonts/KaTeX_SansSerif-Italic.woff2","/vendor/katex/fonts/KaTeX_SansSerif-Regular.woff2","/vendor/katex/fonts/KaTeX_Script-Regular.woff2","/vendor/katex/fonts/KaTeX_Size1-Regular.woff2","/vendor/katex/fonts/KaTeX_Size2-Regular.woff2","/vendor/katex/fonts/KaTeX_Size3-Regular.woff2","/vendor/katex/fonts/KaTeX_Size4-Regular.woff2","/vendor/katex/fonts/KaTeX_Typewriter-Regular.woff2"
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
