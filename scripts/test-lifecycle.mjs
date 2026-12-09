import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '..');
const source = process.env.ARARA_VIBES_SOURCE ?? resolve(root, '../arara-code/.work/vscodium/vscode');
const executable = process.env.ARARA_ELECTRON_PATH ?? join(source, '.build/electron', process.platform === 'darwin' ? 'Arara Code.app/Contents/MacOS/Arara Code' : process.platform === 'win32' ? 'Arara Code.exe' : 'arara-code');
const scratch = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'vibes-lifecycle-'));
const home = join(scratch, 'home');
const workspace = join(scratch, 'workspace');
const appProfile = join(scratch, 'vibes');
const hostDirectory = join(scratch, 'hosts');
const hostProfile = join(scratch, 'host-profile');
const obsolete = 'b'.repeat(64);
const obsoleteHost = join(appProfile, 'runtime', 'mac-host', obsolete);
const obsoleteCache = join(hostProfile, 'CachedData');
for (const directory of [home, workspace, appProfile]) mkdirSync(directory, { recursive: true });
if (process.platform === 'darwin') {
  for (const directory of [obsoleteHost, obsoleteCache, join(hostProfile, 'User')]) mkdirSync(directory, { recursive: true });
  writeFileSync(join(obsoleteHost, 'identity'), obsolete);
  writeFileSync(join(obsoleteCache, 'old-cache'), 'compiled code');
  writeFileSync(join(hostProfile, 'User', 'fixture.state'), 'user data');
}
writeFileSync(join(appProfile, 'preferences.json'), JSON.stringify({ onboarded: true, launchAtLogin: false, showInBar: false }));
const base = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'config'), XDG_CONFIG_HOME: join(home, 'config'), XDG_CACHE_HOME: join(home, 'cache'), XDG_DATA_HOME: join(home, 'data'), ARARA_DISABLE_COMPANION_DOWNLOAD: '1', ARARA_VIBES_DISABLE_UPDATES: '1', VSCODE_DEV: '1' };
for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'VSCODE_PORTABLE', 'VSCODE_IPC_HOOK_CLI', 'ARARA_VIBES_BACKGROUND', 'ARARA_CODE_EXECUTABLE', 'ARARA_CODE_ARGS', 'ARARA_AI_EXTENSION_PATH']) delete base[key];
function publishFixtureHost(directory) {
  const { createServer } = require('node:http');
  const { randomBytes } = require('node:crypto');
  const { mkdirSync, writeFileSync } = require('node:fs');
  const { join } = require('node:path');
  const token = randomBytes(32).toString('hex');
  const server = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(401).end();
    if (request.url === '/status') return response.end(JSON.stringify({ protocol: 1, workspace: 'Fixture', locale: 'en', allowed: true, signedIn: false, background: true, theme: {}, logo: '' }));
    if (request.url === '/events') return response.writeHead(200, { 'Content-Type': 'text/event-stream' }).write('data: {"type":"keepAwake","enabled":false}\n\n');
    return response.writeHead(204).end();
  });
  server.listen(0, '127.0.0.1', () => {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'fixture.json'), JSON.stringify({ protocol: 1, pid: process.pid, token, port: server.address().port }), { mode: 0o600 });
  });
}
const probe = name => {
  const entry = join(scratch, `${name}.cjs`);
  writeFileSync(entry, `const {app}=require('electron');const fs=require('node:fs');const records=[];const save=()=>fs.writeFileSync(${JSON.stringify(join(scratch, `${name}.json`))},JSON.stringify({pid:process.pid,dock:process.platform==='darwin'?app.dock.isVisible():null,windows:records}));app.on('browser-window-created',(_event,window)=>{const record={visible:window.isVisible(),focused:window.isFocused()};records.push(record);save();window.on('show',()=>{record.visible=true;save()});window.on('focus',()=>{record.focused=true;save()})});${name === 'activation-background' ? `setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(scratch, 'activate'))})){fs.unlinkSync(${JSON.stringify(join(scratch, 'activate'))});app.emit('activate',{},false)}},50);` : ''}require(${JSON.stringify(join(source, 'out/main.js'))});`);
  return entry;
};
const backgroundEntry = probe('background');
if (process.platform === 'darwin') {
  const entry = readFileSync(backgroundEntry, 'utf8');
  writeFileSync(backgroundEntry, `(${publishFixtureHost})(${JSON.stringify(hostDirectory)});\n${entry}`);
}
const editorEntry = probe('editor');
const quit = join(scratch, 'quit');
const harness = join(scratch, 'vibes.cjs');
writeFileSync(harness, `const {app}=require('electron');const fs=require('node:fs');app.setPath('userData',${JSON.stringify(appProfile)});const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(quit)})){clearInterval(timer);app.quit();setImmediate(()=>app.quit())}},50);require(${JSON.stringify(join(root, 'dist/main.cjs'))});`);
const args = ['--disable-extensions', '--password-store=basic', ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), `--extensions-dir=${join(scratch, 'extensions')}`];
const env = { ...base, ARARA_CODE_EXECUTABLE: executable, ARARA_CODE_ARGS: JSON.stringify([backgroundEntry, ...args]), ARARA_CODE_DEVELOPMENT: '1', ARARA_VIBES_ROOT: workspace, ARARA_VIBES_PROFILE: hostProfile, ARARA_VIBES_HOSTS: hostDirectory };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const wait = async (predicate, message, timeout = 30000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(message);
};
const state = name => { try { return JSON.parse(readFileSync(join(scratch, `${name}.json`), 'utf8')); } catch { return undefined; } };
let vibes, editor;
try {
  assert.ok(existsSync(executable), 'Native Arara Code runtime is required');
  if (process.platform === 'darwin') {
    const bundle = join(scratch, 'background-module.cjs');
    writeFileSync(bundle, buildSync({ stdin: { contents: "export { BackgroundHost } from './src/host/background';", resolveDir: root }, bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text);
    const { BackgroundHost } = require(bundle);
    const original = { ...process.env };
    Object.assign(process.env, base);
    const host = new BackgroundHost({ executable, args: [probe('activation-background'), ...args], editorArgs: [probe('activation-editor'), workspace, '--no-sandbox', ...args, `--user-data-dir=${join(scratch, 'activation-editor-profile')}`], root: workspace, profile: join(scratch, 'activation-host-profile'), development: true, noSandbox: true });
    try {
      await host.start();
      await wait(() => state('activation-background')?.windows.length, 'Activation host did not start');
      writeFileSync(join(scratch, 'activate'), '');
      await wait(() => state('activation-editor')?.windows.some(window => window.visible), 'Reactivating the hidden app did not open the independent editor');
      assert.notEqual(state('activation-editor').pid, state('activation-background').pid);
      assert.ok(state('activation-background').windows.every(window => !window.visible && !window.focused));
      process.stdout.write('PASS: native macOS reactivation opens the independent editor through the owning Vibes host\n');
    } finally {
      await host.stop();
      const foreground = state('activation-editor');
      if (foreground && alive(foreground.pid)) process.kill(foreground.pid);
      for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
      Object.assign(process.env, original);
    }
  }
  vibes = spawn(require('electron'), [harness, '--hidden', '--no-sandbox'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [vibes.stdout, vibes.stderr]) stream.on('data', chunk => { output += chunk; });
  await wait(() => { if (vibes.exitCode !== null) throw new Error(output); return state('background')?.windows.length; }, 'Vibes did not start its native host');
  assert.ok(state('background').windows.every(window => !window.visible && !window.focused));
  if (process.platform === 'darwin') {
    assert.equal(state('background').dock, false, 'The background host must stay out of the Dock');
    await wait(() => !existsSync(obsoleteHost) && !existsSync(obsoleteCache), 'Connecting to the background host did not clear obsolete data');
    assert.equal(readFileSync(join(hostProfile, 'User', 'fixture.state'), 'utf8'), 'user data');
    process.stdout.write('PASS: Vibes clears old runtime data after authenticated connection and preserves the user profile\n');
  }
  const backgroundPid = state('background').pid;
  editor = spawn(executable, [editorEntry, workspace, '--new-window', '--no-sandbox', '--skip-welcome', '--skip-release-notes', ...args, `--user-data-dir=${join(scratch, 'editor-profile')}`], { env: base, stdio: 'ignore' });
  await wait(() => state('editor')?.windows.some(window => window.visible), 'Arara Code could not open beside Vibes');
  assert.notEqual(state('editor').pid, backgroundPid);
  assert.ok(state('background').windows.every(window => !window.visible && !window.focused));
  writeFileSync(quit, '');
  await wait(() => vibes.exitCode !== null, 'Vibes did not finish quitting');
  assert.equal(vibes.exitCode, 0, output);
  await wait(() => !alive(backgroundPid), 'Vibes left its native host alive after quit');
  assert.ok(alive(state('editor').pid), 'Quitting Vibes stopped the independent editor');
  const next = spawn(executable, [editorEntry, '--new-window', '--no-sandbox', ...args, `--user-data-dir=${join(scratch, 'editor-profile')}`], { env: base, stdio: 'ignore' });
  await wait(() => state('editor')?.windows.filter(window => window.visible).length >= 2, 'A new Arara Code window could not open after Vibes quit');
  if (next.exitCode === null) next.kill();
  process.stdout.write('PASS: hidden Vibes host without a Dock icon, independent editor, repeated quit without orphan host, and new editor window after quit\n');
} catch (error) {
  process.stderr.write(`Diagnostics: ${scratch}\n`);
  throw error;
} finally {
  if (vibes && vibes.exitCode === null) vibes.kill();
  if (editor && editor.exitCode === null) editor.kill();
  const background = state('background');
  if (background && alive(background.pid)) process.kill(background.pid);
}
