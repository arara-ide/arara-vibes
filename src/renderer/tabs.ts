export interface Surface { id: string; label: string; kind?: string; family?: string; conversationId?: string; conversationTitle?: string; tab?: boolean; running?: boolean; actions?: string[]; disabledActions?: string[] }
export function conversationRead(surface: Surface | undefined, visible: boolean, ready: boolean) {
  if (!visible || !ready || surface?.kind !== 'ai' || !surface.conversationId || !surface.actions?.includes('readConversation')) return;
  return { type: 'action', action: 'readConversation', surface: surface.id, id: surface.conversationId };
}
export const tabLabel = (surface: Surface) => surface.label;
export function initialSurface(surfaces: Surface[], saved: string | null) {
  return surfaces.find(surface => surface.id === saved) ?? surfaces[0];
}
export function needsSelection(surfaces: Surface[], selected: string, signedOut: boolean) {
  return !signedOut && surfaces.length > 0 && !surfaces.some(surface => surface.id === selected);
}

export function tabAfterClose<T extends { id: string }>(tabs: T[], id: string) {
  const index = tabs.findIndex(tab => tab.id === id);
  return index < 0 ? undefined : tabs[index + 1] ?? tabs[index - 1];
}

export function tabNavigationIndex(key: string, index: number, count: number) {
  if (count < 1 || index < 0 || index >= count) return -1;
  switch (key) {
    case 'ArrowRight': return (index + 1) % count;
    case 'ArrowLeft': return (index + count - 1) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return -1;
  }
}

export function moveTab<T extends { id: string }>(tabs: T[], id: string, before?: string): T[] {
  const tab = tabs.find(item => item.id === id);
  if (tabs.length < 2 || !tab || before === id || (before !== undefined && !tabs.some(item => item.id === before))) return tabs;
  const ordered = tabs.filter(item => item !== tab);
  ordered.splice(before === undefined ? ordered.length : ordered.findIndex(item => item.id === before), 0, tab);
  return ordered;
}
