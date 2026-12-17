import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { buildSync } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'vibes-rust-'));
const bundle = join(scratch, 'host.cjs');
buildSync({ stdin: { contents: "export * from './src/host/background'; export * from './src/host/connection';", resolveDir: root }, outfile: bundle, bundle: true, platform: 'node' });
const { BackgroundHost, HostConnection, backgroundRuntime, prepareBackgroundRuntime } = createRequire(import.meta.url)(bundle);
for (const key of ['ARARA_CODE_EXECUTABLE', 'ARARA_AI_EXTENSION_PATH', 'ARARA_VIBES_SESSION_FILE', 'VSCODE_PORTABLE']) delete process.env[key];
Object.assign(process.env, { HOME: scratch, USERPROFILE: scratch, XDG_CONFIG_HOME: join(scratch, 'config'), XDG_CACHE_HOME: join(scratch, 'cache'), XDG_DATA_HOME: join(scratch, 'data'), ARARA_VIBES_ROOT: join(scratch, 'workspace'), ARARA_VIBES_HOSTS: join(scratch, 'hosts'), ARARA_VIBES_PROFILE: join(scratch, 'profile'), ARARA_VIBES_DISABLE_UPDATES: '1' });
const options = backgroundRuntime(join(root, 'dist'), undefined, false, 'pt-BR');
assert.ok(options?.rust, 'Build the Arara Code RS host first');
const prepared = await prepareBackgroundRuntime(options, join(scratch, 'arara-ai'));
const host = new BackgroundHost(prepared);
let catalog;
const connection = new HostConnection(event => {
  if (event.type === 'hello') catalog = event;
});
try {
  await host.start();
  const deadline = Date.now() + 60000;
  let info;
  while (host.pid && !info && Date.now() < deadline) {
    await wait(250);
    [info] = await connection.discover();
  }
  assert.ok(info, 'Rust host did not publish the toolkit');
  assert.equal(info.background, true);
  assert.equal(info.workspace, 'workspace');
  assert.equal(info.allowed, true);
  assert.equal(info.signedIn, false);
  assert.match(info.locale, /^pt/);
  assert.ok(await connection.connect(info.id));
  while (!catalog && Date.now() < deadline) await wait(100);
  assert.ok(catalog?.surfaces.some(surface => surface.id === 'settings'), 'Missing Arara AI settings');
  assert.ok(catalog.platforms.some(platform => platform.id === 'codex'), 'Missing Codex platform');
  if (process.platform === 'darwin') {
    const result = execFileSync('swift', ['-e', `
import AppKit
let pid = Int(CommandLine.arguments[1])!
let list = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as! [[String: Any]]
print(list.filter { ($0[kCGWindowOwnerPID as String] as? Int) == pid }.count)
print(NSRunningApplication(processIdentifier: pid_t(pid))?.activationPolicy == .accessory)
`, String(host.pid)], { encoding: 'utf8' });
    assert.equal(result.trim(), '0\ntrue');
  }
} finally {
  await connection.shutdown();
  connection.disconnect();
  await host.stop();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.stdout.write('PASS: Arara Code RS started hidden and connected to the original Arara AI toolkit\n');
