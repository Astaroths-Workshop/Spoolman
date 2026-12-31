import { describe, expect, it } from 'vitest';
import type { StoreCatalog, StoreColor } from '$lib/api/bambuStore';
import { mapFilament, mapSpool, mapVendor } from '$lib/api/map';
import { buildRange, filterRange } from './range';

const color = (code: string, name: string, extra: Partial<StoreColor> = {}): StoreColor => ({
	code,
	name,
	external_ids: [],
	color_hexes: [],
	variants: [{ packaging: 'refill', available: true, url: '' }],
	...extra
});

const catalog: StoreCatalog = {
	enabled: true,
	pending: 0,
	products: [
		{
			slug: 'pla-basic-filament',
			name: 'PLA Basic',
			url: '',
			fetched: '',
			colors: [
				color('10101', 'Black', { material: 'PLA', external_name: 'Black', external_ids: ['pla_black'] }),
				color('10200', 'Red', {
					material: 'PLA',
					external_name: 'Red',
					external_ids: ['pla_red'],
					variants: [{ packaging: 'refill', available: false, url: '' }]
				})
			]
		},
		{
			slug: 'pla-matte',
			name: 'PLA Matte',
			url: '',
			fetched: '',
			colors: [color('11101', 'Charcoal', { material: 'PLA', external_name: 'Matte Charcoal' })]
		}
	]
};

const vendors = [mapVendor({ id: 1, name: 'Bambu Lab' }), mapVendor({ id: 2, name: 'Other' })];
const filament = (id: number, name: string, extra: object = {}) =>
	mapFilament({ id, name, material: 'PLA', weight: 1000, vendor: { id: 1 }, ...extra });
const filaments = [
	filament(1, 'Black', { external_id: 'pla_black' }),
	filament(2, 'matte charcoal'),
	filament(3, 'Discontinued'),
	filament(4, 'Red', { vendor: { id: 2 } })
];
const spool = (id: number, filamentId: number, remaining: number, location?: string, archived = false) =>
	mapSpool({ id, filament: { id: filamentId }, remaining_weight: remaining, location, archived });
const spools = [
	spool(1, 1, 1000, 'Shelf'),
	spool(2, 1, 250),
	spool(3, 1, 1000, 'Shelf'),
	spool(4, 1, 1000, 'Shelf', true),
	spool(5, 1, 0, 'Shelf'),
	spool(6, 2, 500, 'AMS'),
	spool(7, 4, 1000)
];
const range = buildRange(catalog, filaments, spools, vendors);
const all = { search: '', onlyOwned: false, onlyAvailable: false, onlyLow: false };
const names = (r: typeof range) => r.products.flatMap((p) => p.colors.map((c) => c.color.name));

describe('buildRange', () => {
	it('sums the stock of a color, without archived and empty spools', () => {
		const { stock } = range.products[0].colors[0];
		expect(stock).toMatchObject({ grams: 2250, spools: 3 });
		expect(stock.locations).toEqual([
			{ name: 'Shelf', spools: 2 },
			{ name: '', spools: 1 }
		]);
	});

	it('matches a filament created by hand by material and name', () => {
		expect(range.products[1].colors[0].stock.grams).toBe(500);
	});

	it("leaves out other manufacturers' filaments", () => {
		expect(range.products[0].colors[1].stock.spools).toBe(0);
	});

	it('lists filaments the store no longer has', () => {
		expect(range.unlisted.map((u) => u.filament.name)).toEqual(['Discontinued']);
	});
});

describe('filterRange', () => {
	it('keeps everything without filters', () => {
		expect(names(filterRange(range, all))).toEqual(['Black', 'Red', 'Charcoal']);
	});

	it('searches product, color and code', () => {
		expect(names(filterRange(range, { ...all, search: 'basic bl' }))).toEqual(['Black']);
		expect(names(filterRange(range, { ...all, search: '11101' }))).toEqual(['Charcoal']);
	});

	it('finds what has to be reordered, even without a spool left', () => {
		const low = filterRange(range, { ...all, onlyLow: true });
		expect(names(low)).toEqual(['Charcoal']);
		expect(low.unlisted.map((u) => u.filament.name)).toEqual(['Discontinued']);
	});

	it('narrows down to owned or available colors', () => {
		expect(names(filterRange(range, { ...all, onlyOwned: true }))).toEqual(['Black', 'Charcoal']);
		expect(names(filterRange(range, { ...all, onlyAvailable: true }))).toEqual(['Black', 'Charcoal']);
	});

	it('narrows down to what is on order', () => {
		const products = [
			{
				...catalog.products[0],
				colors: ['a', 'b'].map((url) =>
					color(url, url, { variants: [{ packaging: 'refill', available: true, url }] })
				)
			}
		];
		const range = buildRange({ ...catalog, products }, filaments, spools, vendors);
		const ordered = filterRange(range, { ...all, ordered: { b: 2 } });
		expect(names(ordered)).toEqual(['b']);
		expect(ordered.unlisted).toEqual([]);
	});
});

describe('product order', () => {
	it('starts with the main products and keeps the store order for the rest', () => {
		const names = [
			'PETG Basic',
			'ABS',
			'PLA Galaxy',
			'PLA Silk+',
			'PETG Translucent',
			'PLA Basic Gradient',
			'PLA Matte',
			'PETG Matte',
			'PLA Basic'
		];
		const products = names.map((name) => ({ slug: name, name, url: '', fetched: '', colors: [] }));
		const range = buildRange({ ...catalog, products }, [], [], []);
		expect(range.products.map((p) => p.product.name)).toEqual([
			'PLA Basic',
			'PLA Matte',
			'PLA Silk+',
			'PETG Basic',
			'PETG Matte',
			'PETG Translucent',
			'PLA Galaxy',
			'ABS',
			'PLA Basic Gradient'
		]);
	});
});
