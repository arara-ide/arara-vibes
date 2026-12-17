import { expect, it, vi } from 'vitest';
import { Updates, UpdateFailure, type UpdateProduct } from './updates';

function harness(code = '1.135.07400', vibes = '0.1.0') {
  const versions: Record<UpdateProduct, string | undefined> = { 'arara-code': code, 'arara-vibes': vibes };
  const latest = { 'arara-code': '1.135.07430', 'arara-vibes': 'v0.2.0' };
  const order: string[] = [];
  const deps = {
    current: vi.fn(async (product: UpdateProduct) => ({ version: versions[product] })),
    latest: vi.fn(async (product: UpdateProduct) => latest[product]),
    download: vi.fn(async (product: UpdateProduct, version: string) => { order.push(`download:${product}`); return `${product}/${version}`; }),
    install: vi.fn(async (product: UpdateProduct): Promise<string | void> => { order.push(`install:${product}`); versions[product] = latest[product]; }),
    changed: vi.fn(),
  };
  return { updates: new Updates(deps), versions, latest, order, deps };
}

it('checks both versions independently and marks only outdated applications', async () => {
  const h = harness('1.135.07430'); await h.updates.check();
  expect(h.updates.state().products.map(item => item.status)).toEqual(['current', 'available']);
  expect(h.deps.current).toHaveBeenCalledTimes(2);
});

it('downloads both pinned versions before installing Code, then restarting Vibes', async () => {
  const h = harness(); await h.updates.update();
  expect(h.order).toEqual(['download:arara-code', 'download:arara-vibes', 'install:arara-code', 'install:arara-vibes']);
  expect(h.updates.state().products.map(item => item.status)).toEqual(['current', 'restarting']);
  expect(h.updates.state().busy).toBe(false);
  expect(h.deps.download).toHaveBeenCalledWith('arara-code', '1.135.07430');
});

it('also updates outdated Code before an individual Vibes update', async () => {
  const h = harness(); await h.updates.update('arara-vibes');
  expect(h.order.at(-2)).toBe('install:arara-code'); expect(h.order.at(-1)).toBe('install:arara-vibes');
});

it('can update only Code without closing Vibes', async () => {
  const h = harness(); await h.updates.update('arara-code');
  expect(h.order).toEqual(['download:arara-code', 'install:arara-code']);
  expect(h.updates.state().products[1].status).toBe('available');
});

it('does not install either app if the Vibes download fails', async () => {
  const h = harness(); h.deps.download.mockImplementation(async product => { if (product === 'arara-vibes') throw Error('Checksum mismatch'); return 'file'; });
  await h.updates.update();
  expect(h.deps.install).not.toHaveBeenCalled();
  expect(h.updates.state().products.map(item => item.status)).toEqual(['available', 'error']);
});

it('does not quit Vibes if Code installation fails, and permits a later retry', async () => {
  const h = harness(); h.deps.install.mockRejectedValueOnce(Error('Permission denied'));
  await h.updates.update(); expect(h.deps.install).toHaveBeenCalledTimes(1);
  expect(h.updates.state().products.map(item => item.status)).toEqual(['error', 'available']);
  await h.updates.update(); expect(h.updates.state().products.map(item => item.status)).toEqual(['current', 'restarting']);
});

it('does not claim success or restart Vibes until the installed Code version changes', async () => {
  const h = harness(); h.deps.install.mockResolvedValue(undefined);
  await h.updates.update(); expect(h.deps.install).toHaveBeenCalledTimes(1);
  expect(h.updates.state().products[0].status).toBe('error');
});

it('reports network failures instead of claiming that applications are current', async () => {
  const h = harness(); h.deps.latest.mockRejectedValue(Error('Offline'));
  await h.updates.check(); expect(h.updates.state().products.every(item => item.status === 'error')).toBe(true);
  await h.updates.update(); expect(h.deps.install).not.toHaveBeenCalled();
});

it('serializes concurrent requests and preserves development installations', async () => {
  const h = harness(); h.deps.current.mockResolvedValue({ version: 'dev', development: true } as { version: string });
  await Promise.all([h.updates.check(), h.updates.update()]);
  expect(h.deps.current).toHaveBeenCalledTimes(2); expect(h.deps.latest).not.toHaveBeenCalled();
  expect(h.updates.state().products.every(item => item.status === 'development')).toBe(true);
});

