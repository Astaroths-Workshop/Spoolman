import type { StoreCatalog, StoreColor, StoreProduct } from '$lib/api/bambuStore';
import type { Filament, Spool, Vendor } from '$lib/types';
import { needsReorder } from '$lib/utils/reorder';
import type { Wishes } from './wishlist';

// Joins the store's range with what is on the shelf. Pure, so it can be tested without a server.

export interface Stock {
	/** Remaining weight of all spools in grams. */
	grams: number;
	spools: number;
	/** Spools per location, in alphabetical order; '' is "no location" and comes last. */
	locations: { name: string; spools: number }[];
	/** The user's filaments behind this stock. Can exist without any spool left. */
	filaments: Filament[];
	/** Less than the filaments' reorder limit is left. */
	low: boolean;
}

export interface RangeColor {
	color: StoreColor;
	stock: Stock;
	available: boolean;
}

export interface RangeProduct {
	product: StoreProduct;
	colors: RangeColor[];
}

export interface Range {
	products: RangeProduct[];
	/** Bambu Lab filaments the store doesn't list, each with its own stock. */
	unlisted: { filament: Filament; stock: Stock }[];
}

const isBambu = (vendor: Vendor | undefined) => /^bambu(\s*lab)?$/i.test(vendor?.name.trim() ?? '');

const nameKey = (material: string, name: string) =>
	`${material} ${name}`.toLowerCase().replace(/[^a-z0-9+]/g, '');

export function stockOf(filaments: Filament[], spools: Spool[]): Stock {
	const ids = new Set(filaments.map((f) => f.id));
	const mine = spools.filter((s) => !s.archived && ids.has(s.filamentId) && s.remaining > 0);
	const counts: Record<string, number> = {};
	for (const s of mine) counts[s.location] = (counts[s.location] ?? 0) + 1;
	const grams = mine.reduce((sum, s) => sum + s.remaining, 0);
	return {
		grams,
		spools: mine.length,
		locations: Object.entries(counts)
			.map(([name, n]) => ({ name, spools: n }))
			.sort((a, b) => Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name)),
		filaments,
		low: needsReorder(grams, filaments)
	};
}

export function buildRange(
	catalog: StoreCatalog,
	filaments: Filament[],
	spools: Spool[],
	vendors: Vendor[]
): Range {
	const bambuVendors = new Set(vendors.filter(isBambu).map((v) => v.id));
	const bambu = filaments.filter((f) => bambuVendors.has(f.vendorId));
	const listed = new Set<string>();

	// The database id identifies a filament for certain. A filament created by hand has none, so
	// it is matched by manufacturer, material and name instead.
	const filamentsOf = (color: StoreColor) =>
		bambu.filter((f) => {
			if (f.externalId && color.external_ids.includes(f.externalId)) return true;
			if (f.externalId || !color.material || !color.external_name) return false;
			return nameKey(f.material, f.name) === nameKey(color.material, color.external_name);
		});

	const products = catalog.products
		.toSorted((a, b) => rank(a.name) - rank(b.name))
		.map((product) => ({
			product,
			colors: product.colors.map((color) => {
				const mine = filamentsOf(color);
				for (const f of mine) listed.add(f.id);
				return { color, stock: stockOf(mine, spools), available: color.variants.some((v) => v.available) };
			})
		}));

	const unlisted = bambu
		.filter((f) => !listed.has(f.id))
		.map((filament) => ({ filament, stock: stockOf([filament], spools) }));

	return { products, unlisted };
}

/** The products shown first, in this order; all others follow as the store lists them. */
const MAIN = [
	'PLA Basic',
	'PLA Matte',
	'PLA Silk+',
	'PETG Basic',
	'PETG Matte',
	'PETG Translucent',
	'PLA Galaxy'
];

const rank = (name: string) => (MAIN.includes(name) ? MAIN.indexOf(name) : MAIN.length);

export interface RangeFilter {
	search: string;
	onlyOwned: boolean;
	onlyAvailable: boolean;
	onlyLow: boolean;
	/** Set to keep only the colors in these orders. */
	ordered?: Wishes;
}

/** Narrow the range down to matching colors; products left without any are dropped. */
export function filterRange(range: Range, filter: RangeFilter): Range {
	const words = filter.search.toLowerCase().split(/\s+/).filter(Boolean);
	const matches = (text: string) => words.every((w) => text.toLowerCase().includes(w));
	return {
		products: range.products
			.map(({ product, colors }) => ({
				product,
				colors: colors.filter(
					(c) =>
						(!filter.onlyOwned || c.stock.spools > 0) &&
						(!filter.onlyAvailable || c.available) &&
						(!filter.onlyLow || c.stock.low) &&
						(!filter.ordered || c.color.variants.some((v) => filter.ordered?.[v.url])) &&
						matches(`${product.name} ${c.color.name} ${c.color.code}`)
				)
			}))
			.filter((p) => p.colors.length > 0),
		unlisted:
			filter.onlyAvailable || filter.ordered
				? []
				: range.unlisted.filter(
						({ filament, stock }) =>
							(!filter.onlyOwned || stock.spools > 0) &&
							(!filter.onlyLow || stock.low) &&
							matches(`${filament.material} ${filament.name}`)
					)
	};
}
