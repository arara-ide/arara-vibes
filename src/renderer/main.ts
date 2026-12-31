import { ActionError, actionErrorMessage, requestAction } from './action';
import type { ShellBridge } from '../transport';
import type { UpdatesState } from '../main/updates';
import { renderUpdates, updatesCurrent } from './updates';
import { Loading } from './loading';
import { t, setLocale } from '../i18n';
import { chatDocument } from './document';
import type { HostInfo } from '../host/connection';
import { conversationRead, tabLabel, initialSurface, needsSelection, moveTab, tabAfterClose, tabNavigationIndex, type Surface } from './tabs';
import { insideDragViewport, tabDropDestination, tabDragVelocity, tabDragScroll, type DragPoint } from './tabDrag';
import { ScreenSwitcher, visibleScreen, type Screen } from './screens';
import { colorScheme, editorBackground, themeColors } from './theme';
import { icon } from './icons';

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const motionDuration = () => document.documentElement.dataset.motion === 'off' ? 0 : parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-base')) || 0;
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
const tabLoadingText = 'Loading tab…';
const autofocus: Partial<Record<Screen, string>> = { recover: 'retry', onboarding: 'onboarding-continue', update: 'update-title' };
const screens = new ScreenSwitcher(({ target, shown }) => {
  const root = document.documentElement;
  root.dataset.screenTarget = target; root.dataset.screen = shown ?? '';
  if (shown === 'chat') queueMicrotask(markConversationRead);
  const focus = shown && autofocus[shown];
  if (focus && !element(shown).contains(document.activeElement)) element(focus).focus();
}, motionDuration);
const presentScreen = () => screens.show(visibleScreen({ loading: element('loading').dataset.off !== 'true', update: !element('update').hidden, onboarding: !element('onboarding').hidden, recover: !element('recover').hidden, signin: !element('signin').hidden }));
new MutationObserver(presentScreen).observe(element('stage'), { subtree: true, attributes: true, attributeFilter: ['hidden', 'data-off'] });
presentScreen();
interface TabRequest { id: string; message: Record<string, unknown> }
interface View {
  id: string; panel: HTMLElement; frame: HTMLIFrameElement; overlay: HTMLElement; status: HTMLElement; retry: HTMLButtonElement; loading: Loading;
  request?: TabRequest; restoreFocus: boolean; token: string; epoch: number; ready: boolean; pending: unknown[]; state?: unknown;
}
const views = new Map<string, View>();
let surfaces: Surface[] = [];
let hosts: HostInfo[] = [];
let selected = '';
let activeHost: HostInfo | undefined;
let appliedTheme: Record<string, string> | undefined;
let appliedThemeColors: string[] = [];
let connected = false;
let discovering = false;
let hostRequested = false;
let glass = false;
document.documentElement.dataset.mac = String(/Mac/.test(navigator.platform));
let requested: { id: string; preserveFocus: boolean } | undefined;
const seenTabs = new Set<string>();
let dragged: string | undefined;
let dragPreview: HTMLElement | undefined;
let dragPoint: DragPoint | undefined;
let dragFrame = 0;
let dragAt = 0;
let dragScroll: number | undefined;
let revealedSelection = '';
const dropMarker = document.createElement('div'); dropMarker.className = 'tab-drop-marker'; dropMarker.hidden = true; dropMarker.setAttribute('aria-hidden', 'true'); document.body.append(dropMarker);

function endDrag() {
  stopDragFeedback(); dragged = undefined; dragPreview?.remove(); dragPreview = undefined;
  element('tab-strip').style.overflowX = '';
  document.querySelector('.tab-drag-source')?.classList.remove('tab-drag-source');
  renderTabs();
}

function stopDragFeedback() {
  cancelAnimationFrame(dragFrame); dragFrame = 0; dragAt = 0; dragScroll = undefined; dragPoint = undefined; dropMarker.hidden = true;
}

function dragGeometry() {
  const strip = element('tab-strip').getBoundingClientRect();
  const tabs = [...element('tabs').querySelectorAll<HTMLElement>('.browser-tab')].map(tab => ({ id: tab.dataset.surface!, ...tab.getBoundingClientRect().toJSON() })) as { id: string; left: number; right: number; top: number; bottom: number }[];
  const bounds = element('tabs').getBoundingClientRect();
  return { tabs, viewport: { left: Math.max(strip.left, bounds.left), right: Math.min(strip.right, bounds.right), top: Math.max(strip.top, bounds.top), bottom: Math.min(strip.bottom, bounds.bottom) } };
}

function updateDragFeedback() {
  if (!dragged || !dragPoint) { dropMarker.hidden = true; return; }
  const { tabs, viewport } = dragGeometry();
  const target = tabDropDestination(tabs, dragged, dragPoint, viewport);
  dropMarker.hidden = !target;
  if (!target) return;
  const width = parseFloat(getComputedStyle(dropMarker).width);
  dropMarker.style.left = `${Math.max(viewport.left, Math.min(viewport.right - width, target.left - width / 2))}px`;
  dropMarker.style.top = `${target.top}px`; dropMarker.style.height = `${target.bottom - target.top}px`;
}

