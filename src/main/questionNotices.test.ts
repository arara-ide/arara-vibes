import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createQuestionNotices } from './questionNotices';

const notice = { type: 'questionNotice', surface: 'tab-2', conversation: 'conversation-2', questionIds: ['question-2'], body: 'A question is waiting.' };

function fixture(visible: boolean) {
  const toast = Object.assign(new EventEmitter(), { show: vi.fn(), close: vi.fn() });
  const showing = vi.fn(async () => visible);
  const create = vi.fn(() => toast);
  const reveal = vi.fn();
  return { showing, create, reveal, toast, notices: createQuestionNotices(showing, create, reveal) };
}

it('keeps the native notice quiet when its tab is already visible', async () => {
  const f = fixture(true);
  await f.notices.receive(notice);
  expect(f.showing).toHaveBeenCalledExactlyOnceWith('tab-2');
  expect(f.create).not.toHaveBeenCalled();
});

it('routes a click to the exact tab and conversation without its notice text', async () => {
  const f = fixture(false);
  await f.notices.receive(notice);
  expect(f.create).toHaveBeenCalledExactlyOnceWith(notice.body);
  expect(f.toast.show).toHaveBeenCalledOnce();
  await f.notices.receive({ type: 'hello' });
  f.toast.emit('click');
  expect(f.reveal).toHaveBeenCalledExactlyOnceWith({ surface: 'tab-2', conversation: 'conversation-2', questionIds: ['question-2'] });
});

it('discards invalid events and notices from a previous host', async () => {
  const f = fixture(false);
  await f.notices.receive({ ...notice, questionIds: [] });
  expect(f.create).not.toHaveBeenCalled();
  await f.notices.receive(notice);
  await f.notices.receive({ type: 'disconnected' });
  expect(f.toast.close).toHaveBeenCalledOnce();
  f.toast.emit('click');
  expect(f.reveal).not.toHaveBeenCalled();
});

it('closes exactly the resolved group and rejects stale clicks and duplicate deliveries', async () => {
  const toasts = Array.from({ length: 3 }, () => Object.assign(new EventEmitter(), { show: vi.fn(), close: vi.fn() }));
  const reveal = vi.fn();
  let count = 0;
  const notices = createQuestionNotices(async () => false, () => toasts[count++], reveal);
  const group = { ...notice, questionIds: ['first', 'second'] };
  const neighbor = { ...notice, surface: 'tab-3' };
  await notices.receive(group);
  await notices.receive(group);
  await notices.receive(notice);
  await notices.receive(neighbor);
  expect(count).toBe(3);
  const closed = { ...group, body: undefined, closed: true };
  await notices.receive({ ...closed, conversation: 'other' });
  await notices.receive({ ...closed, questionIds: ['first'] });
  expect(toasts[0].close).not.toHaveBeenCalled();
  await notices.receive(closed);
  await notices.receive(closed);
  expect(toasts[0].close).toHaveBeenCalledOnce();
  expect(toasts[1].close).not.toHaveBeenCalled();
  expect(toasts[2].close).not.toHaveBeenCalled();
  toasts[0].emit('click');
  expect(reveal).not.toHaveBeenCalled();
  toasts[1].emit('click');
  expect(reveal).toHaveBeenCalledExactlyOnceWith({ surface: notice.surface, conversation: notice.conversation, questionIds: notice.questionIds });
  await notices.receive({ type: 'hostChanging' });
  expect(toasts[2].close).toHaveBeenCalledOnce();
});

it('does not recreate a notification resolved while checking tab visibility', async () => {
  const f = fixture(false);
  let finish!: (value: boolean) => void;
  f.showing.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const delivery = f.notices.receive(notice);
  await f.notices.receive({ ...notice, closed: true, body: undefined });
  finish(false);
  await delivery;
  expect(f.create).not.toHaveBeenCalled();
  await f.notices.receive(notice);
  expect(f.toast.show).toHaveBeenCalledOnce();
});
