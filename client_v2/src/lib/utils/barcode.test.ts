import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Filament } from '$lib/types';
import {
	filamentWithBarcode,
	hasBarcode,
	normalizeBarcode,
	rememberedLocation,
	rememberLocation,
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

describe('remembered location', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('is kept per code and survives broken storage', () => {
		const store = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => store.set(k, v)
		});
		rememberLocation(EAN, 'Refills');
		rememberLocation('0' + UPC, 'Spools');
		expect(rememberedLocation(EAN)).toBe('Refills');
		expect(rememberedLocation('96385074')).toBe('');
		for (const key of store.keys()) store.set(key, '{broken');
		expect(rememberedLocation(EAN)).toBe('');
	});
});
