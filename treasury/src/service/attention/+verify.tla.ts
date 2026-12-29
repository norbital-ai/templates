// Direct-import formal verification of Treasury attention filter windows and multi-model exception triage (`./+service.ts`).
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import { attention, needsAttention, type AttentionData } from './+service.ts';

type TodayChoice = '2026-06-15' | '2026-06-20';
type AdviceStatus = 'failed' | 'uploaded' | 'checked';
type PoUrgency = 'urgent' | 'regular';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const FACILITY_ROWS: AttentionData['facility']['rows'] = [
	{
		id: testId<'facility'>('fac1'),
		revision: 1,
		name: 'DBS Trade',
		status: 'active',
		limit: '1000.00',
		max_tenor_days: 90,
		day_count_basis: 'actual_360',
		interest_rounding: 'nearest_cent',
		margin_pct: '1.50',
		review_date: PlainDate.make('2026-07-10'),
		bank: { id: testId<'bank'>('bank1'), revision: 1, code: 'DBS', offered_products: ['if'] }
	}
];

const DRAWDOWN_ROWS: AttentionData['drawdown']['rows'] = [
	{
		id: testId<'drawdown'>('dd1'),
		revision: 1,
		status: 'active',
		product: 'if',
		currency: 'USD',
		amount: '900.00',
		amount_usd: '900.00',
		interest_rate_pct: '5.00',
		day_count_basis: 'actual_360',
		start_date: PlainDate.make('2026-06-01'),
		due_date: PlainDate.make('2026-06-10'),
		application_date: PlainDate.make('2026-06-01'),
		settlement_date: null,
		facility: testId<'facility'>('fac1'),
		discrepancy_note: null,
		fx_rate_to_usd: '1',
		bank_reference: 'IF-001',
		expected_draw_date: null,
		earliest_invoice_date: PlainDate.make('2026-05-01'),
		lc_expiry_date: null
	}
];

const PO_URGENT_ROWS: AttentionData['purchase_order']['rows'] = [
	{
		id: testId<'purchase_order'>('po1'),
		revision: 1,
		po_number: 'PO-42',
		po_date: PlainDate.make('2026-06-01'),
		currency: 'USD',
		amount: '250.00',
		lc_requested: false,
		is_cancelled: false,
		no_financing: false,
		// 2026-06-16 is Tuesday (urgent payment day).
		payment_date: PlainDate.make('2026-06-16'),
		financings: []
	}
];

const PO_REGULAR_ROWS: AttentionData['purchase_order']['rows'] = [
	{
		id: testId<'purchase_order'>('po1'),
		revision: 1,
		po_number: 'PO-42',
		po_date: PlainDate.make('2026-06-01'),
		currency: 'USD',
		amount: '250.00',
		lc_requested: false,
		is_cancelled: false,
		no_financing: false,
		// 2026-06-19 is Friday (regular payment day).
		payment_date: PlainDate.make('2026-06-19'),
		financings: []
	}
];

const ADVICE_ROWS: Record<AdviceStatus, AttentionData['bank_document']['rows']> = {
	failed: [
		{
			id: testId<'bank_document'>('bd1'),
			revision: 1,
			advice_reference: 'ADV-01',
			doc_type: 'drawdown_advice',
			advice_date: PlainDate.make('2026-06-14'),
			drawdown: { id: testId<'drawdown'>('dd1'), revision: 1, status: 'active' },
			extracted: null,
			read_status: 'failed'
		}
	],
	uploaded: [
		{
			id: testId<'bank_document'>('bd1'),
			revision: 1,
			advice_reference: 'ADV-01',
			doc_type: 'drawdown_advice',
			advice_date: PlainDate.make('2026-06-14'),
			drawdown: { id: testId<'drawdown'>('dd1'), revision: 1, status: 'active' },
			extracted: null,
			read_status: 'uploaded'
		}
	],
	checked: [
		{
			id: testId<'bank_document'>('bd1'),
			revision: 1,
			advice_reference: 'ADV-01',
			doc_type: 'drawdown_advice',
			advice_date: PlainDate.make('2026-06-14'),
			drawdown: null,
			extracted: null,
			read_status: 'checked'
		}
	]
};