function scrollDraggedTabs(now: number) {
  dragFrame = 0;
  if (!dragged || !dragPoint) return;
  const strip = element('tab-strip');
  const { viewport } = dragGeometry();
  const maxScroll = strip.scrollWidth - strip.clientWidth;
  const position = dragScroll ?? strip.scrollLeft;
  const velocity = tabDragVelocity(dragPoint, viewport, position, maxScroll);
  if (!velocity) { dragScroll = undefined; dragAt = 0; updateDragFeedback(); return; }
  dragScroll = tabDragScroll(position, velocity, dragAt ? now - dragAt : 0, maxScroll);
  strip.scrollTo({ left: dragScroll, behavior: 'instant' }); dragAt = now;
  updateDragFeedback(); dragFrame = requestAnimationFrame(scrollDraggedTabs);
}

async function reorder(id: string, before?: string) {
  const next = moveTab(surfaces, id, before);
  if (next.every((surface, index) => surface.id === surfaces[index]?.id)) return;
  await send({ type: 'reorderTabs', order: next.map(surface => surface.id) });
  surfaces = next; renderTabs();
}

async function action(action: string, extra: Record<string, unknown> = {}): Promise<unknown> {
  return requestAction({ action, ...extra }, (window as Window & { araraVibes?: ShellBridge }).araraVibes);
}
const send = (message: Record<string, unknown>) => action('message', { message });
function localize(locale: string) {
  setLocale(locale); document.documentElement.lang = locale;
  document.querySelectorAll<HTMLElement>('[data-text]').forEach(node => { node.textContent = t(node.dataset.text!); });
  document.querySelectorAll<HTMLElement>('[data-label]').forEach(node => { node.title = t(node.dataset.label!); node.setAttribute('aria-label', t(node.dataset.label!)); });
  announceTabLoading();
}
function feedback(text = '', error = false) {
  const node = element('feedback'); node.textContent = text; node.hidden = !text; node.dataset.error = String(error);
}
function preserveFocus(container: HTMLElement, render: () => void, fallback?: () => HTMLElement | null) {
  const focused = container.contains(document.activeElement) ? document.activeElement?.id : undefined;
  render();
  if (!focused || document.activeElement?.id === focused) return;
  const replacement = document.getElementById(focused);
  (replacement?.matches(':enabled:not([hidden])') ? replacement : fallback?.())?.focus({ preventScroll: true });
}
const loadingIndicator = new Loading(loading => { element('loading').dataset.off = String(!loading); }, () => recover());
function busy(loading: boolean) {
  const splash = element('loading');
  if (loading) delete splash.dataset.splashOnly;
  if (splash.dataset.splashOnly === 'true') return;
  loadingIndicator.set(loading && !!element('update').hidden);
}
function reset() {
  for (const id of views.keys()) removeView(id);
  surfaces = []; revealedSelection = '';
  if (dragged) endDrag();
  element<HTMLButtonElement>('history').disabled = true;
  closeHistory();
  element('conversation-actions').hidden = true;
  closePicker('conversation-actions');
  closePicker('tab-picker');
  connected = false; selected = ''; busy(false);
  announceTabLoading();
  element('signin').hidden = true; element('tab-bar').hidden = true;
}
function applyHostTheme(theme: HostInfo['theme']) {
  if (appliedTheme && Object.keys(appliedTheme).length === Object.keys(theme).length
    && Object.entries(appliedTheme).every(([key, value]) => theme[key] === value)) return;
  appliedTheme = theme;
  const root = document.documentElement;
  for (const key of appliedThemeColors) root.style.removeProperty(key);
  const colors = themeColors(theme, color => CSS.supports('color', color));
  appliedThemeColors = colors.map(([key, color]) => { root.style.setProperty(key, color); return key; });
  const background = colors.find(([key]) => key === editorBackground)?.[1];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const sample = background ? canvas.getContext('2d') : null;
  if (sample && background) {
    sample.fillStyle = background;
    sample.fillRect(0, 0, 1, 1);
  }
  const scheme = colorScheme(sample?.getImageData(0, 0, 1, 1).data);
  if (scheme) root.dataset.colorScheme = scheme; else delete root.dataset.colorScheme;
}
async function connect(id: string) {
  reset(); element('recover').hidden = true; activeHost = hosts.find(host => host.id === id);
  const host = activeHost;
  if (!host?.allowed) return;
  feedback(); busy(true); localize(host.locale);
  applyHostTheme(host.theme);
  await action('connect', { id });
  if (activeHost !== host || !element('recover').hidden) return;
  connected = true;
  if (host.signedIn === false) { busy(false); element('signin').hidden = false; }
}
let startedAt = 0;
let onboarded = false;
const recoveryDetails = document.createElement('p');
recoveryDetails.id = 'recovery-details';
function recover(error?: ActionError) {
  reset(); feedback(); loadingIndicator.dispose();
  const splash = element('loading');
  delete splash.dataset.splashOnly; splash.dataset.off = 'true';
  recoveryDetails.textContent = error && error.code !== 'HOST_START_FAILED' ? actionErrorMessage(error.code) : '';
  const retry = element('retry');
  if (recoveryDetails.textContent) {
    retry.before(recoveryDetails); retry.setAttribute('aria-describedby', recoveryDetails.id);
  } else {
    recoveryDetails.remove(); retry.removeAttribute('aria-describedby');
  }
  element('recover').hidden = false;
}
interface VibesPreferences { language: string; animations: boolean; splash: boolean; closeAction: string; shortcut: string; launchAtLogin: boolean; showInBar: boolean; onboarded: boolean }
let currentPreferences: VibesPreferences | undefined;
function applyPreferences(next: VibesPreferences) {
  const languageChanged = currentPreferences && currentPreferences.language !== next.language;
  currentPreferences = next;
  document.documentElement.dataset.motion = next.animations ? 'on' : 'off';
  if (languageChanged) location.reload();
}
async function onboarding() {
  const preferences = await action('preferences') as VibesPreferences;
  applyPreferences(preferences);
  if (preferences.onboarded) return;
  const screen = element('onboarding');
  const bar = /Mac/.test(navigator.platform) ? 'Show in the menu bar' : /Win/.test(navigator.platform) ? 'Show in the taskbar' : 'Show in the top bar';
  element('onboarding-bar-label').textContent = t(bar);
  element<HTMLInputElement>('onboarding-login').checked = true; element<HTMLInputElement>('onboarding-bar').checked = preferences.showInBar;
  element('loading').dataset.off = 'true'; screen.hidden = false;
  const button = element<HTMLButtonElement>('onboarding-continue');
  await new Promise<void>(done => {
    button.onclick = async () => {
      button.disabled = true; button.setAttribute('aria-busy', 'true');
      try {
        applyPreferences(await action('preferences', { preferences: { launchAtLogin: element<HTMLInputElement>('onboarding-login').checked, showInBar: element<HTMLInputElement>('onboarding-bar').checked, onboarded: true } }) as VibesPreferences);
        feedback(); screen.hidden = true; element('loading').dataset.off = 'false'; done();
      } catch (error) { feedback(error instanceof ActionError ? error.message : actionErrorMessage(), true); }
      finally { button.disabled = false; button.removeAttribute('aria-busy'); }
    };
  });
}
async function discover() {
  if (!onboarded) return;
  if (!element('recover').hidden) return;
  if (discovering) return;
  discovering = true;
  try {
    hosts = await action('discover') as HostInfo[];
    if (connected && activeHost) {
      const current = hosts.find(host => host.id === activeHost!.id);
      if (current?.allowed) applyHostTheme(current.theme);
      if (current?.signedIn && !element('signin').hidden) {
        activeHost = current; element('signin').hidden = true; element('tab-bar').hidden = false;
        const first = initialSurface(surfaces, selected || localStorage.getItem('vibes.surface'))?.id;
        for (const surface of surfaces) loadSurface(surface.id);
        if (first) activate(first);
      }
      if (current?.signedIn === false && element('signin').hidden) {
        activeHost = current;
        for (const view of views.values()) {
          showView(view, false); finishTabLoad(view); view.ready = false; view.token = ''; view.frame.removeAttribute('src');
        }
        closeHistory();
        element('signin').hidden = false; element('tab-bar').hidden = true;
      }
      return;
    }
    const host = hosts.find(item => item.allowed && item.background);
    if (host) await connect(host.id);
    else if (!hostRequested) { hostRequested = true; busy(true); startedAt = Date.now(); await action('startHost'); }
    else if (Date.now() - startedAt > 45000) recover();
  } finally { discovering = false; }
}
function markConversationRead() {
  const view = views.get(selected);
  const visible = document.documentElement.dataset.screen === 'chat' && !document.hidden && document.hasFocus();
  const message = conversationRead(surfaces.find(item => item.id === selected), visible,
    !!view?.ready && !view.request && !view.frame.hidden && !!view.overlay.hidden);
  if (message) void send(message).catch(() => {});
}
addEventListener('focus', markConversationRead);
document.addEventListener('visibilitychange', markConversationRead);

