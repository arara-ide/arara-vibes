import { afterEach, expect, it, vi } from 'vitest';
import { cp, mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const state = vi.hoisted(() => ({ failure: false, cloneFailure: false, processes: '', calls: [] as { executable: string; args: string[] }[] }));
vi.mock('node:child_process', async () => ({ execFile: (executable: string, args: string[], options: unknown, callback?: (error: Error | null, stdout?: unknown) => void) => {
  state.calls.push({ executable, args });
  const done = typeof options === 'function' ? options as typeof callback : callback;
  if (executable === '/bin/cp' && state.cloneFailure) { done!(new Error('Clone unavailable')); return; }
  if (executable === '/bin/cp' || executable === '/usr/bin/ditto') {
    const offset = executable === '/bin/cp' ? 1 : 0;
    void cp(args[offset], args[offset + 1], { recursive: true }).then(() => done!(null, ''), error => done!(error)); return;
  }
  if (executable === '/bin/ps') { done!(null, { stdout: state.processes }); return; }
  if (executable === '/bin/rm') { void rm(args.at(-1)!, { recursive: true, force: true }).then(() => done!(null, ''), error => done!(error)); return; }
  done!(state.failure && executable.endsWith('codesign') ? new Error('Signing failed') : null, '');
} }));

import { openRustEditors, BACKGROUND_BUNDLE_ID, EMBEDDED_DESKTOP, prepareMacBackgroundRuntime, pruneMacBackgroundRuntime } from './macBackground';
afterEach(() => { state.calls.length = 0; state.failure = false; state.cloneFailure = false; state.processes = ''; });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'vibes-background-identity-'));
  const source = join(root, 'Original Code.app');
  const executable = join(source, 'Contents/MacOS/Code');
  await mkdir(join(source, 'Contents/MacOS'), { recursive: true });
  await writeFile(executable, 'original binary');
  await writeFile(join(source, 'Contents/Info.plist'), 'original identity');
  return { root, source, executable, cache: join(root, 'cache') };
}

