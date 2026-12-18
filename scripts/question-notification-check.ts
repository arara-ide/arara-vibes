import assert from 'node:assert/strict';
import { app, Notification } from 'electron';
import { createQuestionNotices } from '../src/main/questionNotices';

app.setPath('userData', process.argv[3]);

void app.whenReady().then(async () => {
  assert.ok(Notification.isSupported(), 'This desktop does not support native notifications');
  const clicked = Promise.withResolvers<unknown>();
  const deadline = setTimeout(() => clicked.reject(new Error('Electron did not emit show for the native notification')), 12000);
  const notices = createQuestionNotices(async () => false, body => {
    const notice = new Notification({ title: 'Arara Vibes', body });
    notice.once('failed', (_event, reason) => clicked.reject(new Error(reason)));
    notice.once('show', () => notice.emit('click'));
    return notice;
  }, target => clicked.resolve(target));
  try {
    await notices.receive({
      type: 'questionNotice', surface: 'fixture-tab', conversation: 'fixture-conversation',
      questionIds: ['fixture-question'], body: 'Native notification test',
    });
    assert.deepEqual(await clicked.promise, {
      surface: 'fixture-tab', conversation: 'fixture-conversation', questionIds: ['fixture-question'],
    });
    console.log('PASS: Electron showed the Vibes notification and returned the exact click destination');
    app.exit(0);
  } finally {
    clearTimeout(deadline);
  }
}).catch(error => { console.error(error); app.exit(1); });
