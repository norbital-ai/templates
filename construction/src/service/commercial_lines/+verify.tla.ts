// Direct-import formal verification of priced-line decoding, catalog resolution, line subtotals, GST, and net certification math.
import {
	computeDocumentTotals,
	computeLinesTotals,
	decodePricedLines,
	resolveCatalogLines,
	type CatalogItemRef
} from './+service.ts';

type LineCase = 'catalog_ok' | 'missing_code' | 'certified_override';
type DecodeCase = 'null' | 'not_array' | 'malformed' | 'valid';

let lineCase: LineCase = 'catalog_ok';
let decodeCase: DecodeCase = 'valid';

export function setLineCase(next: LineCase) {
	lineCase = next;
}

export function setDecodeCase(next: DecodeCase) {
	decodeCase = next;
}

const MATRIX = new Map<string, CatalogItemRef>([
	[
		'CONC',
		{
			code: 'CONC',
			name: 'Concrete',
			category: 'bim_asset',
			unit: 'm3',
			currency: 'SGD',
			unit_rate: '100.00',
			active: true
		}
	]
]);

/** Stored priced-line decoding rejects non-arrays and malformed entries and round-trips normalized lines cleanly. */
export function decodePricedLinesSound() {
	if (decodeCase === 'null') {
		const res = decodePricedLines(null);
		return res.ok && res.lines === null;
	}
	if (decodeCase === 'not_array') {
		return !decodePricedLines({ bad: true }).ok;
	}
	if (decodeCase === 'malformed') {
		return !decodePricedLines([{ code: 'CONC', qty: 2 }]).ok;
	}
	const validInput = [
		{
			source: 'bim_asset',
			code: 'CONC',
			bim_asset_key: 'CONC::L1',
			storey: 'L1',
			bim_express_ids: [101, 102],
			description: 'Concrete (L1)',
			unit: 'm3',
			qty: '2',
			unit_rate: '100.00',
			amount: '200.00'
		}
	];
	const res = decodePricedLines(validInput);
	return (
		res.ok &&
		res.lines !== null &&
		res.lines.length === 1 &&
		res.lines[0]?.code === 'CONC' &&
		res.lines[0]?.bim_express_ids?.length === 2
	);
}

/** Catalog resolution rejects uncataloged codes, and line/document totals preserve subtotal + tax = total and net = basis - retention. */
export function commercialLinesMathSound() {
	const resolved = resolveCatalogLines({
		lines: [
			{
				code: lineCase === 'missing_code' ? 'UNKNOWN' : 'CONC',
				description: 'Concrete',
				unit: 'm3',
				qty: '2',
				unit_rate: '100'
			}
		],
		matrixByCode: MATRIX
	});
	if (lineCase === 'missing_code') return !resolved.ok && resolved.missingCode === 'UNKNOWN';
	if (!resolved.ok) return false;

	const linesTotal = computeLinesTotals(resolved.lines, '9');
	if (
		linesTotal.subtotal !== '200.00' ||
		linesTotal.tax_amount !== '18.00' ||
		linesTotal.total_amount !== '218.00'
	)
		return false;

	const doc = computeDocumentTotals({
		lines: resolved.lines,
		subtotal: '0',
		tax_rate: '9',
		retention_amount: '10',
		certified_amount: lineCase === 'certified_override' ? '150' : null
	});
	const expectedNet = lineCase === 'certified_override' ? '140.00' : '208.00';
	return doc.total_amount === '218.00' && doc.net_amount === expectedNet;
}
