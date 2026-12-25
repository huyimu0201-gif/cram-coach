// Optional Windows Chrome benchmark. Run after npm run build with the project
// venv active and playwright-core on NODE_PATH: node tests/browser_perf.cjs
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const path = require('node:path');

const fixture = `
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from cram_coach.service import handle
from cram_coach.web import server
with TemporaryDirectory() as tmp:
    data = Path(tmp)
    with server(data, 0) as srv:
        handle(data, "demo")
        Thread(target=srv.serve_forever, daemon=True).start()
        print(srv.server_port, flush=True)
        try:
            input()
        except EOFError:
            pass
        srv.shutdown()
`;

async function benchmark(browser, port) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 850 }, serviceWorkers: 'block',
  });
  const id = key => page.getByTestId(key);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const frame = window.requestAnimationFrame.bind(window);
    let callbacks = 0;
    window.requestAnimationFrame = fn => { callbacks++; return frame(fn); };
    const tasks = [];
    new PerformanceObserver(list => tasks.push(...list.getEntries())).observe({ type: 'longtask' });
    window.measure = () => new Promise(ready => {
      const times = [];
      let done = false, distance = 0;
      callbacks = 0;
      frame(function tick(t) {
        if (done) return;
        distance = Math.max(distance, scrollY);
        times.push(t);
        frame(tick);
        ready();
      });
      window.finish = () => {
        done = true;
        const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => b - a);
        return {
          callbacks, distance, max: Math.round(gaps[0]), p95: Math.round(gaps[Math.floor(gaps.length / 20)]),
          longTasks: tasks.filter(e => e.startTime >= times[0]).map(e => e.duration),
        };
      };
    });
  });
  await page.goto('http://127.0.0.1:' + port + '/?no_onboarding=1');
  await id('dashboard-view').waitFor();
  await page.waitForTimeout(5000);
  console.log(browser.version());
  async function sample(name, action) {
    await page.evaluate(() => window.measure());
    const start = performance.now();
    await action();
    const elapsed = Math.round(performance.now() - start);
    await page.waitForTimeout(1000);
    const result = await page.evaluate(() => window.finish());
    console.log(name, JSON.stringify({ elapsed, ...result }));
    return result;
  }
  await sample('idle', async () => {});
  await sample('move', () => page.mouse.move(900, 480, { steps: 30 }));
  for (let round = 0; round < 3; round++) {
    const scroll = await sample('scroll', async () => {
      for (let i = 0; i < 24; i++) await page.mouse.wheel(0, i < 12 ? 18 : -18);
    });
    assert(scroll.distance > 0);
    for (const [view, target] of Object.entries({
      practice: 'practice-tab-drill', tutor: 'tutor-zen-toggle', dashboard: 'dashboard-view',
    })) {
      await sample(view, async () => {
        await id('nav-' + view).click();
        await id(target).waitFor();
      });
    }
    await sample('open', async () => {
      await id('util-settings').click();
      await id('settings-drawer').waitFor();
    });
    await sample('close', async () => {
      await page.keyboard.press('Escape');
      await id('settings-drawer').waitFor({ state: 'hidden' });
    });
  }

  await id('island-hub-toggle').click();
  await id('island-model-bindings').waitFor();
  await page.waitForTimeout(600);
  const initial = await id('island-coach-strict').getAttribute('aria-pressed') === 'true' ? 'strict' : 'free';
  const other = initial === 'strict' ? 'free' : 'strict';
  const main = await id('dashboard-view').elementHandle();
  const requests = [];
  let fail = false;
  await page.route('**/api', async route => {
    const { action } = route.request().postDataJSON();
    requests.push(action);
    if (action === 'coach_mode') {
      await new Promise(resolve => setTimeout(resolve, 300));
      if (fail) return route.fulfill({ status: 500, json: { error: 'Rollback test' } });
    }
    await route.continue();
  });
  for (const mode of [other, initial, other]) {
    requests.length = 0;
    await sample(fail ? 'rollback' : mode, async () => {
      const elapsed = await id('island-coach-' + mode).evaluate(async button => {
        const start = performance.now();
        button.click();
        await Promise.resolve();
        return button.getAttribute('aria-pressed') === 'true' ? performance.now() - start : null;
      });
      assert.notEqual(elapsed, null, 'Expected the highlight before the delayed response');
      console.log('click-to-DOM (ms)', elapsed);
    });
    assert.deepEqual(requests, ['coach_mode']);
    assert(await main.evaluate(node => node.isConnected));
    assert.equal(await id('island-coach-' + (fail ? initial : mode)).getAttribute('aria-pressed'), 'true');
    if (fail) await page.getByText('Rollback test').first().waitFor();
    fail = mode === initial;
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await id('util-home').click();
  await page.waitForTimeout(2500);
  await sample('welcome', async () => {});
  assert.deepEqual(errors, []);
}

(async () => {
  const server = spawn(process.env.PYTHON || 'python', ['-c', fixture], {
    cwd: path.join(__dirname, '..'), stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  const lines = createInterface({ input: server.stdout });
  let browser;
  try {
    const [port] = await once(lines, 'line', { signal: AbortSignal.timeout(30000) });
    assert(/^\d+$/.test(port));
    browser = await chromium.launch({ channel: 'chrome' });
    await benchmark(browser, port);
  } finally {
    lines.close();
    server.stdin.end();
    await browser?.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
