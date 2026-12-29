import { mapFilament } from '$lib/api/map';
import { describe, expect, it } from 'vitest';
import type { Filament } from '$lib/types';
import {
	filamentWithBarcode,
	hasBarcode,
	normalizeBarcode,
	linkedLocation,
	withLinkedLocation,
	barcodesOf,
	withBarcode,
	withoutBarcode
} from './barcode';

const EAN = '4006381333931';
const UPC = '036000291452';

describe('normalizeBarcode', () => {
	it('accepts retail codes with a valid check digit', () => {
		expect(normalizeBarcode(EAN)).toBe(EAN);
		expect(normalizeBarcode(' 96385074 ')).toBe('96385074');
	});
	it('gives one code the same form however it was read', () => {
		expect(normalizeBarcode(UPC)).toBe('0' + UPC);
		expect(normalizeBarcode('0' + UPC)).toBe('0' + UPC);
		expect(normalizeBarcode('00' + UPC)).toBe('0' + UPC);
	});
	it('accepts the label Amazon puts on boxes', () => {
		expect(normalizeBarcode('X00227WFRX')).toBe('X00227WFRX');
		expect(normalizeBarcode('X00227WFR')).toBeNull();
		expect(normalizeBarcode('A00-K0-1.75-1000-SPL')).toBeNull();
	});
	it('rejects misread codes and anything else', () => {
		expect(normalizeBarcode('4006381333932')).toBeNull();
		expect(normalizeBarcode('WEB+SPOOLMAN:S-1')).toBeNull();
		expect(normalizeBarcode('10100')).toBeNull();
		expect(normalizeBarcode('')).toBeNull();
	});
});

describe('barcodes in the article number', () => {
	it('adds, finds and removes a code without touching the rest', () => {
		const both = withBarcode(withBarcode('SKU 10100', EAN)!, normalizeBarcode(UPC)!)!;
		expect(both).toBe(`SKU 10100 ${EAN} 0${UPC}`);
		expect(hasBarcode(both, EAN)).toBe(true);
		expect(withoutBarcode(both, EAN)).toBe(`SKU 10100 0${UPC}`);
		expect(withoutBarcode(EAN, EAN)).toBe('');
	});
	it('starts from nothing and adds a code only once', () => {
		expect(withBarcode(undefined, EAN)).toBe(EAN);
		expect(withBarcode(EAN, EAN)).toBe(EAN);
	});
	it('finds a UPC typed in by hand', () => {
		const filaments = [{ id: '1' }, { id: '2', articleNumber: UPC }] as Filament[];
		expect(filamentWithBarcode(filaments, '0' + UPC)?.id).toBe('2');
		expect(filamentWithBarcode(filaments, EAN)).toBeUndefined();
	});
	it('refuses what the field cannot hold', () => {
		expect(withBarcode('x'.repeat(50), EAN)).toHaveLength(64);
		expect(withBarcode('x'.repeat(51), EAN)).toBeNull();
	});
});

describe('location of a barcode', () => {
	const other = '0' + UPC;
	const filament = (articleNumber: string, value?: string) =>
		mapFilament({ id: 1, article_number: articleNumber, extra: value ? { barcode_locations: value } : {} });

	it('finds the barcodes in an article number', () => {
		expect(barcodesOf(`SKU-1 ${EAN} ${UPC}, ${EAN}`)).toEqual([EAN, other]);
		expect(barcodesOf(undefined)).toEqual([]);
	});

	it('is kept per code', () => {
		const both = `${EAN} ${other}`;
		const one = withLinkedLocation(filament(both), EAN, ' Refills ');
		const two = withLinkedLocation(filament(both, one), other, 'Spools');
		expect(linkedLocation(filament(both, two), EAN)).toBe('Refills');
		expect(linkedLocation(filament(both, two), other)).toBe('Spools');
		expect(linkedLocation(filament(both, one), other)).toBe('');
		expect(linkedLocation(undefined, EAN)).toBe('');
	});

	it('goes away with an empty location or the barcode itself', () => {
		const one = withLinkedLocation(filament(EAN), EAN, 'Refills');
		expect(withLinkedLocation(filament(EAN, one), EAN, '')).toBeUndefined();
		const moved = withLinkedLocation(filament(other, one), other, 'Spools');
		expect(linkedLocation(filament(other, moved), EAN)).toBe('');
	});

	it('survives a broken value', () => {
		for (const value of ['{broken', '"{broken"', 'null', '"null"', '3'])
			expect(linkedLocation(filament(EAN, value), EAN)).toBe('');
	});
});
