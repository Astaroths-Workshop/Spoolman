import { describe, expect, it } from 'vitest';
import { parseOrder } from './order';
import type { Range } from './range';

const color = (code: string, ...variants: [string, number][]) => ({
	color: {
		code,
		variants: variants.map(([packaging, weight]) => ({
			packaging,
			weight,
			url: `${code}/${packaging}/${weight}`
		}))
	}
});
const range = {
	products: [
		{ colors: [color('10100', ['refill', 1000], ['spool', 1000]), color('13205', ['spool', 1000])] },
		{ colors: [color('70100', ['spool', 500], ['spool', 1000])] }
	]
} as unknown as Range;

describe('parseOrder', () => {
	it("reads the store's cart, whatever it calls the packaging", () => {
		const text = `PLA Silk+
PLA Silk+
Candy-Rot (13205) / Filament mit Spool / 1 kg
x 1
Mengenrabatt -9,40 €

10,59 €
PLA Basic
Jade-Weiß (10100) / Nachfu\u0308llung / 1 kg
x 3
27,01 €
Bambu Hotend - Bambu Lab H3C/P3C
x 1
35,99 €
PLA BasicGeschenk
Jade-Weiß (10100) / Nachfüllpackung / 1 kg
x 1
0,00 €
Jade White (10100) / Filament with spool / 1 kg
x 2`;
		expect(parseOrder(text, range)).toEqual({
			counts: { '13205/spool/1000': 1, '10100/refill/1000': 4, '10100/spool/1000': 2 },
			spools: 7,
			unknown: []
		});
	});

	it('tells net weights apart and takes a missing count as one', () => {
		const text =
			'Black (70100) / Filament with spool / 0,5 kg\nBlack (70100) / Filament with spool / 1 kg\r\nx2\r\n';
		expect(parseOrder(text, range).counts).toEqual({ '70100/spool/500': 1, '70100/spool/1000': 2 });
	});

	it('names what the range does not have instead of guessing', () => {
		const text = 'Neu (99999) / Refill / 1 kg\nx 1\nCandy Red (13205) / Refill / 1 kg\nx 1';
		expect(parseOrder(text, range)).toEqual({
			counts: {},
			spools: 0,
			unknown: ['Neu (99999) / Refill / 1 kg', 'Candy Red (13205) / Refill / 1 kg']
		});
	});

	it('finds nothing in other text', () => {
		expect(parseOrder('x 3\nhello', range)).toEqual({ counts: {}, spools: 0, unknown: [] });
	});
});
