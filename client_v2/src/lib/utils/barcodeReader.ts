import { normalizeBarcode } from './barcode';

// Reads the barcodes on filament boxes from a running camera. The browser's own BarcodeDetector is missing on
// iPhones and in Firefox, so this brings a decoder along; it is only loaded once a scanner opens.

const INTERVAL_MS = 150;
/** Pixels a side at which the whole picture is read; more only costs time. */
const MAX_WHOLE = 1080;
/** Share of the picture inside the frame that qr-scanner draws. */
const FRAME = 2 / 3;

/**
 * Switches a running camera to its full resolution. qr-scanner takes any picture 1024 pixels wide,
 * in which the small barcodes on some boxes only get readable so close that phones can't focus.
 */
export async function useFullResolution(video: HTMLVideoElement): Promise<void> {
	const track = video.srcObject instanceof MediaStream ? video.srcObject.getVideoTracks()[0] : undefined;
	try {
		await track?.applyConstraints({ width: { ideal: 3840 }, height: { ideal: 2160 } });
	} catch (err) {
		console.warn('The camera keeps its resolution:', err);
	}
}

async function loadReader() {
	const [{ prepareZXingModule, readBarcodes }, { default: wasmUrl }] = await Promise.all([
		import('zxing-wasm/reader'),
		import('zxing-wasm/reader/zxing_reader.wasm?url')
	]);
	// Without this the decoder would be fetched from a public CDN.
	prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });
	return readBarcodes;
}

/** Calls `onCode` for every barcode read twice, with no other in between, until the returned function is called. */
export function watchBarcodes(video: HTMLVideoElement, onCode: (code: string) => void): () => void {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let last: string | null = null;

	void (async () => {
		const read = await loadReader();
		const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
		if (!context) return;

		let closeUp = false;
		const tick = async () => {
			// The scanner shows the centered square of the picture. It is read in turns: all of it, for
			// codes held close, and the marked frame in full detail, for small ones further away.
			const square = Math.min(video.videoWidth, video.videoHeight);
			if (square > 0) {
				closeUp = !closeUp && square > MAX_WHOLE;
				const part = closeUp ? Math.round(square * FRAME) : square;
				const size = closeUp ? part : Math.min(part, MAX_WHOLE);
				context.canvas.width = context.canvas.height = size;
				context.drawImage(
					video,
					(video.videoWidth - part) / 2,
					(video.videoHeight - part) / 2,
					part,
					part,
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
				const code = found.map((f) => normalizeBarcode(f.text)).find((c) => c !== null);
				// The check digit lets one misread in ten through; the same one twice is unlikely.
				if (code && code === last) onCode(code);
				if (code) last = code;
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