it('prepares and caches an independent Mac identity while preserving the original editor and arguments', async () => {
  const f = await fixture();
  try {
    const options = { executable: f.executable, args: ['/entry'], profile: '/isolated', development: true };
    const prepared = await prepareMacBackgroundRuntime(options, f.cache, 'darwin');
    expect(prepared.executable).not.toBe(f.executable);
    expect(prepared.editorExecutable).toBe(f.executable);
    expect(prepared.args).toEqual(options.args);
    expect(prepared.profile).toBe('/isolated');
    expect(await readFile(prepared.executable, 'utf8')).toBe('original binary');
    expect(await readFile(join(f.source, 'Contents/Info.plist'), 'utf8')).toBe('original identity');
    expect(state.calls.some(call => call.args.includes(BACKGROUND_BUNDLE_ID))).toBe(true);
    expect(state.calls.some(call => call.args.includes('CFBundleName'))).toBe(false);
    expect(state.calls.some(call => call.args.includes('--verify'))).toBe(true);
    const calls = state.calls.length;
    expect(await prepareMacBackgroundRuntime(options, f.cache, 'darwin')).toEqual(prepared);
    expect(state.calls).toHaveLength(calls);
    await writeFile(f.executable, 'updated binary');
    const updated = await prepareMacBackgroundRuntime(options, f.cache, 'darwin');
    expect(updated.executable).not.toBe(prepared.executable);
    expect(await readFile(updated.executable, 'utf8')).toBe('updated binary');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('keeps the Arara Desktop embedded in Arara Code out of the re-signed host and points the host to the original', async () => {
  const f = await fixture();
  try {
    const desktop = join(f.source, EMBEDDED_DESKTOP, 'Contents/MacOS/arara-desktop');
    await mkdir(resolve(desktop, '..'), { recursive: true });
    await writeFile(desktop, 'desktop binary');
    const prepared = await prepareMacBackgroundRuntime({ executable: f.executable }, f.cache, 'darwin');
    const copy = resolve(prepared.executable, '../../..');
    expect(prepared.desktop).toBe(await realpath(desktop));
    await expect(readdir(join(copy, EMBEDDED_DESKTOP))).rejects.toThrow();
    expect(await readFile(desktop, 'utf8')).toBe('desktop binary');
    const signing = state.calls.findIndex(call => call.executable === '/usr/bin/codesign' && call.args.includes('--force'));
    const removed = state.calls.findIndex(call => call.executable === '/bin/rm' && call.args.at(-1)!.endsWith(join('Arara Vibes Host.app', EMBEDDED_DESKTOP)));
    expect(removed).toBeGreaterThan(-1);
    expect(removed).toBeLessThan(signing);
    const plain = await fixture();
    try { expect((await prepareMacBackgroundRuntime({ executable: plain.executable }, plain.cache, 'darwin')).desktop).toBeUndefined(); }
    finally { await rm(plain.root, { recursive: true, force: true }); }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('leaves other systems unchanged and never publishes a bundle after signing fails', async () => {
  const f = await fixture();
  try {
    const options = { executable: f.executable };
    for (const platform of ['win32', 'linux'] as const) expect(await prepareMacBackgroundRuntime(options, f.cache, platform)).toBe(options);
    expect(state.calls).toHaveLength(0);
    state.failure = true;
    await expect(prepareMacBackgroundRuntime(options, f.cache, 'darwin')).rejects.toThrow('Signing failed');
    state.failure = false;
    const prepared = await prepareMacBackgroundRuntime(options, f.cache, 'darwin');
    expect(prepared.editorExecutable).toBe(f.executable);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('prepares the same independent app when the volume cannot clone files', async () => {
  const f = await fixture();
  try {
    state.cloneFailure = true;
    const prepared = await prepareMacBackgroundRuntime({ executable: f.executable }, f.cache, 'darwin');
    expect(await readFile(prepared.executable, 'utf8')).toBe('original binary');
    expect(state.calls.some(call => call.executable === '/usr/bin/ditto')).toBe(true);
    expect(prepared.editorExecutable).toBe(f.executable);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('prunes old signed copies only after the replacement connects and protects any old host still running', async () => {
  const f = await fixture();
  try {
    const profile = join(f.root, 'profile with spaces');
    const cached = join(profile, 'CachedData');
    await mkdir(cached, { recursive: true });
    await mkdir(join(profile, 'User'));
    const options = { executable: f.executable, profile };
    const old = await prepareMacBackgroundRuntime(options, f.cache, 'darwin');
    await writeFile(f.executable, 'second binary');
    const running = await prepareMacBackgroundRuntime(options, f.cache, 'darwin');
    await writeFile(f.executable, 'third binary');
    const active = await prepareMacBackgroundRuntime(options, f.cache, 'darwin');
    const identities = await readdir(f.cache);
    const activeProcesses = ` 21 10 ${active.executable} --no-cached-data --user-data-dir=${profile}\n 22 21 ${active.executable} --type=utility --user-data-dir=${profile}\n`;
    state.processes = ` 20 10 ${running.executable} --user-data-dir=${profile}\n${activeProcesses}`;
    expect(await pruneMacBackgroundRuntime(active, f.cache, 99, 'darwin')).toBe(false);
    expect(await readdir(f.cache)).toEqual(identities);
    expect(await pruneMacBackgroundRuntime(active, f.cache, 21, 'darwin')).toBe(true);
    await expect(readFile(old.executable)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(running.executable, 'utf8')).toBe('second binary');
    expect(await readdir(cached)).toEqual([]);
    state.processes = activeProcesses;
    await pruneMacBackgroundRuntime(active, f.cache, 21, 'darwin');
    expect(await readdir(f.cache)).toEqual([resolve(active.executable, '../../../..').split('/').at(-1)]);
    expect(await readdir(profile)).toEqual(['User']);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('separates visible RS editors from Bun workers and the hidden host during updates', async () => {
  const bundle = '/tmp/Applications/Arara Code RS.app';
  const bin = bundle + '/Contents/MacOS/';
  state.processes = [`101 1 ${bin}rscode`, `102 101 ${bin}bun`, `103 1 ${bin}rscode`, `104 103 ${bin}bun`, '105 1 /elsewhere/rscode'].join('\n');
  expect(await openRustEditors(bundle, 101)).toEqual([103]);
  expect(await openRustEditors(bundle)).toEqual([101, 103]);
});
