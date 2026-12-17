import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackgroundHost, codeEnvironment, backgroundArguments, backgroundRoot, backgroundRuntime, codeSessionFile, configuredLocale, installedBackgroundExecutable } from './background';

describe('background host startup', () => {
  it('starts the native host hidden, without loading sibling extensions or passing secrets', () => {
    const args = backgroundArguments({ executable: '/app', root: '/Users/test', profile: '/isolated profile', extension: '/ai', hosts: '/hosts', noSandbox: true });
    expect(args).toContain('--background-window');
    expect(args).toContain('--no-sandbox');
    expect(args).toContain('--user-data-dir=/isolated profile');
    expect(args).toContain('--disable-extension=arara.arara-bot');
    expect(args).toContain('--disable-extension=arara.arara-orchestra');
    expect(args).toContain('/Users/test');
    const environment = JSON.parse(args.find(arg => arg.startsWith('--extensionEnvironment='))!.split('=').slice(1).join('='));
    expect(environment).toEqual({ ARARA_VIBES_BACKGROUND: '1', ARARA_VIBES_HOSTS: '/hosts' });
    expect(args.join(' ')).not.toMatch(/accessToken|refreshToken|reset|force/);
  });

  it('points the hidden host to the Arara Desktop embedded in the original Arara Code', () => {
    const args = backgroundArguments({ executable: '/cache/Arara Vibes Host.app/Contents/MacOS/Electron', root: '/w', desktop: '/Applications/Arara Code.app/Contents/Helpers/Arara Desktop.app/Contents/MacOS/arara-desktop' });
    const environment = JSON.parse(args.find(arg => arg.startsWith('--extensionEnvironment='))!.split('=').slice(1).join('='));
    expect(environment).toEqual({ ARARA_VIBES_BACKGROUND: '1', ARARA_DESKTOP_EXECUTABLE: '/Applications/Arara Code.app/Contents/Helpers/Arara Desktop.app/Contents/MacOS/arara-desktop' });
  });
});

it('opens the hidden host in a dedicated Arara folder, never in the home folder', async () => {
  const { homedir } = await import('node:os');
  const { join } = await import('node:path');
  expect(backgroundRoot({}, '/Users/person')).toBe(join('/Users/person', '.arara', 'workspace'));
  expect(backgroundRoot({ root: '/explicit' }, '/Users/person')).toBe('/explicit');
  const args = backgroundArguments({ executable: '/app' });
  expect(args).toContain(join(homedir(), '.arara', 'workspace'));
  expect(args).not.toContain(homedir());
});

