import type { StoreColor, StoreProduct } from '$lib/api/bambuStore';
import type { Range } from './range';

// What the user wants to buy: a count per color of the store's range. Kept in this browser only.

export type Wishes = Record<string, number>;

export interface WishRow {
	key: string;
	material: string;
	color: StoreColor;
	count: number;
}

export const MAX_WISH = 99;
const STORAGE_KEY = 'spoolman.bambuWishlist';

export const wishKey = (product: StoreProduct, color: StoreColor) => `${product.slug}/${color.code}`;

/** The typed text as a count: digits only, at most MAX_WISH. Empty text counts as 0. */
export const parseCount = (text: string) => Math.min(MAX_WISH, Number(text.replace(/\D/g, '')));

/** The wishes with this count set; 0 or less takes the color off again. */
export function withWish(wishes: Wishes, key: string, count: number): Wishes {
	const next = { ...wishes };
	if (count > 0) next[key] = Math.min(MAX_WISH, count);
	else delete next[key];
	return next;
}

/** The wishes as a list, in the order of the store's range. */
export function wishRows(range: Range, wishes: Wishes): WishRow[] {
	return range.products.flatMap(({ product, colors }) =>
		colors.flatMap(({ color }) => {
			const key = wishKey(product, color);
			// "TPU 85A / TPU 90A" is one page; the line says which of them this color is.
			return wishes[key] ? [{ key, material: color.line ?? product.name, color, count: wishes[key] }] : [];
		})
	);
}

export function loadWishes(): Wishes {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
		return Object.fromEntries(
			Object.entries(stored as object).filter(([, n]) => Number.isInteger(n) && n > 0 && n <= MAX_WISH)
		);
	} catch {
		return {};
	}
}

export function saveWishes(wishes: Wishes) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(wishes));
	} catch {
		// Private mode or a full store: the list then only lasts until the page is closed.
	}
}
