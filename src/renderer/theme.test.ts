import { describe, expect, it } from 'vitest';
import { colorScheme, themeColors } from './theme';

describe('shell theme colors', () => {
  it('uses concrete host colors and keeps functional alpha values', () => {
    const supported = (color: string) => color !== '#12';
    expect(themeColors({
      '--vscode-editor-background': ' rgb(250 250 250 / 1) ',
      '--vscode-toolbar-hoverBackground': 'rgba(40, 50, 60, 0.6)',
      '--vscode-focusBorder': '#abc',
      '--not-a-token': '#fff',
      '--vscode-foreground': 'var(--other)',
      '--vscode-titleBar-activeBackground': 'red; background: url(example)',
      '--vscode-widget-border': '#12',
      '--vscode-descriptionForeground': 'rgb(1 1 1) !important',
    }, supported)).toEqual([
      ['--vscode-editor-background', 'rgb(250 250 250 / 1)'],
      ['--vscode-toolbar-hoverBackground', 'rgba(40, 50, 60, 0.6)'],
      ['--vscode-focusBorder', '#abc'],
    ]);
  });

  it('chooses the scheme from the luminance of an opaque editor background', () => {
    expect(colorScheme([248, 245, 240, 255])).toBe('light');
    expect(colorScheme([142, 42, 102, 255])).toBe('dark');
    expect(colorScheme([190, 190, 0, 255])).toBe('light');
    expect(colorScheme([1, 1, 1, 90])).toBeUndefined();
    expect(colorScheme(undefined)).toBeUndefined();
  });
});
