// Headless checks for the browser update notice (public/update-notice.js): the
// board's status line and Home's live line show a compatible update as quiet
// text and a major one with the accent; the popover offers Update now, Later
// and automatic installs; the major dialog starts on Later so Enter never
// approves; SSE updating puts all open tabs into write-hold without
// Reconnecting flicker; held document/iframe writes flush cleanly across a
// same-port backend restart; the initiating tab auto-reloads preserving canvas
// geometry while other open tabs show Tinka X.Y updated · Refresh; a failed
// install shows its reason and Try again; a review case offers only the agent
// request; the Inspector's Tinka section maps Ask first / Automatic / Off to
// the update policy.
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig, VERSION} from '../lib/config.mjs';
import {applyOperation, getBoardSnapshot} from '../lib/workspace.mjs';
import {HttpError} from '../lib/paths.mjs';
import {listen, closeAppServer} from '../server.mjs';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const root = await mkdtemp(path.join(os.tmpdir(), 'tinka-update-notice-'));
const ownEvidence = !process.env.TINKA_EVIDENCE_DIR;
const evidence = process.env.TINKA_EVIDENCE_DIR || await mkdtemp(path.join(os.tmpdir(), 'tinka-update-notice-evidence-')); await mkdir(evidence, {recursive: true});
let server, browser, config, checks = 0; const errors = [];
const ok = (value, message) => { assert.ok(value, message); checks++; };
const eq = (a, b, message) => { assert.deepEqual(a, b, message); checks++; };
const display = version => version.replace(/^(\d+\.\d+)\.0$/, '$1');
const [major] = VERSION.split('.').map(Number);
const COMPATIBLE = `${major}.99.0`, MAJOR = `${major + 1}.0.0`;

// The update source: what lib/update-browser.mjs would report, under test control.
const S = {};
function reset() {
  Object.assign(S, {version: VERSION, policy: 'notify', offer: null, kind: null, reason: null, snoozed: false, install: null, posts: []});
  if (config) config.version = VERSION;
}
function offer(version, kind = null, reason = null) { S.offer = version; S.kind = kind; S.reason = reason; S.snoozed = false; }
const updates = {
  async view() {
    const latest = S.offer ? {version: S.offer, display: display(S.offer), major: S.offer === MAJOR, notes: `https://github.com/bladnman/tinka/releases/tag/v${S.offer}`} : null;
    const kind = latest && S.policy !== 'off' ? S.kind || (latest.major ? 'major' : S.policy === 'auto' ? 'deferred' : 'compatible') : null;
    return {installed: true, version: S.version, display: display(S.version), project: 'Field Notes', agentCommand: 'node tinka/app/cli.mjs update --config tinka/local/config.json', policy: S.policy, checkedAt: Date.now(), checkFailed: false, latest, notice: kind ? {kind, version: latest.version, display: latest.display, major: latest.major, reason: S.reason, snoozed: S.snoozed} : null, install: S.install};
  },
  async install(input = {}) {
    S.posts.push(['install', input]);
    if (S.policy === 'off') throw new HttpError(409, 'Updates are off for this project.');
    const target = S.offer || input.version || COMPATIBLE;
    S.install = {state: 'running', from: S.version, to: target, display: display(target), major: target === MAJOR, startedAt: Date.now()};
    return {install: S.install};
  },
  async preference(input) {
    S.posts.push(['preference', input]);
    if (input.action === 'later') S.snoozed = true;
    if (input.action === 'policy') S.policy = input.policy;
    return updates.view();
  },
};
const finish = ({failed = null} = {}) => {
  S.install = {...S.install, state: failed ? 'failed' : 'updated', ...(failed ? {reason: failed} : {})};
  if (!failed) { S.version = S.install.to; if (config) config.version = S.install.to; S.offer = null; }
  else { S.kind = 'failed'; S.reason = failed; }
};

