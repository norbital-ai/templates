import type { Direction } from './bills.js';

/** Imported orders keep their native UUID, scoped to the verified account set and branch. */
const guid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const imported = new RegExp(`^kingdee:(${guid}/${guid}):([^:]+):(${guid})$`, 'i');
const fallbackPattern = /^4b495330-(0081|0071)-8000-8000-([0-9a-f]{12})$/i;

/** How the key of an order Kingdee made begins. */
export const IMPORTED = 'kingdee:';
export const importedOrderKey = (account: string, branch: string, uuid: string) =>
	`${IMPORTED}${account.toLowerCase()}:${encodeURIComponent(branch)}:${uuid.toLowerCase()}`;

export function importedOrderIdentity(key: string): {
	readonly account: string;
	readonly branch: string;
	readonly uuid: string;
} | null {
	const match = imported.exec(key);
	if (!match) return null;
	const [, account, branch, uuid] = match;
	if (!account || !branch || !uuid) return null;
	return { account: account.toLowerCase(), branch, uuid: uuid.toLowerCase() };
}

/**
 * Deterministic RFC 9562 UUID v8 derived from a Kingdee `FInterID` when a native KIS order has `FUUID IS NULL`.
 * Encodes direction (`0081` sales / `0071` purchasing) and `FInterID` reversibly so SQL lookups match `FInterID` directly.
 */
export function fallbackOrderUuid(direction: Direction, fid: string): string {
	const id = BigInt(fid);
	const hex = id.toString(16).padStart(12, '0');
	const code = direction === 'sales' ? '0081' : '0071';
	return `4b495330-${code}-8000-8000-${hex}`;
}

function fallbackOrderFromUuid(uuid: string): {
	readonly direction: Direction;
	readonly fid: string;
} | null {
	const match = fallbackPattern.exec(uuid.trim());
	if (!match?.[1] || !match[2]) return null;
	const fid = BigInt(`0x${match[2]}`).toString();
	if (fid === '0') return null;
	return { direction: match[1] === '0081' ? 'sales' : 'purchasing', fid };
}

/**
 * Converts a local anchor UUID into the SQL lookup ID for `familyProjection`:
 * returns `FInterID` for a NULL-`FUUID` fallback UUID of this direction, `null` for another direction's fallback,
 * or the lowercase native `FUUID` otherwise.
 */
export function queryIdForOrderUuid(uuid: string, direction: Direction): string | null {
	const fallback = fallbackOrderFromUuid(uuid);
	if (fallback) return fallback.direction === direction ? fallback.fid : null;
	return uuid.toLowerCase();
}
