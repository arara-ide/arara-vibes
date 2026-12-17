import { t } from '../i18n';
import { UPDATE_PRODUCTS, type ProductUpdate, type UpdatesState } from '../main/updates';
import type { UpdateProduct } from '../main/updates';
import { icon } from './icons';

export function updatesCurrent(state: UpdatesState) {
  return !state.busy && UPDATE_PRODUCTS.every(product => state.products.some(item => item.product === product && item.status === 'current'));
}

export function updateStatus(item: ProductUpdate): string {
  switch (item.status) {
    case 'checking': return t('Checking for updates…');
    case 'current': return t('Up to date');
    case 'available': return t('Version {0} is available.', item.latest ?? '');
    case 'store': return t('Complete the update in Microsoft Store, then reopen the app.');
    case 'downloading': return t('Downloading the update…');
    case 'ready': return item.command ? t('Run this command in a terminal to install, then reopen the app.') : t('Ready to install');
    case 'installing': return t('Installing the update. Complete any system prompts.');
    case 'restarting': return t('Restarting to finish the update…');
    case 'development': return t('Development version');
    case 'error':
      if (item.store && item.error === 'install') return t('Could not open Microsoft Store. Open its Library to update the app.');
      if (item.error === 'incompatible') return t('Install a compatible version of Arara Code RS to start the chat.');
      if (item.error === 'migration') return t('Close Arara Code RS and uninstall the old UserSetup installation while keeping your data. Then try the update again.');
      if (item.error === 'gatekeeper') return t('macOS blocked automatic installation. Drag the app from the opened installer to Applications and choose Replace.');
      if (item.error === 'open') return t('Quit every open Arara Code RS window and try the update again.');
      return t(item.error === 'check' ? 'Could not check for updates. Try again.' : 'Could not install the update. Close Arara Code RS if it is open and try again.');
  }
}

const COPIED_MS = 1000;

export function commandBlock(command: string, copy: (text: string) => Promise<unknown>): HTMLElement {
  const pre = document.createElement('pre'); pre.className = 'code';
  const code = document.createElement('code'); code.textContent = command;
  const button = document.createElement('button'); button.type = 'button'; button.className = 'copy';
  const setCopyState = (copied: boolean) => {
    button.replaceChildren(icon(copied ? 'check' : 'copy'));
    button.title = t(copied ? 'Copied' : 'Copy command');
    button.setAttribute('aria-label', button.title);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  setCopyState(false);
  button.onclick = () => { void copy(command).then(() => { setCopyState(true); clearTimeout(timer); timer = setTimeout(() => setCopyState(false), COPIED_MS); }, () => undefined); };
  pre.append(code, button); return pre;
}

export function renderUpdates(container: HTMLElement, state: UpdatesState, install: (product: UpdateProduct) => Promise<void>, copy: (text: string) => Promise<unknown> = async () => undefined) {
  container.replaceChildren(...state.products.map(item => {
    const row = document.createElement('section'); row.className = 'update-product'; row.dataset.product = item.product;
    const description = document.createElement('div');
    const title = document.createElement('h2'); title.textContent = item.product === 'arara-code' ? 'Arara Code RS' : 'Arara Vibes';
    const current = document.createElement('p'); current.textContent = item.current ? t('Installed: {0}', item.current) : t('Version unavailable');
    const status = document.createElement('p'); status.className = 'update-status'; status.textContent = updateStatus(item); status.setAttribute('role', 'status');
    description.append(title, current, status);
    if (item.command) {
      const command = commandBlock(item.command, copy);
      command.querySelector('button')!.id = `copy-update-${item.product}`;
      description.append(command);
    }
    const button = document.createElement('button'); button.className = 'soft-btn'; button.textContent = t(item.store ? 'Open Microsoft Store' : 'Update now');
    button.id = `install-update-${item.product}`;
    button.setAttribute('aria-label', t('Update {0}', title.textContent));
    button.disabled = state.busy || (item.status !== 'available' && item.status !== 'error');
    button.onclick = async () => { button.disabled = true; try { await install(item.product); } catch { status.textContent = t('Could not complete the action. Try again.'); } finally { button.disabled = state.busy; } };
    row.append(description, button); return row;
  }));
}
