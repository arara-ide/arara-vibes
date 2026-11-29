export const editorBackground = '--vscode-editor-background';

const concreteColor = /^(?:#[\da-f]{3,8}|(?:rgba?|hsla?|hwb|(?:ok)?(?:lab|lch)|color)\([\w.%,+\-/\s]+\))$/i;

export function themeColors(theme: Record<string, string>, supportsColor: (value: string) => boolean) {
  const colors: [name: string, color: string][] = [];
  for (const [name, value] of Object.entries(theme)) {
    if (!/^--vscode-[\w-]+$/.test(name) || typeof value !== 'string') continue;
    const color = value.trim();
    if (concreteColor.test(color) && supportsColor(color)) colors.push([name, color]);
  }
  return colors;
}

function linearChannel(value: number) {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

export function colorScheme(pixel: ArrayLike<number> | undefined): 'light' | 'dark' | undefined {
  if (!pixel || pixel[3] !== 255) return;
  const luminance = linearChannel(pixel[0]) * 0.2126 + linearChannel(pixel[1]) * 0.7152 + linearChannel(pixel[2]) * 0.0722;
  return luminance > 0.179 ? 'light' : 'dark';
}
