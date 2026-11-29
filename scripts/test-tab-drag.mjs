import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '../../ac-web/node_modules/playwright');
const root = resolve(import.meta.dirname, '..');
const scratch = await mkdtemp(join(tmpdir(), 'vibes-tab-drag-'));
const streams = new Set();
const reorders = [];
let tabs = Array.from({ length: 12 }, (_, index) => ({ id: `tab-${index}`, label: `Platform ${index}`, kind: 'ai', running: false, tab: true, actions: ['scheduleQueue'] }));
const publish = message => { for (const response of streams) response.write(`data: ${JSON.stringify(message)}\n\n`); };
const hello = () => publish({ type: 'hello', protocol: 1, host: 'vibes', surfaces: tabs, platforms: [] });
let epoch = 0;
let theme = { '--vscode-editor-background': 'rgb(248 245 240)', '--vscode-toolbar-hoverBackground': 'rgba(40, 50, 60, 0.6)' };
let delayedTab = 'tab-1';
let failTab = 'tab-2';
let delayedRequest;
const publishDocument = (surface, requestId) => publish({ type: 'document', surface, requestId, epoch: ++epoch,
  html: '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src none"><script nonce="fixture"></script></head><body><input id="input" aria-label="Drag fixture"></body></html>' });
const host = createServer(async (request, response) => {
  if (request.headers.authorization !== `Bearer ${'a'.repeat(64)}`) { response.writeHead(403).end(); return; }
  if (request.url === '/status') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ protocol: 1, workspace: 'drag-fixture', locale: 'en', allowed: true, signedIn: true, background: true, theme, logo: '' })); return; }
  if (request.url === '/events') {
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(': ready\n\n');
    streams.add(response); response.on('close', () => streams.delete(response)); hello(); return;
  }
  if (request.url === '/message') {
    let body = ''; for await (const chunk of request) body += chunk;
    const message = JSON.parse(body);
    if (message.type === 'open' && message.surface === failTab) { response.writeHead(500).end(); return; }
    if (message.type === 'open') {
      if (message.surface === delayedTab) delayedRequest = message.requestId;
      else publishDocument(message.surface, message.requestId);
    }
    if (message.type === 'reorderTabs') { reorders.push(message.order); tabs = message.order.map(id => tabs.find(tab => tab.id === id)); hello(); }
    if (message.type === 'removeTab') { tabs = tabs.filter(tab => tab.id !== message.surface); hello(); }
    if (message.type === 'history') publish({ type: 'history', conversations: [{ id: 'saved', title: 'Saved conversation', surface: message.surface }] });
    if (message.type === 'conversation') publish({ type: 'error', surface: message.surface, requestId: message.requestId, text: 'Original host message' });
    response.writeHead(204).end(); return;
  }
  response.writeHead(204).end();
});
let browser, shell, heartbeat;
try {
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  await writeFile(join(scratch, 'host.json'), JSON.stringify({ protocol: 1, pid: process.pid, port: host.address().port, token: 'a'.repeat(64) }), { mode: 0o600 });
  process.env.ARARA_VIBES_HOSTS = scratch;
  const bundle = join(scratch, 'shell.cjs');
  await build({ stdin: { contents: "export { startShell } from './src/host/server';", resolveDir: root }, outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const { startShell } = require(bundle);
  let expanded = true;
  shell = await startShell(join(root, 'dist'), { locale: 'en', state: () => ({ pinned: true, expanded }), run: async action => { if (action === 'expand') expanded = !expanded; },
    preferences: async () => ({ language: 'en', animations: false, splash: false, closeAction: 'hide', shortcut: 'Alt+Space', launchAtLogin: false, showInBar: true, onboarded: true }) });
  heartbeat = setInterval(hello, 250);
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 520, height: 480 }, colorScheme: 'dark' });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(shell.url);
  await page.locator('.browser-tab').last().waitFor();
  await page.locator('#loading[data-off=true]').waitFor({ state: 'attached' });
  const panel = number => page.locator(`#panel-tab-${number}`);
  const tab = number => page.locator(`#tab-tab-${number}`);
  await page.locator('#panel-tab-0[aria-busy=false] iframe[src]').waitFor();
  await page.setViewportSize({ width: 320, height: 480 });
  await page.evaluate(() => { document.getElementById('tab-strip').scrollLeft = 0; });
  const bar = await page.evaluate(() => {
    const ids = ['tab-picker', 'updates-open', 'conversation-actions', 'history', 'expand', 'hide'];
    return {
      overflow: document.getElementById('titlebar').scrollWidth - document.getElementById('titlebar').clientWidth,
      unreachable: ids.filter(id => {
        const control = document.getElementById(id);
        const { x, y, width, height } = control.getBoundingClientRect();
        return !control.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
    };
  });
  assert.deepEqual(bar, { overflow: 0, unreachable: [] }, 'The 320px title bar fits and all actions can be clicked with overflowing tabs');
  assert.deepEqual(await page.evaluate(() => ({
    scheme: getComputedStyle(document.documentElement).colorScheme,
    background: getComputedStyle(document.querySelector('#vibes')).backgroundColor,
    hover: document.documentElement.style.getPropertyValue('--vscode-toolbar-hoverBackground'),
    actions: document.querySelector('#conversation-actions use').getAttribute('href'),
  })), { scheme: 'light', background: 'rgb(248, 245, 240)', hover: 'rgba(40, 50, 60, 0.6)', actions: 'icons.svg#ellipsis' });
  await page.locator('#tab-picker summary').click();
  await page.locator('#tab-picker[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#tab-picker:not([open])').waitFor();
  await page.locator('#expand').click();
  await page.locator('body[data-expanded=false]:not([data-resizing])').waitFor();
  assert.equal(await page.locator('#tab-picker summary').isHidden(), true);
  assert.equal(await page.locator('#tab-strip').isHidden(), true);
  assert.deepEqual(await page.evaluate(() => {
    const bar = document.querySelector('#vibes');
    const { top, bottom } = document.getElementById('expand').getBoundingClientRect();
    return { height: bar.offsetHeight, overflow: bar.scrollWidth - bar.clientWidth, buttonFits: top >= 0 && bottom <= bar.offsetHeight };
  }), { height: 44, overflow: 0, buttonFits: true });
  await page.locator('#expand').click();
  await page.locator('body[data-expanded=true]:not([data-resizing])').waitFor();
  await page.setViewportSize({ width: 520, height: 480 });
  console.log('PASS: 320px title bar keeps controls reachable in expanded and compact modes; light host overrides a dark system');
  assert.equal(await panel(1).getAttribute('aria-busy'), 'true');
  await tab(1).focus(); await tab(1).press('Enter');
  await panel(1).getByText('Loading tab…').waitFor();
  assert.equal(await page.locator('#tab-status').textContent(), 'Loading tab…');
  assert.equal(await panel(1).locator('.tab-overlay').evaluate(node => getComputedStyle(node).cursor), 'wait');
  await page.evaluate(() => window.vibesSplash());
  await page.locator('#loading[data-splash-only]').waitFor();
  assert.equal(await page.locator('#loading-recovery').isHidden(), true);
  await page.locator('#loading[data-off=true]').waitFor({ state: 'attached' });
  assert.equal(await panel(1).getAttribute('aria-busy'), 'true');
  assert.ok(delayedRequest);
  delayedTab = undefined; publishDocument('tab-1', delayedRequest);
  await page.locator('#panel-tab-1[aria-busy=false]').waitFor();
  assert.equal(await tab(1).evaluate(node => node === document.activeElement), true);
  await tab(2).focus(); await tab(2).press('Enter');
  await panel(2).getByRole('alert').waitFor();
  assert.equal(await panel(2).getByRole('alert').textContent(), 'Arara Code could not complete the action. Try again.');
  assert.equal(await panel(2).locator('.tab-overlay').evaluate(node => getComputedStyle(node).cursor), 'auto');
  assert.equal(await panel(2).getAttribute('aria-busy'), 'false');
  assert.equal(await tab(2).evaluate(node => node === document.activeElement), true);
  failTab = undefined; await panel(2).getByRole('button', { name: 'Try again' }).click();
  await page.locator('#panel-tab-2[aria-busy=false] iframe[src]').waitFor();
  assert.equal(await tab(2).evaluate(node => node === document.activeElement), true);
  await tab(0).focus(); await tab(0).press('Enter');
  process.stdout.write('PASS: independent tab loading, cursor, recovery and keyboard focus\n');
  const geometry = () => page.evaluate(() => {
    const strip = document.getElementById('tab-strip'), bounds = strip.getBoundingClientRect();
    return { left: bounds.left, right: bounds.right, y: (bounds.top + bounds.bottom) / 2, scroll: strip.scrollLeft, max: strip.scrollWidth - strip.clientWidth,
      tabs: [...document.querySelectorAll('.browser-tab')].map(tab => ({ id: tab.dataset.surface, left: tab.getBoundingClientRect().left, right: tab.getBoundingClientRect().right })) };
  });
  const start = id => page.evaluate(id => { window.dragTransfer = new DataTransfer(); document.querySelector(`[data-surface="${id}"]`).dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.dragTransfer })); }, id);
  const over = (x, y) => page.evaluate(({ x, y }) => document.getElementById('tabs').dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: window.dragTransfer })), { x, y });
  const end = () => page.evaluate(() => document.querySelector('.tab-drag-source')?.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
  const marker = page.locator('.tab-drop-marker');
  let view = await geometry();
  await start(view.tabs[0].id);
  await over(view.tabs[0].left + 4, view.y); assert.equal(await marker.isHidden(), true, 'left side of source is not a move');
  await over(view.tabs[0].right - 4, view.y); assert.equal(await marker.isHidden(), true, 'right side of source is not a move');
  await over(view.tabs[1].right - 4, view.y); assert.equal(await marker.isVisible(), true);
  const line = await marker.boundingBox(); assert.ok(line.x >= view.left && line.x + line.width <= view.right); assert.equal(line.width, 2);
  await over(view.right + 15, view.y); assert.equal(await marker.isHidden(), true, 'marker cannot escape the tab strip');
  const outsideScroll = (await geometry()).scroll; await page.waitForTimeout(200); assert.ok(Math.abs((await geometry()).scroll - outsideScroll) < 1);
  await over(view.tabs[1].right - 4, view.y); assert.equal(await marker.isVisible(), true);
  await page.evaluate(() => document.getElementById('tabs').dispatchEvent(new DragEvent('dragleave', { bubbles: true, relatedTarget: document.body })));
  assert.equal(await marker.isHidden(), true);
  await end(); assert.equal(reorders.length, 0);
  await page.evaluate(() => { document.getElementById('tab-strip').scrollLeft = 0; });
  view = await geometry();
  await start(view.tabs[0].id);
  await over(view.left + (view.right - view.left) * .9, view.y);
  await page.waitForTimeout(500);
  const rightPosition = (await geometry()).scroll;
  assert.ok(rightPosition >= 90 && rightPosition <= 145, `right edge scroll must be continuous at medium speed: ${rightPosition}`);
  await over((view.left + view.right) / 2, view.y); await page.waitForTimeout(60);
  const centered = (await geometry()).scroll; await page.waitForTimeout(250);
  assert.ok(Math.abs((await geometry()).scroll - centered) < 1, 'scroll stops in the center and hello does not pull the selected tab into view');
  await over(view.left + (view.right - view.left) * .1, view.y); await page.waitForTimeout(250);
  const leftPosition = (await geometry()).scroll;
  assert.ok(leftPosition < centered - 35 && leftPosition > centered - 85, 'left edge scrolls back at the same speed');
  await over(view.right + 10, view.y); const stopped = (await geometry()).scroll;
  await page.waitForTimeout(200); assert.ok(Math.abs((await geometry()).scroll - stopped) < 1);
  await page.evaluate(({ x, y }) => document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: window.dragTransfer })), { x: view.right + 10, y: view.y });
  assert.equal(reorders.length, 0, 'dropping outside never reorders'); assert.equal(await marker.isHidden(), true);
  await page.evaluate(() => { document.getElementById('tab-strip').scrollLeft = 0; });
  view = await geometry();
  await start(view.tabs[0].id); await over(view.tabs[1].right - 4, view.y);
  await page.evaluate(({ x, y }) => document.getElementById('tabs').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: window.dragTransfer })), { x: view.tabs[1].right - 4, y: view.y });
  await page.waitForFunction(() => document.querySelector('.browser-tab')?.dataset.surface === 'tab-1');
  assert.equal(reorders.length, 1); assert.deepEqual(reorders[0].slice(0, 3), ['tab-1', 'tab-0', 'tab-2']);
  assert.equal(await marker.isHidden(), true);
  await page.evaluate(() => { document.getElementById('tab-strip').scrollLeft = 0; });
  view = await geometry();
  await page.mouse.move((view.tabs[0].left + view.tabs[0].right) / 2, view.y);
  await page.mouse.down(); await page.mouse.move(view.tabs[0].right + 15, view.y, { steps: 6 });
  await page.mouse.move(view.right - 12, view.y, { steps: 8 });
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.tab-drag-source').count(), 1, 'the real mouse gesture starts the original drag handler');
  const nativePosition = (await geometry()).scroll;
  assert.ok(nativePosition >= 90 && nativePosition <= 145, `real mouse drag uses the same medium speed: ${nativePosition}`);
  await page.mouse.move((view.left + view.right) / 2, view.y, { steps: 8 }); await page.waitForTimeout(60);
  const nativeCentered = (await geometry()).scroll; await page.waitForTimeout(200);
  assert.ok(Math.abs((await geometry()).scroll - nativeCentered) < 1, 'real mouse stops scrolling in the center');
  await page.mouse.move(view.right - 12, view.y, { steps: 8 }); await page.waitForTimeout(250);
  assert.ok((await geometry()).scroll > nativeCentered + 35);
  await page.mouse.move(view.right + 20, view.y, { steps: 4 }); await page.waitForTimeout(60);
  assert.equal(await marker.isHidden(), true);
  const nativeOutside = (await geometry()).scroll; await page.waitForTimeout(200);
  assert.ok(Math.abs((await geometry()).scroll - nativeOutside) < 1, 'real mouse stops scrolling outside');
  await page.mouse.move(view.right - 12, view.y, { steps: 4 }); await page.waitForTimeout(250);
  await page.keyboard.press('Escape'); await page.mouse.up();
  assert.equal(await marker.isHidden(), true); assert.equal(await page.locator('.tab-drag-preview').count(), 0);
  const cancelled = (await geometry()).scroll; await page.waitForTimeout(200); const afterCancel = (await geometry()).scroll; assert.ok(Math.abs(afterCancel - cancelled) < 1, `Escape must stop scrolling: ${cancelled} to ${afterCancel}, selection ${await page.locator('[aria-selected=true]').getAttribute('id')}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: original shell in Chromium, own-position and outside markers hidden, clipped 2px destination, continuous 20% edge scrolling, center/outside/Escape stop, real mouse drag, hello stability and valid reorder');

  const checks = [];
  const check = async (name, run) => {
    try { await run(); } catch (error) { checks.push(new Error(name, { cause: error })); }
  };
  const active = () => page.evaluate(() => document.activeElement?.id);
  const selectedTab = page.locator('[role=tab][aria-selected=true]');
  await check('Tab list and active panel expose the right accessibility roles', async () => {
    const tree = await page.getByRole('tablist').ariaSnapshot();
    assert.equal((tree.match(/- tab /g) || []).length, tabs.length);
    assert.doesNotMatch(tree, /button "Close /);
    const panel = page.getByRole('tabpanel');
    assert.equal(await panel.count(), 1);
    const controlledPanel = await selectedTab.getAttribute('aria-controls');
    assert.ok(controlledPanel, 'the selected tab must identify its panel');
    assert.equal(controlledPanel, await panel.getAttribute('id'), 'the selected tab must control the visible panel');
    assert.equal(await panel.getAttribute('aria-labelledby'), await selectedTab.getAttribute('id'));
    assert.equal(await panel.locator('iframe#chat').count(), 1);
  });
  await check('The focused tab survives a catalogue update and arrow keys move focus before activation', async () => {
    const initial = await selectedTab.getAttribute('id');
    await selectedTab.focus();
    const updating = tabs.find(tab => `tab-${tab.id}` === initial);
    updating.running = true; hello();
    await page.waitForFunction(id => document.getElementById(id)?.parentElement.querySelector('.tab-close').disabled, initial, { timeout: 2500 });
    assert.equal(await active(), initial);
    updating.running = false; hello();
    await page.keyboard.press('End');
    const last = `tab-${tabs.at(-1).id}`;
    assert.equal(await active(), last);
    assert.equal(await selectedTab.getAttribute('id'), initial);
    await page.keyboard.press('Enter');
    assert.equal(await selectedTab.getAttribute('id'), last);
    const close = page.locator('.browser-tab').last().getByRole('button');
    await close.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(id => !document.getElementById(id), last);
    const fallback = `tab-${tabs.at(-1).id}`;
    assert.equal(await selectedTab.getAttribute('id'), fallback);
    assert.equal(await active(), fallback);
  });
  await check('Delete and the app shortcut return focus to the neighboring tab', async () => {
    const previous = await selectedTab.getAttribute('id');
    await selectedTab.focus();
    await page.keyboard.press('Delete');
    await page.waitForFunction(id => !document.getElementById(id), previous);
    const next = await selectedTab.getAttribute('id');
    assert.equal(await active(), next);
    await page.frameLocator('#chat').getByRole('textbox', { name: 'Drag fixture' }).focus();
    assert.equal(await active(), 'chat');
    await page.evaluate(() => window.vibesCloseActiveTab());
    await page.waitForFunction(id => !document.getElementById(id), next);
    assert.equal(await active(), await selectedTab.getAttribute('id'));
  });
  await check('History moves focus into its list and Escape returns to the trigger', async () => {
    const trigger = page.locator('#history');
    await trigger.click();
    const panel = page.getByRole('region', { name: 'History' });
    await panel.waitFor({ timeout: 2500 });
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(await active(), 'history-new');
    assert.equal(await panel.getByRole('listitem').count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(await active(), 'history');
    await trigger.click();
    await panel.getByRole('button', { name: 'Saved conversation' }).click();
    const failure = page.getByRole('tabpanel').getByRole('alert');
    await failure.waitFor({ timeout: 2500 });
    assert.equal(await failure.textContent(), 'Original host message');
    assert.equal(await active(), 'history');
  });
  await page.keyboard.press('Escape');
  for (const [picker, first] of [['tab-picker', 'Browser'], ['conversation-actions', 'Send when limits reset']]) {
    await check(`${picker} uses ordinary buttons and returns focus to its disclosure`, async () => {
      const block = page.locator(`#${picker}`);
      const summary = block.locator('summary');
      await summary.focus();
      await page.keyboard.press('Enter');
      const button = block.getByRole('button', { name: first, exact: true });
      assert.equal(await button.count(), 1);
      await page.waitForFunction(id => document.getElementById(id).querySelector('button') === document.activeElement, picker, { timeout: 2500 });
      await page.keyboard.press('Escape');
      assert.equal(await block.getAttribute('open'), null);
      assert.equal(await summary.evaluate(node => node === document.activeElement), true);
    });
    await page.keyboard.press('Escape');
  }
  if (checks.length) {
    for (const error of checks) console.error(error);
    throw new Error(`${checks.length} shell accessibility checks failed`);
  }
  console.log('PASS: tab list and panels, stable focus and keyboard tab closing, history and both disclosures');
  theme = { '--vscode-editor-background': 'rgb(invalid)', '--vscode-toolbar-hoverBackground': 'red; background: url(example)' };
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-color-scheme'));
  assert.deepEqual(await page.evaluate(() => ({
    scheme: matchMedia('(prefers-color-scheme: dark)').matches,
    background: getComputedStyle(document.querySelector('#vibes')).backgroundColor,
    hover: document.documentElement.style.getPropertyValue('--vscode-toolbar-hoverBackground'),
  })), { scheme: true, background: 'rgb(27, 29, 33)', hover: '' });
  console.log('PASS: changed host metadata removes stale colors and falls back to the system scheme for invalid colors');
} finally {
  clearInterval(heartbeat); await browser?.close(); shell?.close(); for (const response of streams) response.end(); host.closeAllConnections(); await new Promise(resolve => host.close(resolve)); await rm(scratch, { recursive: true, force: true });
}
