import { describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  createMemoryStore,
  initStore,
  readCapability,
  renderCapabilityViews,
  renderStoreViews,
  type Store,
} from '../../src/index.js';

async function storeWithTwoCapabilities(): Promise<Store> {
  const store = createMemoryStore();
  await initStore(store, { project: 'sample-app' });
  for (const id of ['order-pricing', 'billing']) {
    await addCapability(store, { id, title: id, summary: `About ${id}.`, owners: [], paths: [] });
  }
  return store;
}

describe('renderStoreViews', () => {
  it('writes both views of every capability and gives their ids', async () => {
    const store = await storeWithTwoCapabilities();

    expect(await renderStoreViews({ store })).toEqual({
      views: ['billing.product', 'billing.technical', 'order-pricing.product', 'order-pricing.technical'],
      claims: 0,
    });
    const [product] = renderCapabilityViews(await readCapability(store, 'billing'));
    expect(await store.read('view', 'billing.product')).toBe(product?.text);
  });

  it('writes the views of one capability when it is named', async () => {
    const store = await storeWithTwoCapabilities();

    expect(await renderStoreViews({ store }, 'order-pricing')).toEqual({ views: ['order-pricing.product', 'order-pricing.technical'], claims: 0 });
    expect(await store.list('view')).toEqual(['order-pricing.product', 'order-pricing.technical']);
  });

  it('refuses a capability that does not exist', async () => {
    const store = await storeWithTwoCapabilities();

    await expect(renderStoreViews({ store }, 'shipping')).rejects.toThrow(CommandError);
    expect(await store.list('view')).toEqual([]);
  });
});
