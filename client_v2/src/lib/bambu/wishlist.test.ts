import { describe, expect, it } from 'vitest';
import type { Range } from './range';
import { parseCount, parseWishes, wishRows, withWish } from './wishlist';

const color = (code: string, name: string, line?: string) => ({
	code,
	name,
	line,
	variants: ['refill', 'spool'].map((packaging) => ({ packaging, url: `${name}/${packaging}` }))
});
const range = {
	products: [
		{
			product: { name: 'PLA Basic' },
			colors: [{ color: color('1', 'Black') }, { color: color('2', 'Red') }]
		},
		{ product: { name: 'TPU 85A / TPU 90A' }, colors: [{ color: color('1', 'Blue', 'TPU 90A') }] }
	]
} as unknown as Range;

describe('parseCount', () => {
	it.each([
		['3', 3],
		['', 0],
		['0', 0],
		['-4', 4],
		['2 x', 2],
		['500', 99]
	])('%j is %i', (text, count) => expect(parseCount(text)).toBe(count));
});

describe('parseWishes', () => {
	it('keeps nothing but counts', () => {
		expect(parseWishes({ a: 2, b: 0, c: 100, d: '3', e: 1.5 })).toEqual({ a: 2 });
		expect(parseWishes(null)).toEqual({});
	});
});

describe('withWish', () => {
	it('sets, changes and removes a count without touching the others', () => {
		const wishes = { a: 1 };
		expect(withWish(wishes, 'b', 2)).toEqual({ a: 1, b: 2 });
		expect(withWish(wishes, 'a', 100)).toEqual({ a: 99 });
		expect(withWish(wishes, 'a', 0)).toEqual({});
		expect(wishes).toEqual({ a: 1 });
	});
});

describe('wishRows', () => {
	it('lists each packaging in store order and drops what the store no longer has', () => {
		const wishes = { 'Blue/refill': 2, 'gone/refill': 1, 'Red/spool': 3, 'Red/refill': 1 };
		expect(
			wishRows(range, wishes).map((r) => [r.material, r.color.name, r.variant.packaging, r.count])
		).toEqual([
			['PLA Basic', 'Red', 'refill', 1],
			['PLA Basic', 'Red', 'spool', 3],
			['TPU 90A', 'Blue', 'refill', 2]
		]);
	});
});
