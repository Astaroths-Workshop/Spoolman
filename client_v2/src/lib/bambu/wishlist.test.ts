import { describe, expect, it } from 'vitest';
import type { StoreColor, StoreProduct } from '$lib/api/bambuStore';
import type { Range } from './range';
import { parseCount, wishRows, withWish } from './wishlist';

const color = (code: string, name: string, line?: string) => ({ code, name, line }) as StoreColor;
const range = {
	products: [
		{ product: { slug: 'pla', name: 'PLA Basic' }, colors: [color('1', 'Black'), color('2', 'Red')] },
		{ product: { slug: 'tpu', name: 'TPU 85A / TPU 90A' }, colors: [color('1', 'Black', 'TPU 90A')] }
	].map(({ product, colors }) => ({
		product: product as StoreProduct,
		colors: colors.map((c) => ({ color: c }))
	}))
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
	it('lists the wishes in store order and drops colors the store no longer has', () => {
		const rows = wishRows(range, { 'tpu/1': 2, 'gone/9': 1, 'pla/2': 3 });
		expect(rows.map((r) => [r.material, r.color.name, r.count])).toEqual([
			['PLA Basic', 'Red', 3],
			['TPU 90A', 'Black', 2]
		]);
	});
});
