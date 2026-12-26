import type { Store } from '../ports/store.js';
import { renderCapabilityViews } from '../views/render.js';
import { readCapability, readListedCapability } from './capabilities.js';

/** Writes the views of one capability, or of every capability, and gives the view ids written. */
export function renderStoreViews(store: Store, capability?: string): Promise<string[]> {
  return store.exclusively(() => writeViews(store, capability));
}

async function writeViews(store: Store, capability: string | undefined): Promise<string[]> {
  // Every capability is read before any view is written, so a broken one stops the run whole.
  const capabilities =
    capability === undefined
      ? await Promise.all((await store.list('capability')).map((id) => readListedCapability(store, id)))
      : [await readCapability(store, capability)];
  const written: string[] = [];
  for (const view of capabilities.flatMap(renderCapabilityViews)) {
    await store.write('view', view.id, view.text);
    written.push(view.id);
  }
  return written;
}
