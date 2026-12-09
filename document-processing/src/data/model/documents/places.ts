import type { Place } from '../../../lib/reading.js';

/** A box on a page, in fractions of it from its top left corner. */
export type Box = NonNullable<Place['box']>;

/** The box two corners make, kept on the page; `null` for one too small to mean. */
export function boxBetween(
	page: {
		readonly left: number;
		readonly top: number;
		readonly width: number;
		readonly height: number;
	},
	from: { readonly x: number; readonly y: number },
	to: { readonly x: number; readonly y: number }
): Box | null {
	const across = (x: number) => Math.min(1, Math.max(0, (x - page.left) / page.width));
	const down = (y: number) => Math.min(1, Math.max(0, (y - page.top) / page.height));
	const x = Math.min(across(from.x), across(to.x)),
		y = Math.min(down(from.y), down(to.y));
	const w = Math.abs(across(to.x) - across(from.x)),
		h = Math.abs(down(to.y) - down(from.y));
	return w < 0.005 || h < 0.005 ? null : { x, y, w, h };
}