function showView(view: View, visible: boolean) {
  view.panel.hidden = view.frame.hidden = !visible;
  view.frame.id = visible ? 'chat' : '';
}
function announceTabLoading() {
  const status = element('tab-status');
  const message = views.get(selected)?.panel.getAttribute('aria-busy') === 'true' ? t(tabLoadingText) : '';
  if (status.textContent !== message) status.textContent = message;
}

function showTabLoading(view: View, loading: boolean) {
  view.panel.setAttribute('aria-busy', String(loading));
  view.overlay.hidden = !loading;
  if (!loading && view.id === selected) queueMicrotask(markConversationRead);
  view.overlay.toggleAttribute('data-loading', loading);
  view.status.textContent = loading ? t(tabLoadingText) : '';
  if (loading) view.status.dataset.text = tabLoadingText; else delete view.status.dataset.text;
  view.status.removeAttribute('role');
  view.retry.hidden = true;
  view.retry.onclick = null;
  announceTabLoading();
}

function finishTabLoad(view: View) {
  view.request = undefined;
  view.loading.set(false);
}

function failTabLoad(view: View, message: string) {
  const retry = view.request?.message ?? { type: 'open', surface: view.id };
  finishTabLoad(view);
  view.overlay.hidden = false;
  view.status.setAttribute('role', 'alert'); view.status.textContent = message;
  view.retry.hidden = false;
  view.retry.onclick = () => {
    if (document.activeElement === view.retry) tabButton(view.id)?.focus({ preventScroll: true });
    requestTab(view, retry);
  };
}

function requestTab(view: View, message: Record<string, unknown>) {
  const request = { id: crypto.randomUUID(), message };
  view.request = request;
  view.loading.set(true);
  void send({ ...message, requestId: request.id }).catch(error => {
    if (view.request === request) failTabLoad(view, error instanceof ActionError ? error.message : actionErrorMessage());
  });
}

