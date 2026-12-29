const ABBREVIATIONS = [
	['AVENUE', 'AVE'],
	['ROAD', 'RD'],
	['STREET', 'ST'],
	['BLOCK', 'BLK'],
	['DRIVE', 'DR']
] as const;

const REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
	[/['’]/g, ''],
	[/[^A-Z0-9#-]+/g, ' '],
	[/ *# */g, '#'],
	[/ *- */g, '-'],
	[/#([0-9])-/g, '#0$1-'],
	...ABBREVIATIONS.map(
		([long, short]) => [new RegExp(`(^| )${long}(?= |$)`, 'g'), `$1${short}`] as const
	),
	[/(^| )SINGAPORE(?= |$)/g, '$1'],
	[/ +/g, ' ']
];

const POSTAL = /(?:^|[^0-9])([0-9]{6})(?:[^0-9]|$)/;

export const EMBEDDED_UNIT = /#(?:[A-Z]?[0-9]+)-[0-9A-Z]+/i;
const NORMALIZED_UNIT = /#(?:[A-Z]?[0-9]+)-[0-9A-Z]+/;

function normalizeAddress(address: string): string {
	return REWRITES.reduce(
		(text, [pattern, replacement]) => text.replace(pattern, replacement),
		address.toUpperCase()
	).trim();
}

export function extractEmbeddedUnit(address: string | null | undefined): string | null {
	if (address == null) return null;
	return EMBEDDED_UNIT.exec(address)?.[0] ?? null;
}

export function stripEmbeddedUnit(address: string): string {
	return address
		.replace(EMBEDDED_UNIT, '')
		.replace(/\s+,/g, ',')
		.replace(/\s{2,}/g, ' ')
		.trim();
}

export function siteKey(address: string, unitNumber: string | null): string {
	const normalized = normalizeAddress(address);
	const explicitUnit = unitNumber?.trim()
		? normalizeAddress(`#${unitNumber.trim().replace(/^#/, '')}`)
		: '';
	const embeddedUnit = explicitUnit === '' ? (NORMALIZED_UNIT.exec(normalized)?.[0] ?? '') : '';
	const unit = explicitUnit || embeddedUnit;
	const location = normalized.replace(NORMALIZED_UNIT, '').replace(/\s+/g, ' ').trim();
	return (POSTAL.exec(location)?.[1] ?? location) + unit;
}

export type NormalizedSitePlace = {
	readonly address: string | null;
	readonly unit_number: string | null;
	readonly name: string;
	readonly site_key: string;
};

export function normalizeSitePlace(input: {
	readonly address?: string | null | undefined;
	readonly unit_number?: string | null | undefined;
	readonly postal_code?: string | null | undefined;
	readonly location?: { readonly lat: number; readonly lng: number } | null | undefined;
}): NormalizedSitePlace {
	const rawAddress = input.address?.trim() ?? '';
	const embedded = extractEmbeddedUnit(rawAddress);
	const explicitUnit = input.unit_number?.trim() || null;
	const unit_number = explicitUnit ?? embedded;
	let cleanAddress = rawAddress === '' ? '' : stripEmbeddedUnit(rawAddress);
	const postal = input.postal_code?.trim() ?? '';
	if (cleanAddress !== '' && postal !== '' && !cleanAddress.includes(postal))
		cleanAddress = `${cleanAddress}, Singapore ${postal}`;
	const address = cleanAddress || null;
	const name =
		address ?? (input.location == null ? '' : `${input.location.lat}, ${input.location.lng}`);
	const site_key = name === '' ? '' : siteKey(name, unit_number);
	return { address, unit_number, name, site_key };
}
