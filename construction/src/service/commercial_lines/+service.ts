import { addDecimal, mulDecimal, subDecimal } from '@norbital-ai/fuselage/pure';
import {
	ZERO,
	formatTrimmed,
	moneyStr,
	nonNegative,
	pctOf,
	roundHalf,
	toDecimal,
	type DecimalLike
} from '../decimal/+service.ts';

export type NormalizedPricedLine = {
	readonly source?: 'bim_asset' | 'adhoc_catalog' | null;
	readonly code: string;
	readonly bim_asset_key?: string | null;
	readonly storey?: string | null;
	readonly bim_express_ids?: readonly number[] | null;
	readonly description: string;
	readonly unit: string;
	readonly qty: string;
	readonly unit_rate: string;
	readonly amount: string;
};

export type PricedLineInput = Omit<NormalizedPricedLine, 'qty' | 'unit_rate' | 'amount'> & {
	readonly qty: DecimalLike;
	readonly unit_rate: DecimalLike;
	readonly amount?: DecimalLike;
};

export type ComputedLinesTotal = {
	readonly lines: readonly NormalizedPricedLine[];
	readonly subtotal: string;
	readonly tax_amount: string;
	readonly total_amount: string;
};

export function computeLinesTotals(
	lines: readonly PricedLineInput[] | null | undefined,
	taxRate: DecimalLike
): ComputedLinesTotal {
	let subtotal = ZERO;
	const normalized: NormalizedPricedLine[] = (lines ?? []).map((line) => {
		const qty = toDecimal(line.qty);
		const rate = toDecimal(line.unit_rate);
		const amount = roundHalf(mulDecimal(qty, rate), 2);
		subtotal = addDecimal(subtotal, amount);
		return {
			...(line.source != null ? { source: line.source } : {}),
			code: line.code,
			...(line.bim_asset_key != null ? { bim_asset_key: line.bim_asset_key } : {}),
			...(line.storey != null ? { storey: line.storey } : {}),
			...(line.bim_express_ids?.length ? { bim_express_ids: [...line.bim_express_ids] } : {}),
			description: line.description,
			unit: line.unit,
			qty: formatTrimmed(qty, 3),
			unit_rate: moneyStr(rate),
			amount: moneyStr(amount)
		};
	});
	const taxAmount = pctOf(subtotal, nonNegative(toDecimal(taxRate)));
	return {
		lines: normalized,
		subtotal: moneyStr(subtotal),
		tax_amount: moneyStr(taxAmount),
		total_amount: moneyStr(addDecimal(subtotal, taxAmount))
	};
}

export function computeDocumentTotals(input: {
	readonly lines: readonly PricedLineInput[] | null | undefined;
	readonly subtotal: DecimalLike;
	readonly tax_rate: DecimalLike;
	readonly retention_amount: DecimalLike;
	readonly certified_amount: DecimalLike;
}): {
	readonly lines: readonly NormalizedPricedLine[] | null;
	readonly subtotal: string;
	readonly tax_amount: string;
	readonly total_amount: string;
	readonly net_amount: string;
} {
	const computed = input.lines?.length ? computeLinesTotals(input.lines, input.tax_rate) : null;
	const subtotalDec = computed
		? toDecimal(computed.subtotal)
		: roundHalf(toDecimal(input.subtotal), 2);
	const taxDec = computed
		? toDecimal(computed.tax_amount)
		: pctOf(subtotalDec, nonNegative(toDecimal(input.tax_rate)));
	const totalDec = addDecimal(subtotalDec, taxDec);
	const basis = input.certified_amount != null ? toDecimal(input.certified_amount) : totalDec;
	const netDec = subDecimal(basis, nonNegative(toDecimal(input.retention_amount)));
	return {
		lines: computed ? computed.lines : null,
		subtotal: moneyStr(subtotalDec),
		tax_amount: moneyStr(taxDec),
		total_amount: moneyStr(totalDec),
		net_amount: moneyStr(netDec)
	};
}

export type CatalogItemRef = {
	readonly code: string;
	readonly name: string;
	readonly category: 'bim_asset' | 'additional_cost';
	readonly unit: string;
	readonly currency: string;
	readonly unit_rate: string;
	readonly active: boolean;
};

export type BimTakeoffBucketRef = {
	readonly asset_key: string;
	readonly classification: string;
	readonly storey: string;
	readonly matrix_code?: string | null | undefined;
	readonly unit: string;
	readonly measured_qty: string;
	readonly unit_rate: string;
	readonly sample_express_ids?: readonly number[] | null | undefined;
};

export type ResolveCatalogLinesResult =
	| { readonly ok: true; readonly lines: readonly NormalizedPricedLine[] }
	| { readonly ok: false; readonly missingCode: string };

