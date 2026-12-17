import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { backgroundProfile, type BackgroundOptions } from './background';

const execute = promisify(execFile);
export const BACKGROUND_BUNDLE_ID = 'br.app.code.arara.vibes.host';
export const EMBEDDED_DESKTOP = 'Contents/Helpers/Arara Desktop.app';

async function macProcesses(field: 'comm' | 'command') {
  const { stdout } = await execute('/bin/ps', ['-ww', '-axo', `pid=,ppid=,${field}=`], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 });
  return new Map(stdout.split('\n').flatMap(line => {
    const entry = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return entry ? [[Number(entry[1]), { parent: Number(entry[2]), command: entry[3] }] as const] : [];
  }));
}

export async function openRustEditors(bundle: string, host?: number) {
  const executable = join(bundle, 'Contents/MacOS/rscode');
  const processes = await macProcesses('comm');
  return [...processes].filter(([pid, entry]) => pid !== host && entry.command === executable).map(([pid]) => pid);
}

export async function pruneMacBackgroundRuntime(options: BackgroundOptions, cache: string, connectedPid: number, platform = process.platform): Promise<boolean> {
  if (platform !== 'darwin') return true;
  const directory = await realpath(cache);
  const active = resolve(await realpath(options.executable), '../../../..');
  if (!active.startsWith(directory + sep)) return false;
  const profile = options.profile ?? backgroundProfile();
  const entries = await readdir(directory, { withFileTypes: true });
  const processes = await macProcesses('command');
  const runsFrom = (command: string, identity: string) => [directory, resolve(cache)].some(root => command.startsWith(join(root, identity) + sep));
  const connected = processes.get(connectedPid);
  if (!connected || !runsFrom(connected.command, basename(active))) return false;
  const running = [...processes.values()];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
    const candidate = join(directory, entry.name);
    if (candidate === active || running.some(({ command }) => runsFrom(command, entry.name))) continue;
    if (await readFile(join(candidate, 'identity'), 'utf8').catch(() => '') !== entry.name) continue;
    await execute('/bin/rm', ['-rf', '--', candidate], { timeout: 30000 });
  }
  const profilePaths = new Set([profile, await realpath(profile).catch(() => profile)]);
  const usingCache = running.some(({ command, parent }) => {
    if (!Array.from(profilePaths).some(path => command.includes(`--user-data-dir=${path} `) || command.endsWith(`--user-data-dir=${path}`))) return false;
    const launcher = command.includes(' --type=') ? processes.get(parent)?.command ?? command : command;
    return !launcher.includes(' --no-cached-data');
  });
  if (!usingCache) await rm(join(profile, 'CachedData'), { recursive: true, force: true });
  return true;
}


export async function prepareMacBackgroundRuntime(options: BackgroundOptions, cache: string, platform = process.platform): Promise<BackgroundOptions> {
  if (platform !== 'darwin') return options;
  const original = await realpath(options.executable);
  const source = resolve(original, '../../..');
  if (!source.endsWith('.app')) return options;
  const plist = join(source, 'Contents/Info.plist');
  const info = await stat(original);
  const identity = createHash('sha256').update(source).update(await readFile(plist)).update(`${info.size}:${info.mtimeMs}`).digest('hex');
  const directory = join(cache, identity);
  const bundle = join(directory, 'Arara Vibes Host.app');
  const executable = join(bundle, 'Contents/MacOS', basename(original));
  const marker = join(directory, 'identity');
  const prepared = async () => (await readFile(marker, 'utf8').catch(() => '')) === identity && (await stat(executable).catch(() => undefined))?.isFile();
  if (!await prepared()) {
    await mkdir(cache, { recursive: true, mode: 0o700 });
    const stage = await mkdtemp(join(cache, '.prepare-'));
    try {
      const stagedBundle = join(stage, 'Arara Vibes Host.app');
      try { await execute('/bin/cp', ['-cR', source, stagedBundle], { timeout: 120000 }); }
      catch { await execute('/usr/bin/ditto', [source, stagedBundle], { timeout: 120000 }); }
      const stagedPlist = join(stagedBundle, 'Contents/Info.plist');
      for (const [key, value] of [['CFBundleIdentifier', BACKGROUND_BUNDLE_ID], ['CFBundleDisplayName', 'Arara Vibes Host']]) await execute('/usr/bin/plutil', ['-replace', key, '-string', value, stagedPlist]);
      await execute('/usr/bin/plutil', ['-replace', 'LSUIElement', '-bool', 'true', stagedPlist]);
      await execute('/bin/rm', ['-rf', '--', join(stagedBundle, EMBEDDED_DESKTOP)], { timeout: 30000 });
      await execute('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', stagedBundle], { timeout: 120000, maxBuffer: 4_000_000 });
      await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', stagedBundle], { timeout: 30000 });
      await writeFile(join(stage, 'identity'), identity, { mode: 0o600 });
      try { await rename(stage, directory); }
      catch (error) { if (!await prepared()) throw error; }
    } finally { await rm(stage, { recursive: true, force: true }); }
  }
  const desktop = join(source, EMBEDDED_DESKTOP, 'Contents/MacOS/arara-desktop');
  return { ...options, executable, editorExecutable: options.editorExecutable ?? options.executable, ...((await stat(desktop).catch(() => undefined))?.isFile() ? { desktop } : {}) };
}
