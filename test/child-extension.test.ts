import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import extension from '../src/index.js';

vi.mock('../src/tools.js', () => ({ registerTools: vi.fn() }));

describe('child extension discovery', () => {
  it('offers its installed entry point to an isolated child', () => {
    const handlers = new Map<string, (event: unknown) => void>();
    const pi = {
      registerVirtualModel: vi.fn(),
      on: vi.fn(),
      events: { on: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler) },
    } as unknown as ExtensionAPI;
    extension(pi);
    const add = vi.fn();
    handlers.get('provider-instructions:extension-request')?.({ add });
    expect(add).toHaveBeenCalledWith(fileURLToPath(new URL('../src/index.ts', import.meta.url)));
  });
});