function activate(id: string) {
  const surface = surfaces.find(surface => surface.id === id);
  if (!surface) return;
  const changed = id !== selected;
  const closingFocusedView = changed && closingTabs.has(selected) && document.activeElement === views.get(selected)?.frame;
  selected = id; localStorage.setItem('vibes.surface', id);
  for (const [key, view] of views) showView(view, key === id);
  if (changed) {
    closeHistory();
    closePicker('conversation-actions');
  }
  element<HTMLButtonElement>('history').disabled = surface.kind !== 'ai';
  updateConversationActions();
  busy(false); announceTabLoading(); renderTabs();
  markConversationRead();
  if (closingFocusedView) tabButton(id)?.focus();
}
function loadSurface(id: string) {
  if (!views.has(id)) {
    const panel = document.createElement('section');
    panel.className = 'surface-panel'; panel.role = 'tabpanel'; panel.hidden = true;
    panel.id = tabPanelId(id);
    panel.setAttribute('aria-labelledby', tabButtonId(id));
    const frame = document.createElement('iframe');
    frame.className = 'surface-frame'; frame.title = tabLabel(surfaces.find(surface => surface.id === id)!);
    frame.setAttribute('sandbox', 'allow-scripts allow-downloads'); frame.hidden = true;
    const overlay = document.createElement('div'); overlay.className = 'tab-overlay'; overlay.hidden = true;
    const status = document.createElement('p');
    const retry = document.createElement('button'); retry.className = 'primary'; retry.hidden = true; retry.dataset.text = 'Try again'; retry.textContent = t('Try again');
    overlay.append(status, retry); panel.append(frame, overlay); element('surfaces').append(panel);
    const view: View = { id, panel, frame, overlay, status, retry, token: '', epoch: 0, restoreFocus: false, ready: false, pending: [],
      loading: new Loading(loading => showTabLoading(view, loading), () => failTabLoad(view, t('The conversation did not load. Try again.')), 0) };
    views.set(id, view);
  }
  requestTab(views.get(id)!, { type: 'open', surface: id });
}

