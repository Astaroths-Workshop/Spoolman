import { normalizeBarcode } from './barcode';

// Reads the barcodes on filament boxes from a running camera. The browser's own BarcodeDetector is missing on
// iPhones and in Firefox, so this brings a decoder along; it is only loaded once a scanner opens.

const INTERVAL_MS = 150;

async function loadReader() {
	const [{ prepareZXingModule, readBarcodes }, { default: wasmUrl }] = await Promise.all([
		import('zxing-wasm/reader'),
		import('zxing-wasm/reader/zxing_reader.wasm?url')
	]);
	// Without this the decoder would be fetched from a public CDN.
	prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });
	return readBarcodes;
}

/** Calls `onCode` for every barcode read twice in a row, until the returned function is called. */
export function watchBarcodes(video: HTMLVideoElement, onCode: (code: string) => void): () => void {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let last: string | null = null;

	void (async () => {
		const read = await loadReader();
		const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
		if (!context) return;

		const tick = async () => {
			// The scanner shows the centered square of the picture, so only that part is read.
			const size = Math.min(video.videoWidth, video.videoHeight);
			if (size > 0) {
				context.canvas.width = context.canvas.height = size;
				context.drawImage(
					video,
					(video.videoWidth - size) / 2,
					(video.videoHeight - size) / 2,
					size,
					size,
					0,
					0,
					size,
					size
				);
				// Bambu Lab's EANs and Amazon's labels are Code 128, which may just as well hold something else.
				const found = await read(context.getImageData(0, 0, size, size), {
					formats: ['EAN13', 'UPCA', 'Code128']
				});
				if (stopped) return;
				const code = found.map((f) => normalizeBarcode(f.text)).find((c) => c !== null) ?? null;
				// The check digit lets one misread in ten through; the same one twice is unlikely.
				if (code && code === last) onCode(code);
				last = code;
			}
			if (!stopped) timer = setTimeout(() => tick().catch(report), INTERVAL_MS);
		};
		if (!stopped) await tick();
	})().catch(report);

	return () => {
		stopped = true;
		clearTimeout(timer);
	};
}

function report(err: unknown) {
	console.error('Reading barcodes failed:', err);
}
