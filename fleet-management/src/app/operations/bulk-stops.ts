import { formatDecimal, roundCoord, type GeoPoint } from '../../lib/geo.js';

/** A pasted line, and the stop it names; `null` when it cannot be read. */
export type PastedLine = {
	readonly line: string;
	readonly stop: {
		readonly consignee_name: string;
		readonly address: string;
		readonly ordered_qty: string;
		readonly do_reference: string | null;
		/** Where it is, when the line says; else the address finds it. */
		readonly location: GeoPoint | null;
	} | null;
};

const HEADER = /^consignee.*address/i;
const POINT = /^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/;
/** `<name>, <address>, <lat>, <lng>` or `<address> @<lat>, <lng>`: only written with decimals are they coordinates. */
const WITH_POINT = /^(.+?)\s*[,@]\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)$/;

function pointOf(lat: string | undefined, lng: string | undefined): GeoPoint | null {
	const point = { lat: roundCoord(Number(lat)), lng: roundCoord(Number(lng)) };
	return Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180 ? point : null;
}

function readStop(line: string): PastedLine['stop'] {
	if (/[|\t]/.test(line)) {
		const [name = '', place = '', quantity = '', reference = '', ...at] = line
			.split(/[|\t]/)
			.map((cell) => cell.trim());
		const address = place || name;
		const ordered = quantity === '' ? 1 : Number(quantity);
		const written = at.filter((cell) => cell !== '').join(',');
		const found = POINT.exec(written);
		const location = found === null ? null : pointOf(found[1], found[2]);
		if (address === '' || !(ordered > 0) || (written !== '' && location === null)) return null;
		return {
			consignee_name: name || address,
			address,
			ordered_qty: formatDecimal(ordered, 2),
			do_reference: reference || null,
			location
		};
	}
	const [, named = line, lat, lng] = WITH_POINT.exec(line) ?? [];
	const location = lat === undefined ? null : pointOf(lat, lng);
	if (lat !== undefined && location === null) return null;
	// only beside coordinates is a comma the end of the name: an address has commas of its own
	const comma = location === null ? -1 : named.indexOf(',');
	return {
		consignee_name: comma === -1 ? named : named.slice(0, comma).trim(),
		address: comma === -1 ? named : named.slice(comma + 1).trim(),
		ordered_qty: '1.00',
		do_reference: null,
		location
	};
}

/**
 * Reads a pasted list of stops, one a line: `Consignee | Address | Qty | DO | lat, lng` (or the same columns copied
 * from a sheet), `Consignee, Address, lat, lng`, or an address alone. A header line is skipped.
 */
export const readStopLines = (text: string): readonly PastedLine[] =>
	text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== '' && !HEADER.test(line))
		.map((line) => ({ line, stop: readStop(line) }));