it('creates the dedicated folder privately before starting the host', async () => {
  const { mkdtempSync, statSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = join(mkdtempSync(join(tmpdir(), 'vibes-root-')), 'nested', 'workspace');
  const host = new BackgroundHost({ executable: '/missing/arara-code', root });
  await expect(host.start()).rejects.toThrow();
  expect(existsSync(root)).toBe(true);
  if (process.platform !== 'win32') expect(statSync(root).mode & 0o777).toBe(0o700);
});

it('passes the same locale to the background host', () => {
  expect(backgroundArguments({ executable: '/app', locale: 'es-MX' })).toContain('--locale=es-MX');
});

it('reads the original runtime language without accepting commented values or malformed arguments', () => {
  expect(configuredLocale('{\n// "locale": "en",\n"locale": "pt-BR",\n}')).toBe('pt-BR');
  expect(configuredLocale('{"locale":"es-MX"}')).toBe('es-MX');
  expect(configuredLocale('{"locale":"en --inspect"}')).toBeUndefined();
  expect(configuredLocale('invalid')).toBeUndefined();
});

afterEach(() => vi.unstubAllEnvs());

it('prepares production defaults when login starts Electron without npm start', async () => {
  const { prepareBackgroundRuntime } = await import('./background');
  const { mkdtemp, mkdir, writeFile, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'vibes-login-runtime-'));
  try {
    const source = join(root, 'arara-ai');
    const destination = join(root, 'runtime');
    for (const folder of ['dist', 'media', 'themes']) await mkdir(join(source, folder), { recursive: true });
    const manifest = { name: 'arara-ai', publisher: 'arara', contributes: { configuration: { properties: { 'arara.apiUrl': { default: 'http://localhost:7010' }, 'arara.webUrl': { default: 'http://localhost:7210' } } } } };
    await writeFile(join(source, 'package.json'), JSON.stringify(manifest));
    const provider = resolve(process.env.ARARA_CODE_SOURCE || resolve(import.meta.dirname, '../../../arara-code'), 'scripts/apply-environment.cjs');
    const options = { executable: '/electron', extension: source, development: true, profile: '/profile', sessionFile: '/session' };
    const prepared = await prepareBackgroundRuntime(options, destination, provider);
    expect(prepared).toEqual({ ...options, extension: destination });
    const staged = JSON.parse(await readFile(join(destination, 'package.json'), 'utf8'));
    expect(staged.araraEnvironment).toBe('production');
    expect(staged.contributes.configuration.properties['arara.apiUrl'].default).toBe('https://api.code.app.br');
    expect(JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))).toEqual(manifest);
    await expect(prepareBackgroundRuntime(options, destination, join(root, 'missing.cjs'))).rejects.toThrow();
    for (const custom of [{ ...options, development: false }, { executable: '/installed' }]) {
      await expect(prepareBackgroundRuntime(custom, destination, provider)).resolves.toBe(custom);
    }
    vi.stubEnv('ARARA_AI_EXTENSION_PATH', source);
    await expect(prepareBackgroundRuntime(options, destination, provider)).resolves.toBe(options);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('launches the Rust host with its own data, locale and original toolkit even when Electron is available', async () => {
  const { join } = await import('node:path');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const root = mkdtempSync(join(tmpdir(), 'vibes-rust-'));
  const dist = join(root, 'arara-vibes/dist');
  const binary = process.platform === 'win32' ? 'rscode.exe' : 'rscode';
  const target = join(root, 'arara-code-rs/.work/rscode/native/target');
  const extension = join(root, 'arara-ai');
  const profile = join(root, 'isolated profile');
  for (const key of ['ARARA_CODE_EXECUTABLE', 'ARARA_RS_BINARY', 'ARARA_AI_EXTENSION_PATH']) vi.stubEnv(key, undefined);
  vi.stubEnv('ARARA_VIBES_PROFILE', profile);
  vi.stubEnv('VSCODE_PORTABLE', root);
  try {
    mkdirSync(join(extension, 'dist'), { recursive: true });
    writeFileSync(join(extension, 'dist/extension.js'), '');
    const old = join(root, 'arara-code/.work/vscodium/vscode/.build/electron');
    mkdirSync(join(old, 'Arara Code.app/Contents/MacOS'), { recursive: true });
    for (const file of ['Arara Code.app/Contents/MacOS/Arara Code', 'Arara Code.exe', 'arara-code']) writeFileSync(join(old, file), '');
    expect(backgroundRuntime(dist, '')).toBeUndefined();
    for (const mode of ['release', 'debug']) {
      mkdirSync(join(target, mode), { recursive: true });
      const executable = join(target, mode, binary);
      writeFileSync(executable, '');
      const runtime = backgroundRuntime(dist, '', true, 'es-MX')!;
      expect(runtime).toMatchObject({ rust: true, executable, extension, development: true });
      const args = backgroundArguments(runtime);
      expect(args.slice(args.indexOf('--user-data-dir'), args.indexOf('--user-data-dir') + 6)).toEqual(['--user-data-dir', profile, '--shared-data-dir', join(profile, 'shared'), '--locale', 'es-MX']);
      expect(args).toContain('--background-window');
      expect(args).toContain('--extensionDevelopmentPath=' + extension);
      expect(args).not.toContain('--no-sandbox');
      expect(args).not.toContain('--no-cached-data');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

async function addToolkit(appRoot: string, binaryDirectory: string) {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const extension = join(appRoot, 'extensions/arara.arara-ai');
  mkdirSync(join(extension, 'dist'), { recursive: true });
  writeFileSync(join(extension, 'package.json'), '{}');
  writeFileSync(join(extension, 'dist/extension.js'), '');
  for (const file of ['bun', 'bun.exe']) writeFileSync(join(binaryDirectory, file), '');
}

it('always isolates the host profile, including installed apps and explicit executables', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'vibes-runtime-'));
  const app = join(root, 'Arara Code RS.app');
  const product = process.platform === 'darwin' ? join(app, 'Contents/Resources/app') : join(root, 'resources/app');
  mkdirSync(product, { recursive: true });
  writeFileSync(join(product, 'product.json'), JSON.stringify({ companionHostVersion: 1, applicationName: 'arara-code-rs' }));
  if (process.platform === 'darwin') {
    mkdirSync(join(app, 'Contents/MacOS'));
    writeFileSync(join(app, 'Contents/MacOS/rscode'), '');
  }
  if (process.platform === 'linux') writeFileSync(join(root, 'arara-code-rs'), '');
  if (process.platform !== 'darwin') writeFileSync(app, '');
  expect(installedBackgroundExecutable(app)).toBeUndefined();
  await addToolkit(product, process.platform === 'darwin' ? join(app, 'Contents/MacOS') : root);
  vi.stubEnv('ARARA_CODE_EXECUTABLE', '');
  vi.stubEnv('ARARA_VIBES_PROFILE', '');
  delete process.env.ARARA_VIBES_PROFILE;
  const options = backgroundRuntime(join(root, 'dist'), app, false, 'es');
  expect(options?.profile).toMatch(/vibes[/\\]profile$/);
  expect(options?.sessionFile).toBe(codeSessionFile());
  expect(options?.rust).toBe(true);
  expect(backgroundArguments(options!)).toEqual(expect.arrayContaining(['--user-data-dir', options!.profile]));
  expect(backgroundArguments({ executable: '/app' })).toContain(`--user-data-dir=${options!.profile}`);
  vi.stubEnv('ARARA_CODE_EXECUTABLE', '/explicit');
  vi.stubEnv('ARARA_VIBES_PROFILE', join(root, 'isolated'));
  vi.stubEnv('ARARA_VIBES_SESSION_FILE', join(root, 'session.json'));
  expect(backgroundRuntime(root, undefined, true, 'pt')).toMatchObject({ executable: '/explicit', profile: join(root, 'isolated'), sessionFile: join(root, 'session.json'), locale: 'pt', noSandbox: true });
});

it('does not borrow the real account when a test profile is supplied', () => {
  vi.stubEnv('ARARA_CODE_EXECUTABLE', '/explicit');
  vi.stubEnv('ARARA_VIBES_PROFILE', '/isolated');
  vi.stubEnv('ARARA_VIBES_SESSION_FILE', '');
  delete process.env.ARARA_VIBES_SESSION_FILE;
  expect(backgroundRuntime('/unused')?.sessionFile).toBeUndefined();
});

it('starts once and stops only its own process, without trusting an old PID file', async () => {
  const { mkdtempSync, writeFileSync, existsSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'vibes-owned-'));
  const fixture = join(root, 'host.cjs');
  const ready = join(root, 'ready.json');
  writeFileSync(join(root, 'vibes-host.pid'), String(process.pid));
  writeFileSync(fixture, `require('node:fs').writeFileSync(${JSON.stringify(ready)}, JSON.stringify({pid:process.pid, portable:process.env.VSCODE_PORTABLE, hook:process.env.VSCODE_IPC_HOOK_CLI})); setInterval(()=>{},1000);`);
  vi.stubEnv('VSCODE_PORTABLE', root);
  vi.stubEnv('VSCODE_IPC_HOOK_CLI', 'editor.sock');
  const host = new BackgroundHost({ executable: process.execPath, args: [fixture], profile: root, root: join(root, 'workspace') });
  try {
    await Promise.all([host.start(), host.start()]);
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true));
    const first = JSON.parse(readFileSync(ready, 'utf8'));
    expect(first.portable).toBeUndefined(); expect(first.hook).toBeUndefined();
    await host.start();
    expect(JSON.parse(readFileSync(ready, 'utf8')).pid).toBe(first.pid);
    await host.stop();
    expect(() => process.kill(first.pid, 0)).toThrow();
    expect(() => process.kill(process.pid, 0)).not.toThrow();
    await host.stop();
  } finally { await host.stop(); }
});

