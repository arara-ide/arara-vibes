import { codeInstallation, rustProduct } from './installation';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { stageProductionExtension } from '../../scripts/launch.mjs';
import { createInterface } from 'node:readline';

export interface BackgroundOptions { executable: string; rust?: boolean; editorExecutable?: string; args?: string[]; editorArgs?: string[]; root?: string; profile?: string; extension?: string; hosts?: string; development?: boolean; sessionFile?: string; noSandbox?: boolean; locale?: string; desktop?: string }
export function codeEnvironment(source: NodeJS.ProcessEnv, development = false, background = false) {
  const env = { ...source };
  for (const key of Object.keys(env)) if (key.startsWith('VSCODE_') || !background && key.startsWith('ARARA_VIBES_') || ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS'].includes(key)) delete env[key];
  if (development) env.VSCODE_DEV = '1';
  if (background) { env.ARARA_VIBES_BACKGROUND = '1'; env.ARARA_DISABLE_COMPANION_DOWNLOAD = '1'; }
  return env;
}
export function configuredLocale(input: string): string | undefined {
  try {
    const json = input.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, value => value.startsWith('"') ? value : '').replace(/,\s*([}\]])/g, '$1');
    const value = JSON.parse(json).locale;
    return typeof value === 'string' && /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(value) ? value : undefined;
  } catch { return; }
}
export function codeLocale(): string | undefined {
  try { return configuredLocale(readFileSync(join(process.env.VSCODE_PORTABLE ?? join(homedir(), '.arara-code'), 'argv.json'), 'utf8')); } catch { return; }
}
export const backgroundProfile = () => process.env.ARARA_VIBES_PROFILE ?? join(homedir(), '.arara/vibes/profile');
export const backgroundRoot = (options: Pick<BackgroundOptions, 'root'>, home = homedir()) => options.root ?? join(home, '.arara', 'workspace');
export function codeSessionFile(): string {
  const base = process.env.VSCODE_PORTABLE ? join(process.env.VSCODE_PORTABLE, 'user-data') : join(process.platform === 'darwin' ? join(homedir(), 'Library/Application Support') : process.platform === 'win32' ? process.env.APPDATA ?? homedir() : process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'Arara Code');
  return join(base, 'User/arara-session.json');
}
export function backgroundArguments(options: BackgroundOptions): string[] {
  const environment = { ARARA_VIBES_BACKGROUND: '1', ...(options.locale ? { ARARA_VIBES_LOCALE: options.locale } : {}), ...(options.sessionFile ? { ARARA_VIBES_SESSION_FILE: options.sessionFile } : {}), ...(options.hosts ? { ARARA_VIBES_HOSTS: options.hosts } : {}), ...(options.desktop ? { ARARA_DESKTOP_EXECUTABLE: options.desktop } : {}) };
  const profile = options.profile ?? backgroundProfile();
  const flags = options.rust
    ? ['--user-data-dir', profile, '--shared-data-dir', join(profile, 'shared'), ...(options.locale ? ['--locale', options.locale] : [])]
    : ['--no-cached-data', ...(options.noSandbox ? ['--no-sandbox'] : []), '--skip-welcome', '--skip-release-notes', ...(options.locale ? [`--locale=${options.locale}`] : []), `--user-data-dir=${profile}`];
  return [...(options.args ?? []), backgroundRoot(options), '--new-window', '--background-window', ...flags,
    '--disable-workspace-trust', '--disable-extension=arara.arara-orchestra', '--disable-extension=arara.arara-bot',
    `--extensionEnvironment=${JSON.stringify(environment)}`,
    ...(options.extension ? [`--extensionDevelopmentPath=${options.extension}`] : []),
  ];
}
export function backgroundRuntime(directory: string, installed?: string, noSandbox = false, fallbackLocale?: string): BackgroundOptions | undefined {
  const locale = codeLocale() ?? fallbackLocale;
  const profile = backgroundProfile();
  const sessionFile = process.env.ARARA_VIBES_SESSION_FILE ?? (process.env.ARARA_VIBES_PROFILE ? undefined : codeSessionFile());
  const shared = { noSandbox, locale, profile, sessionFile, root: process.env.ARARA_VIBES_ROOT, hosts: process.env.ARARA_VIBES_HOSTS };
  if (process.env.ARARA_CODE_EXECUTABLE) return { ...shared, executable: process.env.ARARA_CODE_EXECUTABLE, args: process.env.ARARA_CODE_ARGS ? JSON.parse(process.env.ARARA_CODE_ARGS) as string[] : undefined, development: process.env.ARARA_CODE_DEVELOPMENT === '1' };
  const workspace = resolve(directory, '../..');
  const target = join(workspace, rustProduct, '.work/rscode/native/target');
  const binary = process.platform === 'win32' ? 'rscode.exe' : 'rscode';
  const executable = process.env.ARARA_RS_BINARY || ['debug', 'release'].map(mode => join(target, mode, binary)).find(file => existsSync(file));
  const extension = process.env.ARARA_AI_EXTENSION_PATH ?? join(workspace, 'arara-ai');
  if (executable && existsSync(join(extension, 'dist/extension.js'))) {
    return { ...shared, executable, extension, rust: true, development: true };
  }
  const packaged = installed && installedBackgroundExecutable(installed);
  return packaged ? { ...shared, executable: packaged, rust: true } : undefined;
}
export async function prepareBackgroundRuntime(options: BackgroundOptions, destination = join(homedir(), '.arara/vibes/runtime/production/arara-ai'), provider = options.extension ? resolve(options.extension, '../arara-code/scripts/apply-environment.cjs') : ''): Promise<BackgroundOptions> {
  if (!options.development || !options.extension || process.env.ARARA_AI_EXTENSION_PATH) return options;
  return { ...options, extension: await stageProductionExtension(options.extension, destination, provider) };
}
export function installedBackgroundExecutable(installed: string, platform = process.platform): string | undefined {
  const installation = codeInstallation(installed, platform);
  if (installation?.product.companionHostVersion !== 1 || installation.product.applicationName !== rustProduct) return;
  const { location, appRoot } = installation;
  const binary = platform === 'win32' ? location : platform === 'darwin' ? join(location, 'Contents/MacOS/rscode') : resolve(appRoot, '../..', rustProduct);
  const toolkit = join(appRoot, 'extensions/arara.arara-ai');
  const files = [binary, resolve(binary, '..', platform === 'win32' ? 'bun.exe' : 'bun'), join(toolkit, 'package.json'), join(toolkit, 'dist/extension.js')];
  try {
    if (files.every(file => statSync(file).isFile())) return binary;
  } catch { return; }
}

