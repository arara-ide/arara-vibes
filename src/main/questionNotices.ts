interface QuestionNotice {
  surface: string;
  conversation: string;
  questionIds: string[];
  body: string;
}

export interface QuestionToast {
  once(event: 'click' | 'close' | 'failed', callback: () => void): void;
  show(): void;
  close(): void;
}

function parseQuestionNotice(event: Record<string, unknown>): QuestionNotice | undefined {
  const { surface, conversation, questionIds, body } = event;
  if (typeof surface !== 'string' || typeof conversation !== 'string' || typeof body !== 'string' ||
      !body.trim() || body.length > 256 || !Array.isArray(questionIds) || questionIds.length === 0 ||
      questionIds.length > 128 || !questionIds.every(id => typeof id === 'string')) return;
  return { surface, conversation, questionIds, body };
}

export function createQuestionNotices(
  showing: (surface: string) => Promise<boolean>,
  createToast: (body: string) => QuestionToast | undefined,
  reveal: (notice: Omit<QuestionNotice, 'body'>) => void,
) {
  const active = new Set<QuestionToast>();
  let generation = 0;
  return {
    async receive(event: Record<string, unknown>) {
      if (event.type === 'hostChanging' || event.type === 'disconnected') {
        generation++;
        for (const toast of active) toast.close();
        active.clear();
        return;
      }
      if (event.type !== 'questionNotice') return;
      const notice = parseQuestionNotice(event);
      const source = generation;
      if (!notice || await showing(notice.surface) || source !== generation) return;
      const toast = createToast(notice.body);
      if (!toast) return;
      active.add(toast);
      toast.once('close', () => active.delete(toast));
      toast.once('failed', () => active.delete(toast));
      toast.once('click', () => {
        if (!active.delete(toast) || source !== generation) return;
        const { surface, conversation, questionIds } = notice;
        reveal({ surface, conversation, questionIds });
      });
      toast.show();
    },
  };
}