function updateConversationActions() {
  const surface = surfaces.find(surface => surface.id === selected);
  element('conversation-actions').hidden = !surface?.actions?.includes('scheduleQueue');
  refreshScheduleQueue();
}
const closingTabs = new Set<string>();
const tabButtonId = (id: string) => `tab-${encodeURIComponent(id)}`;
const tabPanelId = (id: string) => `panel-${encodeURIComponent(id)}`;
const tabButton = (id: string) => document.getElementById(tabButtonId(id));
let drawnTabs = '';
async function closeTab(id: string) {
  const surface = surfaces.find(surface => surface.id === id);
  if (!surface || closingTabs.has(id) || surfaces.length - closingTabs.size <= 1 || surface.running) return;
  const neighbor = tabAfterClose(surfaces, id)?.id ?? null;
  closingTabs.add(id);
  try {
    await send({ type: 'close', surface: id }); await send({ type: 'removeTab', surface: id });
    tabButton(id)?.parentElement?.classList.add('closing'); await pause(160); seenTabs.delete(id);
    surfaces = surfaces.filter(surface => surface.id !== id);
    if (selected === id) {
      const next = initialSurface(surfaces, neighbor);
      if (next) activate(next.id);
      else { selected = ''; element<HTMLDetailsElement>('tab-picker').open = true; busy(false); }
    }
    removeView(id);
    renderTabs();
  } finally {
    closingTabs.delete(id);
  }
}
function removeView(id: string) {
  const view = views.get(id);
  if (!view) return;
  view.request = undefined; view.loading.dispose(); view.panel.remove(); views.delete(id);
}
function setTabStop(id: string) {
  element('tabs').querySelectorAll<HTMLElement>('[role="tab"]').forEach(tab => { tab.tabIndex = tab.id === id ? 0 : -1; });
}
element('tabs').addEventListener('focusout', event => {
  if (!(event.relatedTarget instanceof HTMLElement && event.relatedTarget.matches('#tabs [role="tab"]'))) setTabStop(tabButtonId(selected));
});
function renderTabs() {
  if (dragged) return;
  if (needsSelection(surfaces, selected, !element('signin').hidden)) { activate(initialSurface(surfaces, localStorage.getItem('vibes.surface'))!.id); return; }
  const signature = JSON.stringify([document.documentElement.lang, selected, surfaces.map(surface => [surface.id, tabLabel(surface), !!surface.running])]);
  if (signature === drawnTabs) return;
  drawnTabs = signature;
  element('tab-list').setAttribute('aria-owns', surfaces.map(surface => tabButtonId(surface.id)).join(' '));
  const strip = element('tabs');
  preserveFocus(strip, () => strip.replaceChildren(...surfaces.map((surface, index) => {
    const item = document.createElement('div'); item.className = 'browser-tab'; item.onclick = event => { if (!(event.target as Element).closest('button')) activate(surface.id); }; item.dataset.active = String(surface.id === selected); if (!seenTabs.has(surface.id)) { seenTabs.add(surface.id); item.classList.add('entering'); }
    item.dataset.surface = surface.id; item.draggable = surfaces.length > 1;
    item.ondragstart = event => {
      if (surfaces.length < 2 || !event.dataTransfer || (event.target as Element).closest('.tab-close')) { event.preventDefault(); return; }
      dragged = surface.id; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', surface.id);
      element('tab-strip').style.overflowX = 'hidden';
      dragPreview = item.cloneNode(true) as HTMLElement; dragPreview.classList.add('tab-drag-preview'); dragPreview.classList.remove('entering'); document.body.append(dragPreview);
      dragPreview.inert = true; dragPreview.setAttribute('aria-hidden', 'true');
      dragPreview.querySelectorAll('[id]').forEach(child => child.removeAttribute('id'));
      event.dataTransfer.setDragImage(dragPreview, event.offsetX, event.offsetY);
      requestAnimationFrame(() => { if (dragged === surface.id) item.classList.add('tab-drag-source'); });
    };
    item.ondragend = endDrag;
    const button = document.createElement('button'); button.type = 'button'; button.className = 'tab-title'; button.role = 'tab'; button.id = tabButtonId(surface.id);
    button.setAttribute('aria-controls', tabPanelId(surface.id));
    button.setAttribute('aria-selected', String(surface.id === selected)); button.tabIndex = surface.id === selected ? 0 : -1;
    button.textContent = tabLabel(surface); button.title = button.textContent; button.onclick = () => activate(surface.id); button.onfocus = () => setTabStop(button.id);
    button.onkeydown = event => {
      if (event.altKey && event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key) && surfaces.length > 1) {
        event.preventDefault(); const target = event.key === 'ArrowLeft' ? surfaces[Math.max(0, index - 1)]?.id : surfaces[index + 2]?.id;
        void reorder(surface.id, target).catch(fail); return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'Delete') { event.preventDefault(); void closeTab(surface.id).catch(fail); return; }
      const next = tabNavigationIndex(event.key, index, surfaces.length);
      if (next >= 0) { event.preventDefault(); tabButton(surfaces[next].id)?.focus(); }
    };
    const close = document.createElement('button'); close.id = `close-${button.id}`; close.className = 'icon-btn tab-close'; close.append(icon('close'));
    close.title = t('Close tab'); close.setAttribute('aria-label', t('Close {0}', tabLabel(surface))); close.disabled = !!surface.running;
    close.hidden = surfaces.length <= 1; close.onclick = () => { void closeTab(surface.id).catch(fail); };
    item.append(button, close); return item;
  })), () => tabButton(selected));
  if (selected !== revealedSelection) {
    element('tabs').querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    revealedSelection = selected;
  }
}
function dragOver(event: DragEvent) {
  if (!dragged || surfaces.length < 2) return;
  dragPoint = { x: event.clientX, y: event.clientY };
  if (!insideDragViewport(dragPoint, dragGeometry().viewport)) { stopDragFeedback(); return; }
  event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  updateDragFeedback();
  if (!dragFrame) dragFrame = requestAnimationFrame(scrollDraggedTabs);
}
document.addEventListener('dragenter', dragOver);
document.addEventListener('dragover', dragOver);
document.addEventListener('dragleave', event => {
  if (!dragged) return;
  if (!insideDragViewport({ x: event.clientX, y: event.clientY }, dragGeometry().viewport)
    || event.relatedTarget instanceof Node && !element('tab-strip').contains(event.relatedTarget)) stopDragFeedback();
});
addEventListener('blur', stopDragFeedback);
addEventListener('resize', stopDragFeedback);
document.addEventListener('drop', event => {
  if (!dragged) return;
  event.preventDefault(); const id = dragged;
  const { tabs, viewport } = dragGeometry();
  const target = tabDropDestination(tabs, id, { x: event.clientX, y: event.clientY }, viewport);
  endDrag(); if (target) void reorder(id, target.before).catch(fail);
});
function optionIcon(entry: { id: string; icon?: string }) {
  if (entry.id === 'browser' || entry.id === 'sharing' || entry.id === 'settings') { const svg = icon(entry.id === 'browser' ? 'globe' : entry.id === 'sharing' ? 'sign-in' : 'gear'); svg.classList.add('option-icon'); return svg; }
  const glyph = document.createElement('span'); glyph.className = 'option-icon platform-glyph'; glyph.setAttribute('aria-hidden', 'true');
  if (entry.icon?.startsWith('data:image/svg+xml') && !/["'()\\\s]/.test(entry.icon)) glyph.style.setProperty('--glyph', `url("${entry.icon}")`); return glyph;
}
function renderOptions(platforms: { id: string; label: string; icon?: string }[]) {
  const entries = [...platforms, { id: 'browser', label: t('Browser') }, { id: 'sharing', label: t('Invite to share limits') }, { id: 'settings', label: t('Settings') }];
  const options = element('platform-options');
  preserveFocus(options, () => options.replaceChildren(...entries.map(entry => {
    const button = document.createElement('button'); button.className = 'model-option'; button.dataset.platform = entry.id; button.id = `platform-${encodeURIComponent(entry.id)}`;
    const label = document.createElement('span'); label.textContent = entry.label; button.append(optionIcon(entry), label);
    button.onclick = async () => {
      button.disabled = true; button.setAttribute('aria-busy', 'true');
      try { await send({ type: 'createTab', platform: entry.id }); closePicker('tab-picker', true); }
      catch (error) { fail(error); } finally { button.disabled = false; button.removeAttribute('aria-busy'); }
    };
    const item = document.createElement('li'); item.append(button); return item;
  })), () => element('tab-picker').querySelector('summary'));
}
let historyRequested = false;
function closeHistory(restoreFocus = false) {
  historyRequested = false;
  const panel = element('history-panel');
  if (panel.hidden) return;
  panel.hidden = true;
  const trigger = element('history');
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger.focus();
}
function showHistory(items: { id: string; title: string; surface: string; hasMessages?: boolean }[]) {
  if (!historyRequested) return;
  historyRequested = false;
  const list = element('conversations');
  list.replaceChildren(...items.filter(item => item.hasMessages !== false).slice(0, 5).map(item => {
    const button = document.createElement('button'); button.className = 'conversation'; button.textContent = item.title;
    button.onclick = () => {
      const view = views.get(item.surface);
      closeHistory(true);
      if (!view) return;
      activate(item.surface);
      requestTab(view, { type: 'conversation', surface: item.surface, id: item.id });
    };
    const row = document.createElement('li'); row.append(button); return row;
  }));
  const empty = list.childElementCount === 0;
  list.hidden = empty; element('history-empty').hidden = !empty;
  element('history-panel').hidden = false;
  element('history').setAttribute('aria-expanded', 'true');
  element('history-new').focus();
}
function receive(event: Record<string, unknown>) {
  if (event.type === 'openUpdates') { openUpdates(); return; }
  if (event.type === 'shell' && typeof event.locale === 'string' && !activeHost) localize(event.locale);
  if ((event.type === 'shell' || event.type === 'updates') && event.updates) {
    updatesState = event.updates as UpdatesState;
    if (closeAfterUpdateCheck && !updatesState.busy) {
      closeAfterUpdateCheck = false;
      if (updatesCurrent(updatesState)) closeUpdates();
    }
    if (!updatesDismissed && updatesState.products.some(item => item.status === 'available')) openUpdates();
    drawUpdates();
    if (event.type === 'updates') return;
  }
  if (event.type === 'keepAwake') return;
  if (event.type === 'preferences') { applyPreferences(event.preferences as VibesPreferences); return; }
  if (event.type === 'shell') {
    glass = event.glass === true; document.documentElement.dataset.glass = String(glass);
    element('expand').setAttribute('aria-expanded', String(event.expanded));
    element('expand').title = t(event.expanded ? 'Collapse' : 'Expand chat'); element('expand').setAttribute('aria-label', element('expand').title);
    element('expand').querySelector('use')?.setAttribute('href', `icons.svg#chevron-${event.expanded ? 'up' : 'down'}`);
    document.body.dataset.expanded = String(event.expanded); return;
  }
  if (event.type === 'disconnected') {
    if (element('recover').hidden) { reset(); hostRequested = false; busy(true); void discover().catch(fail); }
    return;
  }
  if (event.type === 'openSurface' && typeof event.surface === 'string') {
    requested = { id: event.surface, preserveFocus: event.preserveFocus === true };
    if (surfaces.some(surface => surface.id === event.surface)) { if (!requested.preserveFocus) activate(requested.id); requested = undefined; }
    return;
  }
  if (event.type === 'hello') {
    if (!element('recover').hidden) return;
    const closingNeighbor = closingTabs.has(selected) ? tabAfterClose(surfaces, selected)?.id : undefined;
    surfaces = (event.surfaces as Surface[]).filter(surface => surface.tab !== false);
    for (const id of views.keys()) if (!closingTabs.has(id) && !surfaces.some(surface => surface.id === id)) removeView(id);
    updateConversationActions();
    renderOptions((event.platforms ?? []) as { id: string; label: string; icon?: string }[]);
    element('tab-bar').hidden = activeHost?.signedIn === false;
    const saved = selected || localStorage.getItem('vibes.surface');
    const next = !surfaces.some(surface => surface.id === selected) ? closingNeighbor ?? saved : saved;
    const initial = requested && surfaces.some(surface => surface.id === requested!.id) ? requested : { id: initialSurface(surfaces, next)?.id ?? '', preserveFocus: false };
    if (activeHost?.signedIn !== false && !surfaces.length) { busy(true); void send({ type: 'ensureTab' }).catch(fail); }
    if (activeHost?.signedIn !== false) {
      for (const surface of surfaces) if (!views.has(surface.id)) loadSurface(surface.id);
      if (initial.id && (!initial.preserveFocus || !selected)) activate(initial.id);
    }
    requested = undefined; renderTabs(); return;
  }
  const view = typeof event.surface === 'string' ? views.get(event.surface) : undefined;
  if (event.type === 'document' && view) {
    if (typeof event.requestId === 'string') {
      const origin = [...views.values()].find(candidate => candidate.request?.id === event.requestId);
      if (!origin) return;
      if (origin !== view) {
        const request = origin.request;
        finishTabLoad(origin);
        view.request = request; view.loading.set(true);
      }
    }
    view.token = crypto.randomUUID(); view.epoch = Number(event.epoch); view.ready = false; view.pending = [];
    const token = view.token;
    void installDocument(view, String(event.html), token);
    return;
  }
  if (event.type === 'event' && view && event.epoch === view.epoch) {
    const message = event.message as { type?: string };
    if (!view.ready) view.pending.push(message); else view.frame.contentWindow?.postMessage({ type: 'event', token: view.token, message }, '*');
    return;
  }
  if (event.type === 'error') {
    const message = typeof event.text === 'string' ? event.text : actionErrorMessage();
    if (view?.request && view.request.id === event.requestId) failTabLoad(view, message);
    else feedback(message, true);
  }
  if (event.type === 'history') showHistory(event.conversations as Parameters<typeof showHistory>[0]);
}
async function installDocument(view: View, html: string, token: string) {
  const request = view.request;
  const current = () => view.frame.isConnected && view.token === token && view.request === request;
  try {
    const path = await action('document', { key: view.id, html: chatDocument(html, token, activeHost?.theme ?? {}, view.state, glass, document.documentElement.dataset.motion !== 'off') });
    if (!current()) return;
    view.restoreFocus = document.activeElement === view.frame;
    view.frame.inert = true; view.frame.src = String(path);
  } catch (error) {
    if (current()) failTabLoad(view, error instanceof ActionError ? error.message : t('The conversation did not load. Try again.'));
  }
}
function fail(error: unknown) {
  const failure = error instanceof ActionError ? error : undefined;
  if (!connected || !surfaces.length) { recover(failure); return; }
  feedback(failure?.message ?? actionErrorMessage(), true);
}
addEventListener('message', event => {
  const entry = [...views].find(([, view]) => event.source === view.frame.contentWindow && view.token && event.data?.token === view.token);
  if (!entry) return;
  const [id, view] = entry;
  if (event.data.type === 'ready' && !view.ready) {
    view.ready = true; view.frame.inert = false;
    for (const message of view.pending) view.frame.contentWindow?.postMessage({ type: 'event', token: view.token, message }, '*');
    view.pending = []; finishTabLoad(view);
    if (view.restoreFocus && id === selected && document.activeElement === document.body) view.frame.focus({ preventScroll: true });
    view.restoreFocus = false;
  }
  if (event.data.type === 'state') view.state = event.data.state;
  if (event.data.type === 'input' && (event.data.message as { type?: string } | undefined)?.type === 'vibesShortcutRecording') { void action('shortcutRecording', { recording: (event.data.message as { recording?: unknown }).recording === true }).catch(fail); return; }
  if (event.data.type === 'input' && (event.data.message as { type?: string } | undefined)?.type === 'vibesPreferences') {
    const frame = view.frame; const token = view.token;
    void action('preferences', { preferences: (event.data.message as { preferences?: unknown }).preferences }).then(preferences => frame.contentWindow?.postMessage({ type: 'event', token, message: { type: 'vibesPreferences', preferences } }, '*')).catch(fail);
    return;
  }
  if (event.data.type === 'input') void send({ type: 'input', surface: id, message: event.data.message }).catch(fail);
  if (event.data.type === 'escape') void action('hide').catch(fail);
});
function bind(id: string, run: () => Promise<unknown>, disabled: () => boolean = () => false) {
  const button = element<HTMLButtonElement>(id);
  let running = false;
  const refresh = () => {
    button.disabled = running || disabled();
    if (running) button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
  };
  button.onclick = async () => {
    if (running || disabled()) return;
    running = true; refresh();
    try { await run(); } catch (error) { fail(error); } finally { running = false; refresh(); }
  };
  return refresh;
}
bind('expand', async () => {
  const body = document.body;
  const collapsing = body.dataset.expanded !== 'false';
  body.dataset.resizing = collapsing ? 'fade' : 'active';
  try {
    if (collapsing) { await pause(motionDuration()); body.dataset.resizing = 'active'; }
    else body.dataset.expanded = 'true';
    await action('expand');
    body.dataset.expanded = String(!collapsing);
  } catch (error) { body.dataset.expanded = String(collapsing); throw error; }
  finally { delete body.dataset.resizing; }
});
bind('hide', () => action('hide'));
bind('retry', async () => {
  element('recover').hidden = true;
  if (!discovering) hostRequested = false;
  connected = false; activeHost = undefined; busy(true);
  await discover();
});
bind('sign-in-copy', async () => { await action('copySignInLink'); feedback(t('Sign-in link copied. Paste it in your browser.')); });
let updatesState: UpdatesState = { products: [], busy: false };
let updatesDismissed = false;
let closeAfterUpdateCheck = false;
let beforeUpdates: HTMLElement | undefined;
function drawUpdates() {
  const dialog = element('update');
  preserveFocus(dialog, () => {
    renderUpdates(element('update-products'), updatesState, async product => { await action('installUpdate', { product }); }, text => action('copyText', { text }));
    element('update-close').textContent = t(updatesCurrent(updatesState) ? 'Continue' : 'Later');
    element<HTMLButtonElement>('update-install').disabled = updatesState.busy || !updatesState.products.some(item => item.status === 'available');
    element<HTMLButtonElement>('update-check').disabled = updatesState.busy;
    element<HTMLButtonElement>('update-close').disabled = updatesState.busy;
    for (const id of ['update-install', 'update-check']) element(id).setAttribute('aria-busy', String(updatesState.busy));
  }, () => element('update-title'));
}
function openUpdates() {
  const dialog = element('update');
  if (dialog.hidden) {
    beforeUpdates = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined;
    closeHistory();
    for (const picker of pickers) closePicker(picker);
    element('titlebar').inert = true; element('surfaces').inert = true;
    dialog.hidden = false; dialog.scrollTop = 0;
  }
  busy(false);
  if (document.body.dataset.expanded === 'false') void action('expand').catch(fail);
  drawUpdates();
}
element('updates-open').onclick = () => {
  if (!element('update').hidden) return;
  openUpdates();
  void action('checkUpdates').catch(fail);
};
bind('update-install', async () => { await action('installUpdate'); });
bind('update-check', async () => {
  closeAfterUpdateCheck = true;
  try { await action('checkUpdates'); if (updatesCurrent(updatesState)) closeUpdates(); }
  catch (error) { closeAfterUpdateCheck = false; throw error; }
});
function closeUpdates() {
  const dialog = element('update');
  if (updatesState.busy || dialog.hidden) return;
  updatesDismissed = true; dialog.hidden = true;
  element('titlebar').inert = false; element('surfaces').inert = false;
  const previous = beforeUpdates; beforeUpdates = undefined;
  if (previous?.isConnected) previous.focus({ preventScroll: true });
  if (document.activeElement !== previous) element('updates-open').focus();
}
bind('update-close', async () => closeUpdates());
bind('sign-in', async () => { await action('signIn'); await discover(); });
bind('history', async () => {
  if (!element('history-panel').hidden) { closeHistory(true); return; }
  historyRequested = true;
  try { await send({ type: 'history', surface: selected, all: true }); }
  catch (error) { closeHistory(); throw error; }
});
const refreshScheduleQueue = bind('schedule-queue', async () => {
  closePicker('conversation-actions', true);
  await send({ type: 'action', surface: selected, action: 'scheduleQueue' });
}, () => surfaces.find(surface => surface.id === selected)?.disabledActions?.includes('scheduleQueue') === true);
bind('history-new', async () => { closeHistory(true); await send({ type: 'newConversation', surface: selected }); });
const pickers = ['tab-picker', 'conversation-actions'];
function closePicker(id: string, restoreFocus = false) {
  const picker = element<HTMLDetailsElement>(id);
  if (!picker.open) return;
  picker.open = false;
  if (restoreFocus) picker.querySelector('summary')?.focus();
}
function dismissOutside(target: EventTarget | null) {
  if (!(target instanceof Node)) return;
  if (!element('history-panel').contains(target) && !element('history').contains(target)) closeHistory();
  for (const id of pickers) if (!element(id).contains(target)) closePicker(id);
}
addEventListener('pointerdown', event => dismissOutside(event.target));
addEventListener('focusin', event => dismissOutside(event.target));
addEventListener('blur', () => { if (document.activeElement instanceof HTMLIFrameElement) dismissOutside(document.activeElement); });
addEventListener('keydown', event => {
  const dialog = element('update');
  if (dialog.hidden) {
    if (event.key !== 'Escape') return;
    const open = pickers.find(id => element<HTMLDetailsElement>(id).open);
    if (open) closePicker(open, true);
    else if (!element('history-panel').hidden) closeHistory(true);
    else return;
    event.preventDefault();
    return;
  }
  if (event.key === 'Escape') { event.preventDefault(); closeUpdates(); return; }
  if (event.key !== 'Tab') return;
  const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  const first = buttons[0], last = buttons.at(-1);
  if (!first) { event.preventDefault(); element('update-title').focus(); return; }
  if (!buttons.includes(document.activeElement as HTMLButtonElement) || (event.shiftKey && document.activeElement === first)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
const stream = new EventSource('events');
stream.onmessage = event => { try { receive(JSON.parse(event.data)); } catch (error) { fail(error); } };
stream.onerror = () => { if (element('recover').hidden) recover(new ActionError('HOST_DISCONNECTED')); };
localize(navigator.language); void onboarding().catch(() => undefined).finally(() => { onboarded = true; void discover().catch(fail); });
setInterval(() => { void discover().catch(fail); }, 3000);
document.documentElement.dataset.ready = 'true';
addEventListener('beforeunload', () => { loadingIndicator.dispose(); for (const view of views.values()) view.loading.dispose(); stream.close(); });

function placePicker(id: string) {
  const picker = element<HTMLDetailsElement>(id); const panel = picker.querySelector<HTMLElement>('.picker-panel'); if (!picker.open || !panel) return;
  const anchor = picker.querySelector('summary')!.getBoundingClientRect();
  panel.style.top = `${anchor.bottom + 4}px`; panel.style.visibility = 'visible';
  panel.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - panel.offsetWidth - 8))}px`;
}
for (const id of pickers) {
  const picker = element<HTMLDetailsElement>(id);
  picker.addEventListener('toggle', () => {
    if (!picker.open) return;
    placePicker(id);
    if (document.activeElement === picker.querySelector('summary')) picker.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  });
  addEventListener('resize', () => placePicker(id));
}
function showSplash() {
  const node = element('loading');
  if (node.dataset.off !== 'true') return;
  const logo = element<HTMLImageElement>('loading-logo');
  logo.src = `logo-animated.svg?${Date.now()}`;
  node.dataset.splashOnly = 'true'; node.dataset.off = 'false';
  setTimeout(() => {
    if (node.dataset.splashOnly !== 'true') return;
    delete node.dataset.splashOnly; node.dataset.off = 'true';
  }, 1000);
}

Object.assign(window, { vibesSplash: showSplash, vibesCloseActiveTab: () => { if (selected) void closeTab(selected).catch(fail); } });
