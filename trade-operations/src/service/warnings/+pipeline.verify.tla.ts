// Direct-import formal verification of `./+service.ts` warnings automation helpers
// (`warningsRunMode`, `prepaymentSettlementIds`, `prepaymentContracts`, `mergeMorningFindings`, `oldStockNotice`).
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	mergeMorningFindings,
	oldStockNotice,
	prepaymentContracts,
	prepaymentSettlementIds,
	warningsRunMode,
	type Finding,
	type SignedPrepaymentOrder
} from './+service.ts';

type TriggerModeCase = 'cron' | 'person' | 'time' | 'write' | 'schedule';
type ContractCase =
	| 'full_open'
	| 'partial_shipped'
	| 'missing_party'
	| 'missing_terms'
	| 'multi_batch_dates'
	| 'jpy_zero_digits';
type OldPartsCase = 'empty' | 'four_parts' | 'three_parts';

const ORDERED = PlainDate.unsafe('2026-06-01');
const EARLY_DUE = PlainDate.unsafe('2026-06-18');
const LATE_DUE = PlainDate.unsafe('2026-06-25');

let triggerModeCase: TriggerModeCase = 'cron';
let contractCase: ContractCase = 'full_open';
let dupShort = true;
let oldPartsCase: OldPartsCase = 'four_parts';

export function setTriggerModeCase(c: TriggerModeCase) {
	triggerModeCase = c;
	contractCase = 'full_open';
	dupShort = true;
	oldPartsCase = 'four_parts';
}

export function setPrepayContractCase(c: ContractCase) {
	triggerModeCase = 'cron';
	contractCase = c;
	dupShort = true;
	oldPartsCase = 'four_parts';
}

export function setDigestCase(dup: boolean, old: OldPartsCase) {
	triggerModeCase = 'cron';
	contractCase = 'full_open';
	dupShort = dup;
	oldPartsCase = old;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Trigger mode classification partitions cron/person -> morning, time -> rollover, and write/schedule -> change. */
export function warningsTriggerModeSound() {
	const trigger =
		triggerModeCase === 'person'
			? { kind: 'person' as const }
			: { kind: 'system' as const, cause: triggerModeCase };
	const mode = warningsRunMode(trigger);
	if (triggerModeCase === 'cron' || triggerModeCase === 'person') return mode === 'morning';
	if (triggerModeCase === 'time') return mode === 'rollover';
	return mode === 'change';
}

/** Prepayment settlement selection and contract proration compute exact open currency totals, earliest open due dates, and shipped flags. */
export function prepaymentProjectionSound() {
	const o1 = testId<'orders'>('o1');
	const p1 = testId<'parties'>('p1');
	const u1 = testId<'sys_user'>('u1');

	const ids = prepaymentSettlementIds([
		{ id: 's1', name: '款到发货' },
		{ id: 's2', name: '月结30天' },
		{ id: 's3', name: '30%预付款' }
	]);
	if (ids.length !== 2 || ids[0] !== 's1' || ids[1] !== 's3') return false;

	const order: SignedPrepaymentOrder = {
		id: o1,
		owner: u1,
		currency: contractCase === 'jpy_zero_digits' ? 'JPY' : 'CNY',
		ordered_on: ORDERED,
		estimated_delivery_date: LATE_DUE,
		total: contractCase === 'jpy_zero_digits' ? '1000' : '300.00',
		party: contractCase === 'missing_party' ? null : { id: p1, related_party: false },
		payment_terms: contractCase === 'missing_terms' ? null : { name: '款到发货' },
		lines:
			contractCase === 'partial_shipped'
				? [
						{
							quantity: '3',
							shipped_quantity: '1',
							open_qty: '2',
							total: '300.00',
							group: { estimated_delivery_date: EARLY_DUE }
						}
					]
				: contractCase === 'multi_batch_dates'
					? [
							{
								quantity: '2',
								shipped_quantity: '0',
								open_qty: '2',
								total: '100.00',
								group: { estimated_delivery_date: LATE_DUE }
							},
							{
								quantity: '2',
								shipped_quantity: '0',
								open_qty: '2',
								total: '200.00',
								group: { estimated_delivery_date: EARLY_DUE }
							}
						]
					: contractCase === 'jpy_zero_digits'
						? [
								{
									quantity: '3',
									shipped_quantity: '0',
									open_qty: '1',
									total: '1000',
									group: null
								}
							]
						: [
								{
									quantity: '3',
									shipped_quantity: '0',
									open_qty: '3',
									total: '300.00',
									group: null
								}
							]
	};

	const contracts = prepaymentContracts([order]);
	if (contractCase === 'missing_party' || contractCase === 'missing_terms') {
		return contracts.length === 0;
	}
	if (contracts.length !== 1) return false;
	const [c] = contracts;
	if (!c) return false;
	if (contractCase === 'full_open') {
		return c.open === '300.00' && c.due === LATE_DUE && c.shipped === false;
	}
	if (contractCase === 'partial_shipped') {
		return c.open === '200.00' && c.due === EARLY_DUE && c.shipped === true;
	}
	if (contractCase === 'multi_batch_dates') {
		return c.open === '300.00' && c.due === EARLY_DUE && c.shipped === false;
	}
	// jpy_zero_digits: 1000 * 1 / 3 rounds half-from-zero to 333 with 0 decimal places
	return c.open === '333' && c.due === LATE_DUE && c.shipped === false;
}

/** Morning digest merge deduplicates shortage subjects and old-stock notice formats batched 4-column rows cleanly. */
export function morningDigestAndOldStockNoticeSound() {
	const u1 = testId<'sys_user'>('u1');
	const o1 = testId<'orders'>('o1');

	const fShortA: Finding = { subject: 'sA', order: o1, line: 'line A', people: [u1] };
	const fShortB: Finding = { subject: 'sB', order: o1, line: 'line B', people: [u1] };
	const fAgain: Finding = { subject: 'sC', order: o1, line: 'line C', people: [u1] };

	const merged = mergeMorningFindings({
		found: {
			short: [fShortA],
			undelivered: [],
			late: [],
			late_purchase: [],
			reserved_short: [],
			details: []
		},
		changed: {
			short: dupShort ? [fShortA] : [fShortB],
			again: [fAgain]
		},
		releasedReservations: [],
		unfulfilledSo: [],
		unfulfilledPo: [],
		unprepaid: [],
		unpaid: []
	});
	const expectedShortLen = dupShort ? 1 : 2;
	if ((merged.short?.length ?? 0) !== expectedShortLen) return false;
	if (new Set((merged.short ?? []).map((f) => f.subject)).size !== expectedShortLen) return false;
	if ((merged.again?.length ?? 0) !== 1) return false;

	const oldNews: readonly Finding[] =
		oldPartsCase === 'empty'
			? []
			: [
					{
						subject: 'lot1',
						order: null,
						line:
							oldPartsCase === 'four_parts'
								? 'Resin A · LOT-1 · 10 t · 2026-01-01 (150d)'
								: 'Resin A · 10 t · 2026-01-01 (150d)',
						people: [u1]
					}
				];
	const notice = oldStockNotice(oldNews, 'trig-1');
	if (oldPartsCase === 'empty') return notice === null;
	if (notice === null) return false;
	if (notice.once !== 'trig-1:old_stock' || notice.to.length !== 1) return false;
	const itemsHtml = String(notice.description.values?.['items'] ?? '');
	if (oldPartsCase === 'four_parts') {
		return itemsHtml.includes('LOT-1') && itemsHtml.includes('10 t');
	}
	return itemsHtml.includes('—') && itemsHtml.includes('10 t');
}