export class BackgroundHost {
  private child?: ChildProcess;
  private starting?: Promise<void>;
  private opening?: Promise<void>;
  constructor(private readonly options: BackgroundOptions, private readonly report: (output: string) => void = () => {}) {}
  get pid() { return this.child?.pid; }
  start(): Promise<void> {
    if (this.starting) return this.starting;
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) return Promise.resolve();
    this.starting = new Promise<void>((resolve, reject) => {
      const env = codeEnvironment(process.env, !this.options.rust && this.options.development, true);
      mkdirSync(backgroundRoot(this.options), { recursive: true, mode: 0o700 });
      const child = spawn(this.options.executable, backgroundArguments(this.options), { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const output = createInterface({ input: child.stdout! });
      output.on('line', line => {
        if (this.child === child && line === 'background-window:activate') void this.openEditor().catch(error => process.stderr.write(`Editor launch failed: ${String(error)}\n`));
        else this.report(`${line}\n`);
      });
      child.stderr!.on('data', data => this.report(String(data)));
      child.once('close', () => output.close());
      this.child = child;
      child.once('error', error => { if (this.child === child) this.child = undefined; reject(error); });
      child.once('exit', () => { if (this.child === child) this.child = undefined; });
      child.once('spawn', () => { child.unref(); resolve(); });
    }).finally(() => { this.starting = undefined; });
    return this.starting;
  }
  private openEditor(): Promise<void> {
    if (this.opening) return this.opening;
    this.opening = new Promise<void>((resolve, reject) => {
      const env = codeEnvironment(process.env, !this.options.rust && this.options.development);
      const child = spawn(this.options.editorExecutable ?? this.options.executable, [...(this.options.editorArgs ?? this.options.args ?? []), '--new-window', ...(this.options.noSandbox ? ['--no-sandbox'] : [])], { env, detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    }).finally(() => { this.opening = undefined; });
    return this.opening;
  }
  async stop(): Promise<void> {
    await this.starting?.catch(() => undefined);
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 2000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.kill();
    });
  }
}