it('reports a spawn failure and permits another attempt', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const host = new BackgroundHost({ executable: '/missing/arara-code', root: join(mkdtempSync(join(tmpdir(), 'vibes-missing-')), 'workspace') });
  await expect(host.start()).rejects.toThrow();
  await expect(host.start()).rejects.toThrow();
  await host.stop();
});

it('owns the native Linux process instead of a CLI launcher, and validates every installed runtime', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'vibes-native-')));
  mkdirSync(join(root, 'bin')); mkdirSync(join(root, 'resources/app'), { recursive: true });
  const launcher = join(root, 'bin/arara-code-rs');
  const native = join(root, 'arara-code-rs');
  writeFileSync(launcher, ''); writeFileSync(native, '');
  const product = join(root, 'resources/app/product.json');
  writeFileSync(product, JSON.stringify({ companionHostVersion: 1, applicationName: 'arara-code-rs' }));
  expect(installedBackgroundExecutable(launcher, 'linux')).toBeUndefined();
  await addToolkit(join(root, 'resources/app'), root);
  expect(installedBackgroundExecutable(launcher, 'linux')).toBe(native);
  expect(installedBackgroundExecutable(native, 'win32')).toBe(native);
  writeFileSync(product, JSON.stringify({ companionHostVersion: 1, applicationName: 'arara-code' }));
  expect(installedBackgroundExecutable(launcher, 'linux')).toBeUndefined();
  expect(installedBackgroundExecutable(native, 'win32')).toBeUndefined();
  writeFileSync(product, JSON.stringify({ companionHostVersion: 0, applicationName: 'arara-code-rs' }));
  expect(installedBackgroundExecutable(launcher, 'linux')).toBeUndefined();
  writeFileSync(product, JSON.stringify({ companionHostVersion: 1, applicationName: '../other' }));
  expect(installedBackgroundExecutable(launcher, 'linux')).toBeUndefined();
});