it('installs a missing application and rejects malformed version metadata', async () => {
  const h = harness(); h.versions['arara-code'] = undefined;
  await h.updates.check(); expect(h.updates.state().products[0].status).toBe('available');
  h.latest['arara-code'] = '../../invalid'; await h.updates.update();
  expect(h.updates.state().products[0].status).toBe('error'); expect(h.deps.install).not.toHaveBeenCalled();
});

it('preserves the required Windows UserSetup migration before a system installation', async () => {
  const h = harness(); h.deps.install.mockRejectedValueOnce(new UpdateFailure('migration'));
  await h.updates.update();
  expect(h.updates.state().products[0]).toMatchObject({ status: 'error', error: 'migration' });
  expect(h.deps.install).toHaveBeenCalledTimes(1);
});

it('keeps ready status with command when Linux .deb returns a manual install command', async () => {
  const h = harness('1.135.07430', '0.1.0');
  h.deps.install.mockImplementationOnce(async () => "sudo apt install '/cache/vibes.deb'");
  await h.updates.update('arara-vibes');
  expect(h.updates.state().products[1]).toMatchObject({ status: 'ready', command: "sudo apt install '/cache/vibes.deb'" });
});

it('hands Windows updates to the Store without downloading, stopping the host or claiming installation', async () => {
  const h = harness();
  h.deps.current.mockImplementation(async product => ({ version: h.versions[product], store: true }));
  const openStore = vi.fn(async () => undefined);
  const updates = new Updates({ ...h.deps, openStore });
  await updates.update();
  expect(openStore.mock.calls).toEqual([['arara-code'], ['arara-vibes']]);
  expect(h.deps.download).not.toHaveBeenCalled(); expect(h.deps.install).not.toHaveBeenCalled();
  expect(updates.state().products.map(item => item.status)).toEqual(['store', 'store']);
  openStore.mockRejectedValueOnce(Error('Store unavailable'));
  await updates.update('arara-code');
  expect(updates.state().products[0]).toMatchObject({ status: 'error', error: 'install' });
  expect(updates.state().busy).toBe(false);
});

it('keeps the Store available when its public version catalog is temporarily unavailable', async () => {
  const h = harness();
  h.deps.current.mockImplementation(async product => ({ version: h.versions[product], store: true }));
  h.deps.latest.mockRejectedValue(Error('Catalog unavailable'));
  const openStore = vi.fn(async () => undefined);
  const updates = new Updates({ ...h.deps, openStore });
  await updates.update('arara-code');
  expect(openStore).toHaveBeenCalledExactlyOnceWith('arara-code');
  expect(h.deps.download).not.toHaveBeenCalled(); expect(h.deps.install).not.toHaveBeenCalled();
  expect(updates.state().products[0].status).toBe('store');
});

it('asks once with the planned installers before downloading and stops without changes when declined', async () => {
  const h = harness('1.135.07430'); const confirm = vi.fn(async () => false);
  const updates = new Updates({ ...h.deps, confirm });
  await updates.update('arara-vibes');
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledWith([{ product: 'arara-vibes', version: 'v0.2.0' }]);
  expect(h.deps.download).not.toHaveBeenCalled();
  expect(h.deps.install).not.toHaveBeenCalled();
  expect(updates.state()).toMatchObject({ busy: false, products: [{ status: 'current' }, { status: 'available', error: undefined }] });
});

it('installs after a confirmation that lists Code before Vibes', async () => {
  const h = harness(); const confirm = vi.fn(async () => true);
  const updates = new Updates({ ...h.deps, confirm });
  await updates.update();
  expect(confirm).toHaveBeenCalledWith([{ product: 'arara-code', version: '1.135.07430' }, { product: 'arara-vibes', version: 'v0.2.0' }]);
  expect(h.order).toEqual(['download:arara-code', 'download:arara-vibes', 'install:arara-code', 'install:arara-vibes']);
});