const FX_DEAL_ROWS: AttentionData['fx_deal']['rows'] = [
	{
		id: testId<'fx_deal'>('fx1'),
		revision: 1,
		status: 'draft',
		bank_reference: 'FX-100',
		structure: 'fwd',
		pair: 'EURUSD',
		side: 'sell',
		trade_date: PlainDate.make('2026-06-01'),
		notional_currency: 'EUR',
		notional: '100000.00',
		leveraged_notional: null,
		strike: '1.20',
		knock_out: null,
		knock_out_type: null,
		knock_in: null,
		spot_reference: null,
		forward_reference: null,
		forward_reference_date: null,
		target: null,
		target_rule: 'prorata',
		dci_deposit_currency: null,
		dci_deposit_amount: null,
		dci_yield_pct: null,
		ended_on: null,
		bank: { id: testId<'bank'>('bank1'), revision: 1, code: 'DBS' },
		fixings: [
			{
				id: testId<'fx_fixing'>('fix1'),
				revision: 1,
				fixing_date: PlainDate.make('2026-06-12'),
				settlement_date: null,
				side: null,
				notional: null,
				leveraged_notional: null,
				strike: null,
				firm: true,
				condition: null,
				condition_side: null,
				condition_level: null,
				fixing_rate: null,
				outcome: null,
				settled_amount: null,
				note: null
			}
		]
	}
];

let todayStr: TodayChoice = '2026-06-15';
let adviceStatus: AdviceStatus = 'failed';
let poUrgency: PoUrgency = 'urgent';

export function setAdviceStatus(nextAdvice: AdviceStatus) {
	adviceStatus = nextAdvice;
}

export function setScheduleCase(nextToday: TodayChoice, nextPo: PoUrgency) {
	todayStr = nextToday;
	poUrgency = nextPo;
}

/**
 * Attention query windows keep valid pay-by ranges (`gte <= today <= lte`), and real multi-model exceptions
 * emit exact reason keys, action kinds, and deterministic chronological urgency ordering.
 */
export function attentionWindowsAndTriageSound() {
	const today = PlainDate.make(todayStr);
	const needs = needsAttention(today);
	const ttRule = needs.facility_form.where.or[0];
	if (ttRule.pay_by_date.gte > today || ttRule.pay_by_date.lte < today) return false;

	const data: AttentionData = {
		facility: { rows: FACILITY_ROWS },
		drawdown: { rows: DRAWDOWN_ROWS },
		purchase_order: { rows: poUrgency === 'urgent' ? PO_URGENT_ROWS : PO_REGULAR_ROWS },
		facility_form: { rows: [] },
		bank_document: { rows: ADVICE_ROWS[adviceStatus] },
		fx_deal: { rows: FX_DEAL_ROWS },
		fx_document: { rows: [] },
		fx_proposal: { rows: [] }
	};

	const items = attention(data, today);
	if (items.length !== 5) return false;

	// Deterministic chronological urgency ordering: dd1 (06-10), fx1 (06-12), bd1 (06-14), po1 (06-16/19), fac1 (07-10).
	for (let i = 1; i < items.length; i += 1) {
		const prev = items[i - 1]?.date ?? '9999';
		const curr = items[i]?.date ?? '9999';
		if (prev > curr) return false;
	}
	const expectedOrder = [
		'drawdown',
		'fx_deal',
		'bank_document',
		'purchase_order',
		'facility'
	] as const;
	for (let i = 0; i < expectedOrder.length; i += 1) {
		if (items[i]?.model !== expectedOrder[i]) return false;
	}

	const [dd, fx, bd, po, fac] = items;
	if (!dd || !fx || !bd || !po || !fac) return false;

	// 1. Overdue drawdown
	if (dd.reasons.length !== 1 || dd.reasons[0] !== 'app.alerts.past_due' || dd.action !== null) {
		return false;
	}

	// 2. Open draft FX deal with past unfixed fixing
	if (
		fx.reasons.length !== 2 ||
		!fx.reasons.includes('app.alerts.fx_confirm') ||
		!fx.reasons.includes('app.alerts.fx_rate') ||
		fx.action !== null
	) {
		return false;
	}

	// 3. Bank advice status -> exact reason & action kind
	const expectedAdviceReason =
		adviceStatus === 'failed'
			? 'app.alerts.advice_failed'
			: adviceStatus === 'uploaded'
				? 'app.alerts.advice_pending'
				: 'app.alerts.advice_unmatched';
	if (bd.reasons.length !== 1 || bd.reasons[0] !== expectedAdviceReason) return false;
	if (adviceStatus === 'checked') {
		if (bd.action !== null) return false;
	} else if (bd.action?.kind !== 'read') {
		return false;
	}

	// 4. Urgent vs regular PO -> exact earmark reason & earmark action
	const expectedPoReason =
		poUrgency === 'urgent' ? 'app.alerts.to_earmark_urgent' : 'app.alerts.to_earmark';
	if (
		po.reasons.length !== 1 ||
		po.reasons[0] !== expectedPoReason ||
		po.action?.kind !== 'earmark' ||
		po.action.po !== 'po1'
	) {
		return false;
	}

	// 5. High-utilisation facility (>= 80%) with upcoming review date
	return (
		fac.reasons.length === 2 &&
		fac.reasons.includes('app.alerts.high') &&
		fac.reasons.includes('app.alerts.reviews') &&
		fac.action === null
	);
}
