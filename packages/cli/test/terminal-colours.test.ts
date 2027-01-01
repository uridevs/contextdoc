import { afterEach, expect, it, vi } from 'vitest';
import { ownTerminal } from '../src/terminal.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  ['NO_COLOR over FORCE_COLOR', { NO_COLOR: '1', FORCE_COLOR: '3' }],
  ['dumb terminal', { TERM: 'dumb' }],
  ['CI', { CI: '1' }],
  ['Node colour disabled', { NODE_DISABLE_COLORS: '1' }],
])('does not ask Node for a palette: %s', (_, env) => {
  const { getColorDepth } = output(true, 24, env);
  expect(ownTerminal.colours?.('stdout')).toBeUndefined();
  expect(getColorDepth).not.toHaveBeenCalled();
});

it.each([
  ['win32', 256, 1],
  ['linux', undefined, 0],
] as const)('uses the platform rule for missing TERM on %s', (platform, palette, calls) => {
  const { getColorDepth } = output(true, 8, { TERM: undefined });
  const platformBefore = process.platform;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    expect(ownTerminal.colours?.('stdout')).toBe(palette);
    expect(getColorDepth).toHaveBeenCalledTimes(calls);
  } finally {
    Object.defineProperty(process, 'platform', { value: platformBefore });
  }
});

it.each([
  [1, undefined],
  [4, 16],
  [8, 256],
  [24, 256],
] as const)('uses the tty depth of %i with empty NO_COLOR', (depth, palette) => {
  const { getColorDepth } = output(true, depth, { NO_COLOR: '' });
  expect(ownTerminal.colours?.('stdout')).toBe(palette);
  expect(getColorDepth).toHaveBeenCalledTimes(1);
});

it('does not use colour in a file or pipe even with FORCE_COLOR', () => {
  const { getColorDepth } = output(false, 24, { FORCE_COLOR: '3' });
  expect(ownTerminal.colours?.('stdout')).toBeUndefined();
  expect(getColorDepth).not.toHaveBeenCalled();
});

function output(isTTY: boolean, depth: number, env: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries({ TERM: 'xterm', CI: undefined, NO_COLOR: undefined, NODE_DISABLE_COLORS: undefined, FORCE_COLOR: undefined, ...env })) {
    vi.stubEnv(name, value);
  }
  const stream = process.stdout;
  const getColorDepth = vi.fn(() => depth);
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(Object.assign(Object.create(stream) as typeof stream, { isTTY, getColorDepth }));
  return { getColorDepth };
}
