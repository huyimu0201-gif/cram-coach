const prefix = 'naiwa-coach-shell-';
const shell = prefix + '33ae71623477fc84';
const files = [
  '/', '/theme.js', '/markdown.js', '/manifest.webmanifest', '/favicon.ico',
  '/assets/app-icon.png', '/assets/app-icon-192.png', '/assets/mascot-welcome.webp', "/assets/AIWorkbench-DQsR9_x-.js","/assets/CheatsheetDrawer-BbB6i-TN.js","/assets/Combination-Dw4FChtq.js","/assets/CommandPalette-CSk5aDAy.js","/assets/CommandPalette-TGYzUYeH.css","/assets/ConceptEditModal-CY1eIbE-.js","/assets/DataTable-DJDbk7kh.js","/assets/DesktopWorkspace-BaE78OkU.css","/assets/DesktopWorkspace-DGmP-rsk.js","/assets/DraftSlot-DlSzwz5B.js","/assets/DropzoneField-Cs6U04jO.js","/assets/EvidenceThinkingBar-f6NDE-TZ.js","/assets/GraphView-0ZyUOH6O.js","/assets/GraphView-Db6P-E3y.css","/assets/LanPairingDrawer-B8tD2Kn7.js","/assets/LensRunnerModal-HAGq2l3q.js","/assets/LensSelector-DPaY7teV.js","/assets/LensStudioDrawer-XIFvpiuV.js","/assets/LibraryView-EaeBJGoW.js","/assets/LibraryView-zUJBWgB3.css","/assets/LittleTutor-DQOYNK4C.js","/assets/MagicPrimitives-9GwkEYIR.js","/assets/MemoryDrawer-Br6zSo6i.js","/assets/MobilePocketShell-DZ71HLPE.css","/assets/MobilePocketShell-DswCAxN7.js","/assets/MockExamView-BcdquzsR.css","/assets/MockExamView-CpmynzMh.js","/assets/NodeDigestDrawer-BwmaPNY-.js","/assets/NumberFlow-K2tsQ_z2.js","/assets/OnboardingModal-M3e33LkV.js","/assets/OnboardingModal-t33lzKJX.css","/assets/OpticalBadge-CTAPekw8.js","/assets/Panel-tkn8OzD8.js","/assets/Panel-wIzYUxvO.css","/assets/PracticeRadar-B9QXOuDG.js","/assets/PracticeView-w7Q4b_s0.js","/assets/PrismPrimitives-DdSdzpTT.js","/assets/RecallControls-DUNlLskD.js","/assets/SearchAndImportModals-955BWjhV.js","/assets/SettingsDrawer-CUI6kY5w.js","/assets/SourcePane-C5OlC0yQ.js","/assets/StreamMarkdown-BTkIY6u0.js","/assets/StrictMermaidDiagram-BOsVPqZe.js","/assets/TraceCapsule-CWySQuJd.js","/assets/TutorView-B3rfbuzJ.js","/assets/VaulDrawerShell-BPx8zK_o.js","/assets/VisionSolverView-DKsW7l_t.js","/assets/VisionSolverView-JYjocx_l.css","/assets/_commonjsHelpers-CqkleIqs.js","/assets/cmdk-DkrvZSp6.js","/assets/codeHighlight-DahPJLZp.js","/assets/dialogFocus-ytIrzF3h.js","/assets/dnd-BjNj7Ynp.js","/assets/floating-ui-C_4EZTW5.js","/assets/flow-C9tq_G87.js","/assets/frameClock-2TpLnqKo.js","/assets/friendlyErrors-fjKAUsG4.js","/assets/i18n-BZPCYedW.js","/assets/icons-h85x8qCr.js","/assets/index-EwaxQ9Eg.js","/assets/index-F2nvRowK.css","/assets/katex-C5jXJg4s.js","/assets/littleSource-D3bKVxF4.js","/assets/modelPrivacy-D3PAn0My.js","/assets/motion-BYsHcByK.js","/assets/overlayModules-BMxsGUMD.js","/assets/react-vendor-DpIFPdzr.js","/assets/recallAnswer-DaFcaf7y.js","/assets/shortcuts-DbK9fWmp.js","/assets/table-smEkyh-4.js","/assets/useAttemptDraft-DWAoQXUK.css","/assets/useAttemptDraft-eLtq4LGk.js","/assets/v5Helpers-B_JITOKF.js","/assets/with-selector-Ci3j6yv4.js","/vendor/katex/katex.min.css","/vendor/katex/fonts/KaTeX_AMS-Regular.woff2","/vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff2","/vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff2","/vendor/katex/fonts/KaTeX_Fraktur-Bold.woff2","/vendor/katex/fonts/KaTeX_Fraktur-Regular.woff2","/vendor/katex/fonts/KaTeX_Main-Bold.woff2","/vendor/katex/fonts/KaTeX_Main-BoldItalic.woff2","/vendor/katex/fonts/KaTeX_Main-Italic.woff2","/vendor/katex/fonts/KaTeX_Main-Regular.woff2","/vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2","/vendor/katex/fonts/KaTeX_Math-Italic.woff2","/vendor/katex/fonts/KaTeX_SansSerif-Bold.woff2","/vendor/katex/fonts/KaTeX_SansSerif-Italic.woff2","/vendor/katex/fonts/KaTeX_SansSerif-Regular.woff2","/vendor/katex/fonts/KaTeX_Script-Regular.woff2","/vendor/katex/fonts/KaTeX_Size1-Regular.woff2","/vendor/katex/fonts/KaTeX_Size2-Regular.woff2","/vendor/katex/fonts/KaTeX_Size3-Regular.woff2","/vendor/katex/fonts/KaTeX_Size4-Regular.woff2","/vendor/katex/fonts/KaTeX_Typewriter-Regular.woff2"
];

self.addEventListener('install', event => {
  // Install atomically. Never claim an existing tab until its old build closes.
  event.waitUntil(caches.open(shell).then(cache => cache.addAll(files)));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if ((key.startsWith(prefix) && key !== shell) || key.startsWith('cram-coach-shell-')
          || key === 'cram-coach-snapshots-v1') await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function cacheFirst(path) {
  const cache = await caches.open(shell);
  const cached = await cache.match(path);
  if (cached) return cached;
  const response = await fetch(path);
  if (response.ok) await cache.put(path, response.clone()).catch(() => {});
  return response;
}

// One private storage boundary. Course snapshots live only in IndexedDB, where
// rename, removal and restore can atomically invalidate them with local drafts.
// No API responses, media, pairing cookies or linked files enter Cache Storage.
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname === '/api/mobile/courses' && !url.search) {
    // A freshly launched PWA can report online while the LAN is unreachable.
    // Signal transport loss explicitly. Never cache or replace server replies
    // (including authorization errors) and never intercept score submissions.
    event.respondWith(fetch(request).catch(() => new Response(null, {
      status: 204, headers: { 'X-NaiWa-Offline': '1', 'Cache-Control': 'no-store' },
    })));
  } else if (url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(cacheFirst('/'));
  } else if (!url.search && files.includes(url.pathname)) {
    event.respondWith(cacheFirst(url.pathname));
  }
});
