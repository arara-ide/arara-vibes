export const MAC_PRIVACY_PANES = {
  fullDiskAccess: 'Privacy_AllFiles',
  accessibility: 'Privacy_Accessibility',
  screenCapture: 'Privacy_ScreenCapture',
} as const;
export type MacPrivacyPane = keyof typeof MAC_PRIVACY_PANES;
export const isMacPrivacyPane = (value: unknown): value is MacPrivacyPane => typeof value === 'string' && Object.hasOwn(MAC_PRIVACY_PANES, value);
export const macPrivacyUrl = (pane: MacPrivacyPane) => `x-apple.systempreferences:com.apple.preference.security?${MAC_PRIVACY_PANES[pane]}`;