it('does not ask for confirmation when nothing can be installed', async () => {
  const h = harness('1.135.07430', 'v0.2.0'); const confirm = vi.fn(async () => true);
  await new Updates({ ...h.deps, confirm }).update();
  expect(confirm).not.toHaveBeenCalled();
  const failing = harness(); failing.deps.latest.mockImplementation(async product => { if (product === 'arara-code') throw Error('HTTP 403'); return 'v0.2.0'; });
  await new Updates({ ...failing.deps, confirm }).update('arara-vibes');
  expect(confirm).not.toHaveBeenCalled();
});

for (const reason of ['gatekeeper', 'open'] as const) {
  it(`keeps the ${reason} installation failure reason for its message`, async () => {
    const h = harness(); h.deps.install.mockImplementation(async () => { throw new UpdateFailure(reason); });
    await h.updates.update('arara-code');
    expect(h.updates.state().products[0]).toMatchObject({ status: 'error', error: reason });
  });
}

function rustHarness(installed: string | undefined, compatible: boolean, latest = '0.1.3') {
  const h = harness();
  h.versions['arara-code'] = installed;
  h.latest['arara-code'] = latest;
  const state = { compatible };
  const current = async (product: UpdateProduct) => ({ version: h.versions[product], compatible: product === 'arara-code' ? state.compatible : undefined });
  const confirm = vi.fn(async () => true);
  const updates = new Updates({ ...h.deps, confirm, current });
  return { ...h, state, updates, confirm };
}

it.each([undefined, '0.1.2', '0.1.3'])('requires a usable RS before updating Vibes from host %s', async installed => {
  const h = rustHarness(installed, false);
  h.deps.install.mockImplementationOnce(async product => { h.versions[product] = '0.1.3'; h.state.compatible = true; });
  await h.updates.update('arara-vibes');
  expect(h.confirm).toHaveBeenCalledWith([{ product: 'arara-code', version: '0.1.3' }, { product: 'arara-vibes', version: 'v0.2.0' }]);
  expect(h.order).toEqual(['download:arara-code', 'download:arara-vibes', 'install:arara-vibes']);
  expect(h.updates.state().products[0].status).toBe('current');
});

it.each(['0.1.3', '0.2.0'])('reuses installed RS %s without downloading it or downgrading', async version => {
  const h = rustHarness(version, true);
  await h.updates.update();
  expect(h.order).toEqual(['download:arara-vibes', 'install:arara-vibes']);
});

it.each([[undefined, '0.1.2'], ['0.1.2', 'v0.1.2'], ['0.2.0', '0.1.3']])('blocks unusable RS %s when the release is %s', async (installed, latest) => {
  const h = rustHarness(installed, false, latest);
  await h.updates.update();
  expect(h.updates.state().products[0]).toMatchObject({ status: 'error', error: 'incompatible' });
  expect(h.confirm).not.toHaveBeenCalled();
  expect(h.order).toEqual([]);
});

it('does not install Vibes when a replacement reports the expected version but lacks the host', async () => {
  const h = rustHarness('0.1.2', false);
  await h.updates.update();
  expect(h.updates.state().products[0].status).toBe('error');
  expect(h.deps.install).toHaveBeenCalledTimes(1);
});

it('waits for a required manual Linux host installation before restarting Vibes', async () => {
  const h = rustHarness(undefined, false);
  h.deps.install.mockResolvedValueOnce('sudo apt install rs.deb');
  await h.updates.update();
  expect(h.updates.state().products[0]).toMatchObject({ status: 'ready', command: 'sudo apt install rs.deb' });
  expect(h.deps.install).toHaveBeenCalledTimes(1);
});

it('never downloads without confirmation when the Vibes check fails', async () => {
  const h = rustHarness(undefined, false);
  h.latest['arara-vibes'] = 'invalid';
  await h.updates.update();
  expect(h.order).toEqual([]);
});

it.each([true, false])('does not query the Store for a manual RS installation with compatibility %s', async compatible => {
  const h = harness();
  const current = async (product: UpdateProduct) => product === 'arara-code'
    ? { manual: true, compatible }
    : { version: h.latest[product], store: true };
  const updates = new Updates({ ...h.deps, current });
  await updates.check();
  expect(h.deps.latest).toHaveBeenCalledExactlyOnceWith('arara-vibes');
  expect(updates.state().products[0].status).toBe(compatible ? 'current' : 'error');
});