it('opens a normal editor on the native activation event without borrowing the hidden profile or environment', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'vibes-activation-'));
  const entry = join(root, 'host.cjs'), result = join(root, 'foreground.json');
  writeFileSync(entry, `if(process.argv.includes('--background-window')){console.log('background-window:activate');setInterval(()=>{},1000)}else{require('node:fs').writeFileSync(${JSON.stringify(result)},JSON.stringify({args:process.argv.slice(2),background:process.env.ARARA_VIBES_BACKGROUND,profile:process.env.ARARA_VIBES_PROFILE,hook:process.env.VSCODE_IPC_HOOK_CLI}))}`);
  vi.stubEnv('ARARA_VIBES_PROFILE', '/hidden'); vi.stubEnv('VSCODE_IPC_HOOK_CLI', 'hidden.sock');
  const host = new BackgroundHost({ executable: process.execPath, args: [entry], profile: join(root, 'hidden'), root });
  try {
    await host.start();
    await vi.waitFor(() => expect(existsSync(result)).toBe(true));
    expect(JSON.parse(readFileSync(result, 'utf8'))).toEqual({ args: ['--new-window'] });
  } finally { await host.stop(); rmSync(root, { recursive: true, force: true }); }
});

it('clears inherited extension-host bootstrap and IPC state before launching either Code process', () => {
  const source = { VSCODE_ESM_ENTRYPOINT: 'extensionHost', VSCODE_IPC_HOOK: 'parent.sock', VSCODE_PID: '42', VSCODE_NLS_CONFIG: '{}', VSCODE_DEV: '1', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require=/parent.cjs', ARARA_VIBES_BACKGROUND: '1', ARARA_VIBES_HOSTS: '/hosts', PATH: '/bin' };
  expect(codeEnvironment(source)).toEqual({ PATH: '/bin' });
  expect(codeEnvironment(source, true, true)).toEqual({ PATH: '/bin', VSCODE_DEV: '1', ARARA_VIBES_BACKGROUND: '1', ARARA_VIBES_HOSTS: '/hosts', ARARA_DISABLE_COMPANION_DOWNLOAD: '1' });
  expect(source.VSCODE_PID).toBe('42');
});
