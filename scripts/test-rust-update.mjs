import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const electron = createRequire(import.meta.url)('electron');
const [dmg, previous, version, active] = process.argv.slice(2);
assert.equal(process.platform, 'darwin');
assert.ok(dmg && existsSync(dmg) && previous && existsSync(previous) && /^\d+\.\d+\.\d+$/.test(version), 'Expected new DMG, previous RS bundle and new version');

async function run(home, dmg, version, reuse, running) {
  const { app, BrowserWindow, dialog } = require('electron');
  const { join } = require('node:path');
  const fs = require('node:fs');
  const assert = require('node:assert/strict');
  const wait = require('node:timers/promises').setTimeout;
  const applications = join(home, 'Applications');
  const destination = join(applications, 'Arara Code RS.app');
  const appRoot = join(destination, 'Contents/Resources/app');
  const runtime = require(join(home, 'dist/companion.cjs'));
  const { installedCompanion, installMacDmg } = runtime;
  let confirmed = false;
  let downloaded = 0;
  let prompts = 0;
  let failure;
  runtime.installedCompanion = product => {
    assert.equal(product, 'arara-code-rs');
    return installedCompanion(product, 'darwin', home, {}, path => path.startsWith(applications + '/') && fs.existsSync(path));
  };
  runtime.latestCompanion = async product => { assert.equal(product, 'arara-code-rs'); return version; };
  runtime.prepareCompanion = async (product, options) => {
    downloaded++;
    assert.ok(confirmed);
    assert.equal(product, 'arara-code-rs');
    assert.equal(options.version, version);
    return dmg;
  };
  runtime.installMacDmg = async (file, product, options) => {
    assert.equal(file, dmg);
    assert.equal(product, 'arara-code-rs');
    assert.equal(options.open, false);
    if (options.appRoot) assert.equal(options.appRoot, fs.realpathSync(appRoot));
    try {
      return await installMacDmg(file, product, { ...options, home, appRoot, tmpdir: home, allowUnnotarized: true });
    } catch (error) { failure = error; throw error; }
  };
  dialog.showMessageBox = async () => ({ response: ++prompts === 1 ? 1 : (confirmed = true, 0) });
  app.setPath('userData', join(home, 'shell'));
  require(join(home, 'dist/main.cjs'));
  await app.whenReady();
  const until = async expression => {
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      if (failure) throw failure;
      const win = BrowserWindow.getAllWindows()[0];
      if (win && await win.webContents.executeJavaScript(expression).catch(() => false)) return;
      await wait(150);
    }
    throw Error('Timeout: ' + expression);
  };
  const connected = "document.getElementById('signin')?.hidden === false && document.getElementById('recover')?.hidden === true";
  const before = [];
  if (running && !reuse) {
    await until(connected);
    before.push(...await runtime.macAppPids(fs.realpathSync(destination)));
    assert.ok(before.length >= 2);
    await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript("document.getElementById('updates-open').click()");
  }
  if (!reuse) {
    const available = "!document.getElementById('update').hidden && document.getElementById('install-update-arara-code')?.disabled===false";
    await until(available);
    const click = "document.getElementById('install-update-arara-code').click()";
    const win = BrowserWindow.getAllWindows()[0];
    await win.webContents.executeJavaScript(click);
    await until(available);
    assert.equal(prompts, 1);
    assert.equal(downloaded, 0);
    await win.webContents.executeJavaScript(click);
  }
  if (before.length) {
    await until(`document.querySelector('[data-product=arara-code] p')?.textContent.includes(${JSON.stringify(version)})`);
    for (const pid of before) assert.throws(() => process.kill(pid, 0));
  }
  await until(connected);
  assert.equal(downloaded, reuse ? 0 : 1);
  assert.equal(prompts, reuse ? 0 : 2);
  const pids = await runtime.macAppPids(fs.realpathSync(destination));
  const binary = join(destination, 'Contents/MacOS/rscode');
  const commands = pids.map(pid => require('node:child_process').execFileSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' }).trim());
  assert.equal(commands.filter(command => command === binary).length, 1);
  assert.equal(fs.readdirSync(join(home, 'hosts')).filter(file => file.endsWith('.json')).length, 1);
  fs.writeFileSync(join(home, 'passed-' + reuse), '');
  process.stdout.write('PASS: ' + (reuse ? 'existing RS reused' : 'cancel, install and connect') + '\n');
  app.quit();
}

for (const source of [undefined, previous, ...(active ? [active] : [])]) {
  const home = mkdtempSync('/private/tmp/vibes-rs-install-');
  const applications = join(home, 'Applications');
  const code = join(applications, 'Arara Code.app');
  const rs = join(applications, 'Arara Code RS.app');
  const profile = join(home, 'profile');
  cpSync(join(root, 'dist'), join(home, 'dist'), { recursive: true });
  const harness = join(home, 'run.cjs');
  for (const folder of [code, profile, join(home, 'shell')]) mkdirSync(folder, { recursive: true });
  if (source) execFileSync('/bin/cp', ['-cR', resolve(source), rs]);
  writeFileSync(join(code, 'marker'), 'untouched');
  writeFileSync(join(profile, 'marker'), 'preserved');
  writeFileSync(join(home, 'shell/preferences.json'), JSON.stringify({ onboarded: true, launchAtLogin: false, showInBar: false, splash: false }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, ARARA_VIBES_ROOT: join(home, 'workspace'), ARARA_VIBES_HOSTS: join(home, 'hosts'), ARARA_VIBES_PROFILE: profile, ARARA_VIBES_DISABLE_UPDATES: '1' };
  for (const key of ['ARARA_DISABLE_COMPANION_DOWNLOAD', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'ARARA_AI_EXTENSION_PATH', 'ARARA_CODE_EXECUTABLE', 'ARARA_RS_BINARY', 'ARARA_VIBES_SESSION_FILE', 'VSCODE_PORTABLE']) delete env[key];
  process.stdout.write('Testing ' + (!source ? 'missing RS' : source === previous ? 'old RS' : 'running RS') + ' in ' + home + '\n');
  for (const reuse of [false, true]) {
    writeFileSync(harness, '(' + run.toString() + ')(...' + JSON.stringify([home, resolve(dmg), version, reuse, !!active && source === active]) + ').catch(error=>{console.error(error);process.exitCode=1;require("electron").app.quit()})');
    execFileSync(electron, [harness, '--hidden', '--no-sandbox'], { env, stdio: 'inherit', timeout: 130000 });
    assert.ok(existsSync(join(home, 'passed-' + reuse)));
    assert.equal(readFileSync(join(code, 'marker'), 'utf8'), 'untouched');
    assert.equal(readFileSync(join(profile, 'marker'), 'utf8'), 'preserved');
    assert.equal(JSON.parse(readFileSync(join(rs, 'Contents/Resources/app/product.json'), 'utf8')).version, version);
    assert.deepEqual(readdirSync(applications).filter(name => name.startsWith('.arara-install-')), []);
  }
  execFileSync('/bin/rm', ['-rf', home]);
}
