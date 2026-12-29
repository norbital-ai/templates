// Direct-import formal verification of ISO calendar date validation, value extraction, and stateful correction handling.
import type { Section } from '../document_type/+service.ts';
import {
	corrected,
	dedupeCorrections,
	fits,
	invalidCorrection,
	isValidIsoDate,
	isValueCorrected,
	rowsOf,
	valuesOf
} from './+service.ts';

type DateProbe = '2024-02-29' | '2025-02-29' | '2026-02-30' | '2026-06-01';
type CorrectionProbe = 'valid_total' | 'bad_date' | 'oob_line';

const SECTIONS: readonly Section[] = [
	{
		key: 'header',
		title: 'Header',
		repeats: false,
		fields: [
			{ key: 'invoice_date', title: 'Date', type: 'date', required: true },
			{ key: 'total', title: 'Total', type: 'number', required: true }
		]
	},
	{
		key: 'items',
		title: 'Items',
		repeats: true,
		fields: [{ key: 'qty', title: 'Qty', type: 'number', required: true }]
	}
];

let dateProbe: DateProbe = '2024-02-29';
let correctionProbe: CorrectionProbe = 'valid_total';
let currentTotal = 10;

export function applyCorrectionProbe(nextDate: DateProbe, probe: CorrectionProbe) {
	dateProbe = nextDate;
	correctionProbe = probe;
	const extracted = {
		header: { invoice_date: '2026-06-01', total: currentTotal },
		items: [{ qty: 1 }]
	};
	if (probe === 'valid_total') {
		const deduped = dedupeCorrections([
			{ path: 'header.total', value: 15 },
			{ path: 'header.total', value: 25 }
		]);
		const applied = corrected(extracted, deduped);
		if (applied !== null && typeof applied === 'object' && 'header' in applied) {
			const hdr = applied.header;
			if (
				hdr !== null &&
				typeof hdr === 'object' &&
				'total' in hdr &&
				typeof hdr.total === 'number'
			) {
				currentTotal = hdr.total;
			}
		}
	}
}

/** ISO calendar date validation rejects impossible dates, and correction deduplication/validation stays sound. */
export function dateAndCorrectionInvariantsHold() {
	const expectedValidDate = dateProbe === '2024-02-29' || dateProbe === '2026-06-01';
	if (isValidIsoDate(dateProbe) !== expectedValidDate) return false;
	if (fits({ key: 'd', title: 'Date', type: 'date' }, dateProbe) !== expectedValidDate)
		return false;

	const extracted = {
		header: { invoice_date: '2026-06-01', total: currentTotal },
		items: [{ qty: 1 }]
	};
	const rows = rowsOf(extracted, 'items');
	if (rows.length !== 1) return false;

	const edit = [{ path: 'header.total', value: 25 }];
	const vals = valuesOf(
		[
			{
				key: 'header',
				title: 'Header',
				repeats: false,
				fields: [
					{ key: 'invoice_date', title: 'Date', type: 'date', required: true },
					{ key: 'total', title: 'Total', type: 'number', required: true }
				]
			},
			{
				key: 'items',
				title: 'Items',
				repeats: true,
				fields: [{ key: 'qty', title: 'Qty', type: 'number', required: true }]
			}
		],
		corrected(extracted, edit)
	);
	const totalVal = vals.find((v) => v.path === 'header.total');
	if (totalVal === undefined || !isValueCorrected(totalVal, extracted, edit)) return false;

	if (correctionProbe === 'oob_line') {
		return invalidCorrection(SECTIONS, extracted, [{ path: 'items[5].qty', value: 2 }]) !== null;
	}
	if (correctionProbe === 'bad_date') {
		return (
			invalidCorrection(SECTIONS, extracted, [
				{ path: 'header.invoice_date', value: '2025-02-29' }
			]) !== null
		);
	}
	return (
		invalidCorrection(SECTIONS, extracted, [{ path: 'header.total', value: 99 }]) === null &&
		(currentTotal === 10 || currentTotal === 25)
	);
}
