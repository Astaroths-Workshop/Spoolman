import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let server: Record<string, number> = {};
let beforeWrite: (() => void) | undefined;
const writes: string[] = [];

vi.mock('$lib/api/http', () => ({ getJson: async () => ({ value: JSON.stringify(server) }) }));
vi.mock('$lib/api/settings', () => ({
	setSetting: async (_: string, value: Record<string, number>) => {
		beforeWrite?.();
		await Promise.resolve();
		writes.push(JSON.stringify(value));
		server = value;
	}
}));

const { wishlist } = await import('./wishlist.svelte');
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('wishlist', () => {
	beforeEach(() => {
		server = {};
		writes.length = 0;
		wishlist.items = {};
	});
	afterEach(() => (beforeWrite = undefined));

	it("keeps another device's change when saving its own", async () => {
		server = { phone: 2 };
		wishlist.set('pc', 1);
		expect(wishlist.items).toEqual({ pc: 1 });
		await settled();
		expect(server).toEqual({ phone: 2, pc: 1 });
	});

	it('sends quick taps together, the last count winning', async () => {
		for (let n = 1; n <= 20; n++) wishlist.set('a', n);
		await settled();
		expect(server).toEqual({ a: 20 });
		expect(writes.length).toBeLessThan(4);
	});

	it('drops a change the server refused', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		server = { a: 1 };
		beforeWrite = () => {
			throw new Error('offline');
		};
		wishlist.set('b', 1);
		await settled();
		expect(wishlist.items).toEqual({ a: 1 });
	});
});