try {
  reset();
  const file = path.join(root, 'config.json'); await main(['init', '--config', file, '--boards', path.join(root, 'boards'), '--label', 'Field Notes']); config = await loadConfig(file);
  const op = async (type, fields) => (await applyOperation(config, {type, ...fields})).result;
  const assets = path.join(config.boardsRoot, 'assets'); await mkdir(assets);
  const design = (title, hue) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{margin:0;font:18px system-ui;background:#f6f3ea;color:#2e3328}header{height:70px;background:${hue};opacity:.85}main{padding:28px}h1{font:600 34px Georgia,serif;margin:0 0 12px}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:24px}.cards div{height:180px;border-radius:12px;background:${hue}33;box-shadow:inset 0 0 0 1px ${hue}55}</style><header></header><main><h1>${title}</h1><p>Monthly or yearly, with the saving spelled out.</p><div class="cards"><div></div><div></div><div></div></div></main>`;
  for (const [name, title, hue] of [['quiet.html', 'Quiet table', '#5f7a4a'], ['cards.html', 'Plan cards', '#a9783f'], ['calc.html', 'Calculator', '#466f86']]) await writeFile(path.join(assets, name), design(title, hue));
  await op('updateWorkspace', {patch: {resourceRoots: {assets: {path: '../assets'}}}});
  await op('createBoard', {id: 'pricing', title: 'Pricing page · round 2'});
  const placements = [];
  for (const [index, [name, title]] of [['quiet.html', 'Quiet table'], ['cards.html', 'Plan cards'], ['calc.html', 'Calculator']].entries()) placements.push(await op('createItem', {boardId: 'pricing', item: {title, number: `0${index + 1}`, content: {kind: 'html', resource: {rootId: 'assets', path: name}}}, placement: {x: index * 780, y: 0, width: 720, height: 560, presentation: {mode: 'panel', viewport: {width: 1000, height: 720}}}}));
  await op('createItem', {boardId: 'pricing', item: {title: 'Which layout makes the yearly saving obvious?', content: {kind: 'note', text: 'Star one, or leave a note.'}}, placement: {x: 0, y: 620, width: 420, height: 140}});
  server = await listen(config, {port: 0, updates}); const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({headless: true, ...(process.env.CHROMIUM_EXECUTABLE ? {executablePath: process.env.CHROMIUM_EXECUTABLE} : {})});
  async function open(width, scheme, url = `${base}/boards/pricing/`) {
    const context = await browser.newContext({viewport: {width, height: width > 720 ? 900 : 844}, colorScheme: scheme, reducedMotion: 'reduce', deviceScaleFactor: 2});
    await context.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async text => { window.__copied = text; }, readText: async () => window.__copied || ''}}); window.__marker = 'same page'; });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message)); page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
    await page.goto(url); await page.locator(url.includes('/boards/') ? '#live-status:not(:empty)' : '#connection').waitFor({state: 'attached'}); await page.waitForTimeout(150);
    return {context, page};
  }
  const shot = (page, name) => page.screenshot({path: path.join(evidence, `${name}.png`)});
  const chip = page => page.locator('.update-chip');

  // (1) Compatible: quiet text; the popover's Update now, Later, Automatic and agent request.
  offer(COMPATIBLE);
  let {context, page} = await open(1440, 'light');
  await chip(page).waitFor();
  eq(await chip(page).evaluate(b => [b.dataset.kind, b.textContent.trim(), b.closest('.status-line') !== null]), ['minor', `Tinka ${display(COMPATIBLE)} available`, true], 'A compatible update is quiet text on the status line');
  ok(await chip(page).evaluate(b => getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)'), 'No fill or dot for a compatible update');
  await chip(page).click();
  const pop = page.locator('.update-pop'); await pop.waitFor();
  eq(await pop.locator('h4').textContent(), `Tinka ${display(COMPATIBLE)} is available`, 'The popover names the update');
  ok(await pop.getByRole('button', {name: 'Update now'}).isVisible() && await pop.getByRole('button', {name: 'Later'}).isVisible(), 'Update now and Later');
  ok(await pop.getByLabel('Install compatible updates automatically').isVisible(), 'Automatic installs are offered');
  await pop.getByRole('button', {name: 'Copy a request for your agent'}).click();
  const copiedCompatible = await page.evaluate(() => window.__copied);
  ok(copiedCompatible.includes('node tinka/app/cli.mjs update --config tinka/local/config.json now') && !copiedCompatible.includes('project.json'), 'The agent request carries the command and never mentions project.json');
  await shot(page, 'compatible-1440-light');
  await pop.getByLabel('Install compatible updates automatically').check();
  await page.waitForFunction(() => document.querySelector('.update-pop .update-status')?.textContent.includes('as Tinka starts'));
  eq(S.posts.at(-1), ['preference', {action: 'policy', policy: 'auto'}], 'Automatic is the auto update policy');
  await page.keyboard.press('Escape'); ok(!await pop.count(), 'Escape closes the popover');
  ok(!await chip(page).count(), 'With Automatic, a compatible update goes quiet');
  await page.locator('#board-info-toggle').click();
  const about = page.locator('.update-about'); await about.waitFor();
  ok((await about.textContent()).includes(`${display(COMPATIBLE)} installs next time Tinka starts`), 'The Inspector says when it installs');
  eq(await about.locator('[data-policy]').evaluateAll(buttons => buttons.map(b => [b.textContent, b.getAttribute('aria-pressed')])), [['Ask first', 'false'], ['Automatic', 'true'], ['Off', 'false']], 'Ask first / Automatic / Off show the policy');
  await about.getByRole('button', {name: 'Ask first'}).click();
  await page.locator('.update-chip').waitFor();
  eq(S.posts.at(-1), ['preference', {action: 'policy', policy: 'notify'}], 'Ask first is the notify policy');
  await page.locator('#board-info-close').click();
  await chip(page).click(); await page.locator('.update-pop').getByRole('button', {name: 'Later'}).click();
  await page.waitForFunction(() => !document.querySelector('.update-chip'));
  eq(S.posts.at(-1), ['preference', {action: 'later'}], 'Later is update later (24 hours)');
  await context.close();

  // (2) Major: accent and dot; the consent dialog starts on Later; Enter never approves.
  reset(); offer(MAJOR);
  ({context, page} = await open(1440, 'light'));
  await chip(page).waitFor();
  eq(await chip(page).evaluate(b => [b.dataset.kind, b.textContent.trim(), getComputedStyle(b, '::before').width]), ['major', `Tinka ${display(MAJOR)} available`, '6px'], 'A major update has the accent and a dot');
  await chip(page).click();
  const dialog = page.locator('dialog.update-dialog[open]'); await dialog.waitFor();
  eq(await dialog.locator('h2').textContent(), `Update to Tinka ${display(MAJOR)}?`, 'The consent question');
  eq(await dialog.locator('.update-facts li').count(), 4, 'Four facts');
  ok(await dialog.getByRole('link', {name: `What's new in ${display(MAJOR)}`}).isVisible(), "What's new");
  eq(await page.evaluate(() => document.activeElement?.dataset.update), 'later', 'Focus starts on Later');
  await shot(page, 'major-consent-1440-light');
  await page.keyboard.press('Enter');
  await dialog.waitFor({state: 'detached'});
  ok(!S.posts.some(([kind]) => kind === 'install'), 'Enter chose Later: nothing installed');
  eq(S.posts.at(-1), ['preference', {action: 'later'}], 'Later snoozed the reminder');
  S.snoozed = false;
  await page.reload(); await chip(page).waitFor(); await chip(page).click(); await dialog.waitFor();
  await dialog.getByRole('button', {name: 'Copy the request'}).click();
  const copiedMajor = await page.evaluate(() => window.__copied);
  ok(copiedMajor.includes(`I know ${display(MAJOR)} is a major update, and I agree to install it.`) && !copiedMajor.includes('project.json'), 'The agent request carries the yes and no project.json pin text');

  // (3) Multi-tab SSE `updating` + held document/iframe writes across same-port server swap +
  //     initiating-tab auto-reload (preserving canvas zoom/pan) vs background-tab passive Refresh.
  const bgPage = await context.newPage();
  bgPage.on('pageerror', error => errors.push(error.message));
  await bgPage.goto(`${base}/boards/pricing/`);
  await bgPage.locator('#live-status:not(:empty)').waitFor({state: 'attached'});
  await bgPage.waitForTimeout(150);

  // Create a local Markdown document on bgPage and keep its media.html iframe editor open before swap.
  await bgPage.mouse.move(640, 380);
  await bgPage.keyboard.press('d');
  const docFrame = bgPage.frameLocator('.workspace-card.doc-editing iframe');
  const docEditor = docFrame.locator('article.doc-editing');
  await docEditor.locator('h1').waitFor({timeout: 15000});

  // Set custom non-resting canvas zoom & pan on the initiating tab `page`, and mark both tabs prior to reload.
  await page.evaluate(() => { window.__marker = 'before-reload'; window.__reconnectingSeen = false; });
  await bgPage.evaluate(() => { window.__marker = 'before-reload'; window.__reconnectingSeen = false; });
  for (const p of [page, bgPage]) {
    await p.evaluate(() => {
      const obs = new MutationObserver(() => {
        if ((document.getElementById('live-status')?.textContent || '').includes('Reconnecting') && document.body.classList.contains('tinka-updating')) {
          window.__reconnectingSeen = true;
        }
      });
      obs.observe(document.getElementById('live-status'), {childList: true, subtree: true, characterData: true});
    });
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({state: 'detached'});
  await page.locator('#zoom-plus').click();
  await page.locator('#zoom-plus').click();
  await page.mouse.move(500, 400);
  await page.mouse.wheel(140, 90);
  await page.waitForTimeout(80);
  const readTransform = p => p.evaluate(() => { const m = new DOMMatrix(getComputedStyle(document.getElementById('world')).transform); return {zoom: m.a, x: m.e, y: m.f}; });
  const viewBeforeReload = await readTransform(page);
  ok(viewBeforeReload.zoom > 1.2, 'Initiating tab has custom zoomed/panned canvas geometry before update');

  // Re-open major consent dialog on `page` and click Update!
  await chip(page).click();
  await dialog.waitFor();
  await dialog.getByRole('button', {name: `Update to ${display(MAJOR)}`}).click();
  await dialog.waitFor({state: 'detached'});
  eq(S.posts.at(-1), ['install', {version: MAJOR, consent: 'major'}], 'Update sends the install request');

  // Both initiating tab AND background tab immediately enter busy/write-hold (bgPage via SSE `event: updating`).
  await page.locator('.update-chip[data-kind="busy"]').waitFor();
  await bgPage.locator('.update-chip[data-kind="busy"]').waitFor();
  eq((await chip(page).textContent()).trim(), `Updating to ${display(MAJOR)}… changes wait`, 'The status line says changes wait');
  eq((await chip(bgPage).textContent()).trim(), `Updating to ${display(MAJOR)}… changes wait`, 'Background tab also enters Updating via SSE');
  ok(await page.evaluate(() => document.body.classList.contains('tinka-updating') && getComputedStyle(document.querySelector('.chrome-add')).pointerEvents === 'none'), 'Adding pauses');
  ok(await bgPage.evaluate(() => document.body.classList.contains('tinka-updating')), 'Background tab also pauses');

  // Queue TWO writes while updating is active:
  // (a) POST /api/documents via swapFetch on the initiating tab `page`
  const pageDocWrite = page.evaluate(async () => {
    const {swapFetch} = await import('/app/update-hold.js');
    const cfg = await (await fetch('/api/config', {cache: 'no-store'})).json();
    const ws = await (await fetch('/api/workspace?view=header', {cache: 'no-store'})).json();
    const res = await swapFetch('/api/documents', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-tinka-workspace': cfg.workspaceId},
      body: JSON.stringify({workspaceId: ws.workspaceId, targetBoardId: 'pricing', targetPosition: {x: 100, y: 820}, expectedRevision: ws.revision, operationId: crypto.randomUUID(), title: 'Queued On Initiating Tab', text: '# Queued On Initiating Tab\n\nFlushed before auto-reload.\n', width: 360, height: 460}),
    }, {workspaceId: cfg.workspaceId});
    window.__pageDocDone = res.ok;
    return res.ok;
  });
  // (b) In-place Markdown iframe edit (`PUT /api/documents/:id`) inside `bgPage`'s media.html frame!
  await docEditor.click();
  await bgPage.keyboard.type('Swap Heading');
  await bgPage.keyboard.press('Enter');
  await bgPage.keyboard.type('Saved across backend swap!');
  await bgPage.keyboard.press('Escape');

  await page.waitForTimeout(120);
  ok(await page.evaluate(() => window.__pageDocDone !== true), 'Initiating-tab POST /api/documents waits while Tinka updates');
  await shot(page, 'updating-1440-light');

  // Perform a real server restart on the exact same port!
  const savedPort = server.address().port;
  await closeAppServer(server);
  server = null;
  finish();
  server = await listen(config, {port: savedPort, updates});

  // Wait for held writes to flush, initiating `page` to auto-reload, and `bgPage` to show passive Refresh!
  eq(await pageDocWrite, true, 'Held POST /api/documents flushed cleanly before initiating tab reloaded');
  await page.waitForFunction(() => window.__marker === 'same page', null, {timeout: 10000});
  await page.locator('#live-status:not(:empty)').waitFor({state: 'attached'});
  await page.waitForTimeout(200);
  const viewAfterReload = await readTransform(page);
  ok(Math.abs(viewAfterReload.zoom - viewBeforeReload.zoom) < 1e-3 && Math.abs(viewAfterReload.x - viewBeforeReload.x) < 2 && Math.abs(viewAfterReload.y - viewBeforeReload.y) < 2, `Initiating tab preserved canvas zoom/pan across auto-reload (${JSON.stringify(viewBeforeReload)} -> ${JSON.stringify(viewAfterReload)})`);
  ok(await page.locator('#live-refresh').isHidden(), 'Initiating tab is already running the new version after auto-reload (no redundant Refresh banner)');
  eq(await page.evaluate(async () => (await (await fetch('/api/config', {cache: 'no-store'})).json()).version), MAJOR, 'Reloaded initiating tab sees new backend version');

  // Background tab did NOT reload and shows passive "Tinka X.Y updated · Refresh"!
  await bgPage.locator('#live-refresh:not([hidden])').waitFor({timeout: 10000});
  eq(await bgPage.locator('#live-refresh').textContent(), `Tinka ${display(MAJOR)} updated · Refresh`, 'Background tab shows passive Tinka X.Y updated · Refresh');
  ok(await bgPage.evaluate(() => window.__marker === 'before-reload' && !document.body.classList.contains('tinka-updating')), 'Background tab did NOT auto-reload and editing returned');
  eq(await bgPage.evaluate(() => window.__reconnectingSeen), false, 'No Reconnecting flicker while tinka-updating was active');
  await bgPage.locator('.workspace-card.doc-editing').waitFor({state: 'detached', timeout: 10000});

  // Verify both Markdown documents (from page and bgPage's iframe) persisted 100% intact on disk!
  const pricingAfter = await getBoardSnapshot(config, 'pricing');
  const markdownBodies = [];
  for (const item of Object.values(pricingAfter.items)) {
    if (item.content?.kind === 'markdown' && item.content.resource?.rootId === 'imports') {
      markdownBodies.push(await readFile(path.join(config.boardsRoot, 'imports', item.content.resource.path), 'utf8'));
    }
  }
  ok(markdownBodies.some(text => text.includes('Flushed before auto-reload.')), 'POST /api/documents saved intact across swap');
  ok(markdownBodies.some(text => text.includes('Saved across backend swap!')), 'Iframe PUT /api/documents/:id saved intact across swap');
  await shot(bgPage, 'ready-1440-light');
  await context.close();

  // (4) Failed: the reason and Try again (with the yes already given), plus the agent details.
  reset(); offer(MAJOR, 'failed', 'Compatibility asset does not match the downloaded package.');
  S.install = {state: 'failed', from: VERSION, to: MAJOR, display: display(MAJOR), major: true, startedAt: Date.now(), reason: S.reason};
  ({context, page} = await open(1440, 'light'));
  await chip(page).waitFor();
  eq([await chip(page).getAttribute('data-kind'), (await chip(page).textContent()).trim()], ['failed', "Update didn't finish"], 'A failed install says so');
  await chip(page).click(); await page.locator('.update-pop').waitFor();
  ok((await page.locator('.update-reason').textContent()).includes('does not match the downloaded package'), 'The reason is shown');
  await page.locator('.update-pop').getByRole('button', {name: 'Copy details for your agent'}).click();
  ok((await page.evaluate(() => window.__copied)).includes('now --major'), 'The details carry the retry command');
  await shot(page, 'failed-1440-light');
  await page.locator('.update-pop').getByRole('button', {name: 'Try again'}).click();
  await page.locator('.update-chip[data-kind="busy"]').waitFor();
  eq(S.posts.at(-1), ['install', {version: MAJOR, consent: 'major'}], 'Try again repeats the same request');
  finish({failed: 'Installed app health identity/version mismatch.'});
  await page.locator('.update-chip[data-kind="failed"]').waitFor({timeout: 5000});
  ok(await page.evaluate(() => !document.body.classList.contains('tinka-updating')), 'Back on the old version, editing returns');
  await context.close();

  // (5) Needs review: only the agent request; policy Off quiets everything.
  reset(); offer(COMPATIBLE, 'review', 'This copy of Tinka has local changes or no file baseline, so it does not replace itself from the browser.');
  ({context, page} = await open(1440, 'light'));
  await chip(page).click(); await page.locator('.update-pop').waitFor();
  eq(await page.locator('.update-pop').getByRole('button').evaluateAll(buttons => buttons.map(b => b.textContent.trim())), ['Copy request for your agent', 'Later'], 'Review offers only the agent request (and Later)');
  await page.locator('.update-pop').getByRole('button', {name: 'Copy request for your agent'}).click();
  ok((await page.evaluate(() => window.__copied)).includes('local changes'), 'The request says why');
  await page.keyboard.press('Escape');
  await page.locator('#board-info-toggle').click(); await page.locator('.update-about').getByRole('button', {name: 'Off'}).click();
  await page.waitForFunction(() => !document.querySelector('.update-chip'));
  eq(S.posts.at(-1), ['preference', {action: 'policy', policy: 'off'}], 'Off is the off policy');
  ok((await page.locator('.update-about').textContent()).includes('updates are off'), 'The Inspector says updates are off');
  await context.close();

  // (6) Home's live line: initiating Home tab auto-reloads while a second Home tab shows passive Refresh.
  reset(); offer(MAJOR);
  ({context, page} = await open(1440, 'light', `${base}/`));
  const bgHome = await context.newPage();
  bgHome.on('pageerror', error => errors.push(error.message));
  // The second tab hears of an update over its live connection, which Home opens last.
  const listening = bgHome.waitForResponse(response => response.url().includes('/api/events') && response.ok());
  await bgHome.goto(`${base}/`);
  await bgHome.locator('#connection').waitFor({state: 'attached'}); await listening;
  await page.evaluate(() => { window.__marker = 'before-home-reload'; });
  await bgHome.evaluate(() => { window.__marker = 'before-home-reload'; });
  await chip(page).waitFor();
  ok(await chip(page).evaluate(b => b.closest('.masthead .live') !== null), 'Home shows it on the live line');
  await chip(page).click(); await page.locator('dialog.update-dialog[open]').waitFor();
  eq(await page.evaluate(() => document.activeElement?.dataset.update), 'later', 'Home: focus starts on Later');
  await shot(page, 'home-major-consent-1440-light');
  await page.locator('dialog.update-dialog').getByRole('button', {name: `Update to ${display(MAJOR)}`}).click();
  await page.locator('.masthead .live .update-chip[data-kind="busy"]').waitFor();
  await bgHome.locator('.masthead .live .update-chip[data-kind="busy"]').waitFor();
  finish();
  await page.waitForFunction(() => window.__marker === 'same page', null, {timeout: 10000});
  await bgHome.locator('.masthead .live .update-refresh').waitFor({timeout: 10000});
  eq(await bgHome.locator('.update-refresh').textContent(), `Tinka ${display(MAJOR)} updated · Refresh`, 'Background Home tab: Tinka X.Y updated · Refresh');
  ok(await bgHome.evaluate(() => window.__marker === 'before-home-reload'), 'Background Home tab did not reload automatically');
  await shot(bgHome, 'home-ready-1440-light');
  await context.close();

  // (7) Every state at 1440 and 390, light and dark.
  const states = {
    compatible: async page => { await chip(page).click(); await page.locator('.update-pop').waitFor(); },
    'major-consent': async page => { await chip(page).click(); await page.locator('dialog.update-dialog[open]').waitFor(); },
    updating: async page => { await page.locator('.update-chip[data-kind="busy"]').waitFor(); },
    ready: async page => { finish(); await page.locator('#live-refresh:not([hidden])').waitFor({timeout: 5000}); },
    failed: async page => { await chip(page).click(); await page.locator('.update-pop').waitFor(); },
  };
  const setup = {
    compatible: () => offer(COMPATIBLE),
    'major-consent': () => offer(MAJOR),
    updating: () => { offer(MAJOR); S.install = {state: 'running', from: VERSION, to: MAJOR, display: display(MAJOR), major: true, startedAt: Date.now()}; },
    ready: () => { offer(MAJOR); S.install = {state: 'running', from: VERSION, to: MAJOR, display: display(MAJOR), major: true, startedAt: Date.now()}; },
    failed: () => { offer(MAJOR, 'failed', 'Compatibility asset does not match the downloaded package.'); S.install = {state: 'failed', from: VERSION, to: MAJOR, display: display(MAJOR), major: true, startedAt: Date.now(), reason: S.reason}; },
  };
  for (const width of [1440, 390]) for (const scheme of ['light', 'dark']) {
    for (const [name, act] of Object.entries(states)) {
      reset(); setup[name]();
      ({context, page} = await open(width, scheme));
      if (name !== 'ready' && name !== 'updating') await chip(page).waitFor();
      await act(page);
      if (width === 390 && name !== 'ready') ok(await page.locator('.update-chip, dialog.update-dialog[open]').first().isVisible(), `Phone ${scheme} ${name}: visible`);
      if (width === 390 && ['compatible', 'failed'].includes(name)) ok(await page.locator('.update-pop').evaluate(element => { const box = element.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.top >= 0; }), `Phone ${scheme} ${name}: the popover fits`);
      await shot(page, `${name}-${width}-${scheme}`);
      await context.close();
    }
  }
  reset(); offer(COMPATIBLE);
  ({context, page} = await open(390, 'light', `${base}/`)); await chip(page).waitFor(); await shot(page, 'home-compatible-390-light'); await context.close();

  eq(errors, [], 'No page errors');
  console.log(`Update notice browser checks passed (${checks} checks). Screenshots: ${evidence}`);
} finally {
  await browser?.close(); if (server) await closeAppServer(server); await rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  if (ownEvidence) await rm(evidence, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
}
