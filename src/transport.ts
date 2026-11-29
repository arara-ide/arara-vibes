export const ACTION_CHANNEL = 'arara-vibes:action';
export const ACTION_ERROR_HEADER = 'X-Arara-Vibes-Error';
export interface ShellReply { status: number; result: unknown; code?: string }
export interface ShellBridge { action(input: Record<string, unknown>): Promise<ShellReply> }

export type ShellErrorCode = 'INVALID_ACTION' | 'REQUEST_TOO_LARGE' | 'DOCUMENT_LIMIT' | 'ACTION_FAILED'
  | 'HOST_START_FAILED' | 'CODE_REQUIRED' | 'HOST_UNAVAILABLE' | 'HOST_DISCONNECTED'
  | 'HOST_MESSAGE_REJECTED' | 'SIGN_IN_FAILED' | 'SIGN_IN_LINK_FAILED';

export class ShellError extends Error {
  constructor(readonly code: ShellErrorCode) { super(code); }
}