export function resolveCatalogLines(input: {
	readonly lines: readonly PricedLineInput[];
	readonly matrixByCode: ReadonlyMap<string, CatalogItemRef>;
	readonly bimBuckets?: readonly BimTakeoffBucketRef[] | null | undefined;
}): ResolveCatalogLinesResult {
	const bimByKey = new Map((input.bimBuckets ?? []).map((b) => [b.asset_key, b] as const));
	const normalized: NormalizedPricedLine[] = [];

	for (const raw of input.lines) {
		const codeKey = (raw.code ?? '').trim();
		const catalog = codeKey ? input.matrixByCode.get(codeKey) : undefined;
		if (!catalog) return { ok: false, missingCode: codeKey || '(empty)' };

		const bimBucket = raw.bim_asset_key?.trim()
			? bimByKey.get(raw.bim_asset_key.trim())
			: undefined;
		const source: 'bim_asset' | 'adhoc_catalog' =
			catalog.category === 'bim_asset' ? 'bim_asset' : 'adhoc_catalog';
		const storey = bimBucket?.storey ?? raw.storey ?? null;
		const bimAssetKey = bimBucket?.asset_key ?? raw.bim_asset_key ?? null;
		const bimExpressIds = bimBucket?.sample_express_ids?.length
			? [...bimBucket.sample_express_ids]
			: raw.bim_express_ids?.length
				? [...raw.bim_express_ids]
				: null;
		const description = bimBucket
			? `${bimBucket.classification} (${bimBucket.storey})`
			: storey != null && source === 'bim_asset'
				? `${catalog.name} (${storey})`
				: catalog.name;
		const qty = toDecimal(raw.qty);
		const rate = toDecimal(raw.unit_rate);
		normalized.push({
			source,
			code: catalog.code,
			...(bimAssetKey !== null ? { bim_asset_key: bimAssetKey } : {}),
			...(storey !== null ? { storey } : {}),
			...(bimExpressIds !== null ? { bim_express_ids: bimExpressIds } : {}),
			description,
			unit: catalog.unit,
			qty: formatTrimmed(qty, 3),
			unit_rate: moneyStr(rate),
			amount: moneyStr(roundHalf(mulDecimal(qty, rate), 2))
		});
	}
	return { ok: true, lines: normalized };
}

export type DecodePricedLinesResult =
	| { readonly ok: true; readonly lines: readonly NormalizedPricedLine[] | null }
	| { readonly ok: false; readonly error: string };

const isPlainRecord = (u: unknown): u is Readonly<Record<string, unknown>> =>
	typeof u === 'object' && u !== null && !Array.isArray(u);

const isStr = (u: unknown): u is string => typeof u === 'string';
const isFiniteNum = (u: unknown): u is number => typeof u === 'number' && Number.isFinite(u);

function decodeSinglePricedLine(raw: unknown): NormalizedPricedLine | null {
	if (!isPlainRecord(raw)) return null;
	if (
		!isStr(raw['code']) ||
		!isStr(raw['description']) ||
		!isStr(raw['unit']) ||
		!isStr(raw['qty']) ||
		!isStr(raw['unit_rate']) ||
		!isStr(raw['amount'])
	) {
		return null;
	}
	const source = raw['source'];
	if (
		source !== undefined &&
		source !== null &&
		source !== 'bim_asset' &&
		source !== 'adhoc_catalog'
	) {
		return null;
	}
	const bimAssetKey = raw['bim_asset_key'];
	if (bimAssetKey !== undefined && bimAssetKey !== null && !isStr(bimAssetKey)) return null;
	const storey = raw['storey'];
	if (storey !== undefined && storey !== null && !isStr(storey)) return null;
	const expressIds = raw['bim_express_ids'];
	if (
		expressIds !== undefined &&
		expressIds !== null &&
		(!Array.isArray(expressIds) || !expressIds.every(isFiniteNum))
	) {
		return null;
	}
	return {
		...(source !== undefined ? { source } : {}),
		code: raw['code'],
		...(bimAssetKey !== undefined ? { bim_asset_key: bimAssetKey } : {}),
		...(storey !== undefined ? { storey } : {}),
		...(expressIds !== undefined ? { bim_express_ids: expressIds } : {}),
		description: raw['description'],
		unit: raw['unit'],
		qty: raw['qty'],
		unit_rate: raw['unit_rate'],
		amount: raw['amount']
	};
}

/** Structurally decodes a stored `priced_lines` custom field value into normalized priced lines. */
export function decodePricedLines(value: unknown): DecodePricedLinesResult {
	if (value == null) return { ok: true, lines: null };
	if (!Array.isArray(value)) {
		return { ok: false, error: 'Stored priced lines value is not an array.' };
	}
	const out: NormalizedPricedLine[] = [];
	for (const entry of value) {
		const parsed = decodeSinglePricedLine(entry);
		if (parsed === null) {
			return { ok: false, error: 'Stored priced lines contain malformed entries.' };
		}
		out.push(parsed);
	}
	return { ok: true, lines: out };
}
