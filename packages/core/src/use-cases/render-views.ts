import { renderCapabilityViews } from '../views/render.js';
import { readCapability, readListedCapability } from './capabilities.js';
import { shownIn, type ShowContext } from './show.js';

export interface WrittenViews {
  /** The ids of the views, in the order in which they were written. */
  views: string[];
  /** How many claims there are in the capabilities of those views. */
  claims: number;
}

/** Writes the views of one capability, or of every capability, with what is shown of each claim at that moment. */
export function renderStoreViews(context: ShowContext, capability?: string): Promise<WrittenViews> {
  return context.store.exclusively(() => writeViews(context, capability));
}

async function writeViews(context: ShowContext, capability: string | undefined): Promise<WrittenViews> {
  const { store, anchoring } = context;
  // Every capability is read before any view is written, so a broken one stops the run whole.
  const capabilities = await shownIn(
    context,
    capability === undefined
      ? await Promise.all((await store.list('capability')).map((id) => readListedCapability(store, id)))
      : [await readCapability(store, capability)],
  );
  const views: string[] = [];
  for (const view of capabilities.flatMap((one) => renderCapabilityViews(one, { codeLookedAt: anchoring !== undefined }))) {
    await store.write('view', view.id, view.text);
    views.push(view.id);
  }
  return { views, claims: capabilities.reduce((sum, { claims }) => sum + claims.length, 0) };
}
