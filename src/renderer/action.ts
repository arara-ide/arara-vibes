import { t } from '../i18n';
import { ACTION_ERROR_HEADER, type ShellBridge, type ShellErrorCode, type ShellReply } from '../transport';

const genericError = 'Could not complete the action. Try again.';

const messages = {
  INVALID_ACTION: genericError,
  ACTION_FAILED: genericError,
  REQUEST_TOO_LARGE: 'The request is too large.',
  DOCUMENT_LIMIT: 'Too many tabs are loaded. Restart Arara Vibes and try again.',
  HOST_START_FAILED: 'Arara did not start',
  CODE_REQUIRED: 'Open Updates to install or update Arara Code and start the chat.',
  HOST_UNAVAILABLE: 'Could not connect to Arara Code. Try again.',
  HOST_DISCONNECTED: 'The connection to Arara Code was lost. Try again.',
  HOST_MESSAGE_REJECTED: 'Arara Code could not complete the action. Try again.',
  SIGN_IN_FAILED: 'Could not sign in. Try again.',
  SIGN_IN_LINK_FAILED: 'Could not copy the sign-in link. Try again.',
} satisfies Record<ShellErrorCode, string>;

function failureCode(code: unknown): keyof typeof messages {
  return typeof code === 'string' && Object.hasOwn(messages, code) ? code as keyof typeof messages : 'ACTION_FAILED';
}

export function actionErrorMessage(code: ShellErrorCode = 'ACTION_FAILED') { return t(messages[code]); }

export class ActionError extends Error {
  constructor(readonly code: ShellErrorCode = 'ACTION_FAILED') { super(actionErrorMessage(code)); }
}

async function postAction(input: Record<string, unknown>, request: typeof fetch): Promise<ShellReply> {
  const response = await request('action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  if (response.ok) return { status: 200, result: await response.json() };
  return { status: response.status, code: response.headers.get(ACTION_ERROR_HEADER) ?? undefined, result: null };
}

export async function requestAction(input: Record<string, unknown>, bridge?: ShellBridge, request: typeof fetch = fetch): Promise<unknown> {
  let reply: ShellReply;
  try { reply = await (bridge ? bridge.action(input) : postAction(input, request)); }
  catch { throw new ActionError(); }
  if (reply.status !== 200) throw new ActionError(failureCode(reply.code));
  return reply.result;
}
