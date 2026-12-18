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
