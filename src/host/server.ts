import { createServer, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { UpdatesState, UpdateProduct } from '../main/updates';
import { HostConnection } from './connection';
import { isMacPrivacyPane, type MacPrivacyPane } from '../macPrivacy';
import { ACTION_ERROR_HEADER, ShellError, type ShellErrorCode, type ShellReply } from '../transport';

const requestLimit = 24 * 1024 * 1024;
const rejected = (status: number, code: ShellErrorCode, result: unknown = null): ShellReply => ({ status, result, code });
function sendReply(response: ServerResponse, reply: ShellReply) {
  if (reply.code) response.setHeader(ACTION_ERROR_HEADER, reply.code);
  response.setHeader('Content-Type', 'application/json');
  response.writeHead(reply.status).end(JSON.stringify(reply.result));
}

const actionFailures = new Map<string, ShellErrorCode>([
  ['startHost', 'HOST_START_FAILED'], ['connect', 'HOST_UNAVAILABLE'], ['message', 'HOST_MESSAGE_REJECTED'],
  ['signIn', 'SIGN_IN_FAILED'], ['copySignInLink', 'SIGN_IN_LINK_FAILED'],
]);

export interface ShellActions { run(action: string): Promise<unknown>; state(): { pinned: boolean; expanded: boolean; glass?: boolean; update?: string; updates?: UpdatesState }; locale: string; preferences?(update?: unknown): Promise<unknown>; checkUpdates?(): Promise<unknown>; installUpdate?(product?: UpdateProduct): Promise<unknown>; copyText?(text: string): void; openMacPrivacy?(pane: MacPrivacyPane): Promise<unknown>; shortcutRecording?(recording: boolean): void; hostEvent?(event: Record<string, unknown>): void }
export async function startShell(directory: string, actions: ShellActions) {
  const secret = randomBytes(24).toString('hex');
  const prefix = `/${secret}/`;
  const listeners = new Set<ServerResponse>();
  const documents = new Map<string, { path: string; html: string }>();
  const emit = (message: Record<string, unknown>) => {
    for (const listener of listeners) {
      if (listener.writableLength > 24 * 1024 * 1024) listener.destroy();
      else listener.write(`data: ${JSON.stringify(message)}\n\n`);
    }
  };
  const connection = new HostConnection(message => { actions.hostEvent?.(message); emit(message); });
  const dispatch = async (value: unknown): Promise<ShellReply> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return rejected(400, 'INVALID_ACTION');
    const input = value as { action: string; key?: string; id?: string; message?: Record<string, unknown>; html?: string; text?: unknown };
    try {
      if (Buffer.byteLength(JSON.stringify(value)) > requestLimit) return rejected(413, 'REQUEST_TOO_LARGE');
      let result: unknown;
      if (input.action === 'document' && typeof input.html === 'string') { const key = typeof input.key === 'string' ? input.key : 'default'; if (!documents.has(key) && documents.size >= 128) return rejected(429, 'DOCUMENT_LIMIT'); const document = { path: `document-${randomBytes(16).toString('hex')}`, html: input.html }; documents.set(key, document); result = document.path; }
      else if (input.action === 'discover') result = await connection.discover();
      else if (input.action === 'connect' && typeof input.id === 'string') result = await connection.connect(input.id);
      else if (input.action === 'message' && input.message && typeof input.message === 'object') result = await connection.send(input.message);
      else if (input.action === 'preferences' && actions.preferences) { result = await actions.preferences((input as { preferences?: unknown }).preferences); emit({ type: 'preferences', preferences: result }); }
      else if (input.action === 'shortcutRecording' && actions.shortcutRecording) actions.shortcutRecording((input as { recording?: unknown }).recording === true);
      else if (input.action === 'copySignInLink') await connection.copySignInLink();
      else if (input.action === 'copyText' && actions.copyText && typeof input.text === 'string') actions.copyText(input.text);
      else if (input.action === 'openMacPrivacy' && actions.openMacPrivacy) {
        const pane = (input as { pane?: unknown }).pane;
        if (!isMacPrivacyPane(pane)) return rejected(400, 'INVALID_ACTION');
        await actions.openMacPrivacy(pane);
      }
      else if (input.action === 'checkUpdates' && actions.checkUpdates) result = await actions.checkUpdates();
      else if (input.action === 'installUpdate' && actions.installUpdate) {
        const product = (input as { product?: unknown }).product;
        if (product !== undefined && product !== 'arara-code' && product !== 'arara-vibes') return rejected(400, 'INVALID_ACTION');
        result = await actions.installUpdate(product);
      }
      else if (input.action === 'signIn') result = await connection.signIn();
      else if (input.action === 'disconnect') { connection.disconnect(); actions.hostEvent?.({ type: 'disconnected' }); }
      else if (['expand', 'hide', 'startHost'].includes(input.action)) { result = await actions.run(input.action); emit({ type: 'shell', ...actions.state() }); }
      else return rejected(400, 'INVALID_ACTION');
      return { status: 200, result: result ?? null };
    } catch (error) {
      const code = error instanceof ShellError ? error.code : actionFailures.get(input.action) ?? 'ACTION_FAILED';
      console.error('[Vibes] Shell action failed:', code);
      return rejected(500, code, { error: 'Action failed' });
    }
  };
  let origin = '';
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (request.headers.host !== new URL(origin).host || (request.headers.origin && request.headers.origin !== origin) || !request.url?.startsWith(prefix)) { response.writeHead(403).end(); return; }
    const route = request.url.slice(prefix.length).split('?')[0];
    try {
      if (request.method === 'GET' && route === 'events') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify({ type: 'shell', locale: actions.locale, ...actions.state() })}\n\n`);
        listeners.add(response);
        const timer = setInterval(() => { if (!response.destroyed) response.write(': heartbeat\n\n'); }, 10000);
        response.on('close', () => { clearInterval(timer); listeners.delete(response); }); return;
      }
      if (request.method === 'POST' && route === 'action') {
        if (request.headers['content-type'] !== 'application/json') { response.setHeader(ACTION_ERROR_HEADER, 'INVALID_ACTION'); response.writeHead(415).end(); return; }
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of request) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += buffer.length;
          if (bytes > requestLimit) { response.setHeader(ACTION_ERROR_HEADER, 'REQUEST_TOO_LARGE'); response.writeHead(413).end(); return; }
          chunks.push(buffer);
        }
        let parsed: unknown;
        try { parsed = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); }
        catch { sendReply(response, rejected(400, 'INVALID_ACTION', { error: 'Invalid JSON' })); return; }
        sendReply(response, await dispatch(parsed)); return;
      }
      const document = [...documents.values()].find(item => item.path === route);
      if (request.method === 'GET' && document) { response.setHeader('Content-Type', 'text/html'); response.setHeader('Content-Security-Policy', "frame-ancestors 'self'; base-uri 'none'; form-action 'none'"); response.end(document.html); return; }
      const assets: Record<string, [string, string]> = { '': ['index.html', 'text/html'], 'renderer.js': ['renderer.js', 'text/javascript'], 'shell.css': ['shell.css', 'text/css'], 'tokens.css': ['tokens.css', 'text/css'], 'logo.svg': ['logo.svg', 'image/svg+xml'], 'logo-white.svg': ['logo-white.svg', 'image/svg+xml'], 'logo-animated.svg': ['logo-animated.svg', 'image/svg+xml'], 'icons.svg': ['icons.svg', 'image/svg+xml'] };
      const asset = assets[route];
      if (request.method !== 'GET' || !asset) { response.writeHead(404).end(); return; }
      response.setHeader('Content-Type', asset[1]);
      response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self' about:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      response.end(await readFile(join(directory, asset[0])));
    } catch { if (!response.headersSent) sendReply(response, rejected(500, 'ACTION_FAILED', { error: 'Action failed' })); else response.end(); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing shell address');
  origin = `http://127.0.0.1:${address.port}`;
  return { url: `${origin}${prefix}`, dispatch, emit, shutdown: () => connection.shutdown(), close() { connection.disconnect(); for (const response of listeners) response.end(); server.close(); server.closeAllConnections(); } };
}
