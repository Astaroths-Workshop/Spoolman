import type { StoreColor, StoreVariant } from '$lib/api/bambuStore';
import type { Range } from './range';

// What the user wants to buy: a count per color and packaging.

/** Counts by the variant's store page, which names exactly one color and packaging. */
export type Wishes = Record<string, number>;

export interface WishRow {
	productId?: string;
	material: string;
	color: StoreColor;
	variant: StoreVariant;
	count: number;
}

export const MAX_WISH = 99;

/** The typed text as a count: digits only, at most MAX_WISH. Empty text counts as 0. */
export const parseCount = (text: string) => Math.min(MAX_WISH, Number(text.replace(/\D/g, '')));

/** The wishes with this count set; 0 or less takes the variant off again. */
export function withWish(wishes: Wishes, key: string, count: number): Wishes {
	const next = { ...wishes };
	if (count > 0) next[key] = Math.min(MAX_WISH, count);
	else delete next[key];
	return next;
}

/** The wishes as a list, in the order of the store's range. */
export function wishRows(range: Range, wishes: Wishes): WishRow[] {
	return range.products.flatMap(({ product, colors }) =>
		colors.flatMap(({ color }) =>
			color.variants
				.filter((v) => wishes[v.url])
				// "TPU 85A / TPU 90A" is one page; the line says which of them this color is.
				.map((v) => ({
					productId: product.product_id,
					material: color.line ?? product.name,
					color,
					variant: v,
					count: wishes[v.url]
				}))
		)
	);
}

/** The stored wishes, without anything that isn't a count. */
export const parseWishes = (stored: unknown): Wishes =>
	Object.fromEntries(
		Object.entries(stored ?? {}).filter(([, n]) => Number.isInteger(n) && n > 0 && n <= MAX_WISH)
	);
