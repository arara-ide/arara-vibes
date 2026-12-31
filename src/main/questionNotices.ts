interface QuestionTarget {
  surface: string;
  conversation: string;
  questionIds: string[];
}

export interface QuestionToast {
  once(event: 'click' | 'close' | 'failed', callback: () => void): void;
  show(): void;
  close(): void;
}

function parseTarget(event: Record<string, unknown>): QuestionTarget | undefined {
  const { surface, conversation, questionIds } = event;
  if (typeof surface !== 'string' || !surface || typeof conversation !== 'string' || !conversation ||
      !Array.isArray(questionIds) || questionIds.length === 0 || questionIds.length > 128 ||
      !questionIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 100)) return;
  return { surface, conversation, questionIds };
}

export function createQuestionNotices(
  showing: (surface: string) => Promise<boolean>,
  createToast: (body: string) => QuestionToast | undefined,
  reveal: (notice: QuestionTarget) => void,
) {
  const active = new Map<string, { toast?: QuestionToast }>();
  return {
    async receive(event: Record<string, unknown>) {
      if (event.type === 'hostChanging' || event.type === 'disconnected') {
        const previous = [...active.values()];
        active.clear();
        for (const entry of previous) entry.toast?.close();
        return;
      }
      if (event.type !== 'questionNotice') return;
      const target = parseTarget(event);
      if (!target) return;
      const key = JSON.stringify(target);
      const current = active.get(key);
      if (event.closed === true) {
        active.delete(key);
        current?.toast?.close();
        return;
      }
      const { body } = event;
      if (current || typeof body !== 'string' || !body.trim() || body.length > 256) return;
      const entry: { toast?: QuestionToast } = {};
      active.set(key, entry);
      const forget = () => active.get(key) === entry && active.delete(key);
      try {
        if (await showing(target.surface) || active.get(key) !== entry) return;
        const toast = createToast(body);
        if (!toast) return;
        toast.once('close', forget);
        toast.once('failed', forget);
        toast.once('click', () => { if (forget()) reveal(target); });
        toast.show();
        entry.toast = toast;
      } finally {
        if (!entry.toast) forget();
      }
    },
  };
}
