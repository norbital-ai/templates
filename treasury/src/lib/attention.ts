import type { Id, MessageKey, PlainDate, ReadAnswer } from '@norbital-ai/fuselage';
import { addDays } from './calculations.js';
import { ADVICE_NEEDS, gives } from './charges.js';
import { FX_DEAL_READ, workOut } from './fx.js';
import { urgentPayment } from './purchasing.js';
import type { ReadDocument } from './reading.js';
import { FACILITY_FIELDS, LINE_FIELDS, lineFigures, utilisation } from './treasury.js';

/** Advices not submitted to their line yet. Once a person has closed the line, its advice waits for nothing more. */
export const WAITING_ADVICES = {
	or: [
		{ read_status: { in: ['uploaded', 'failed'] } },
		{
			read_status: { eq: 'checked' },
			or: [
				{ drawdown: { is_null: true } },
				{ drawdown: { is: { status: { in: ['earmarked', 'applied', 'active', 'unclear'] } } } }
			]
		}
	]
} as const;

/**
 * The overview's Attention tab and the morning notification share their facts and rules. The reads are narrowed to
 * what needs attention on `today`; documents are there until they are read and filed.
 */
export const attentionRead = (today: PlainDate) =>
	({
		facility: {
			fields: [...FACILITY_FIELDS, 'review_date', 'expiry_date'],
			bank: { fields: ['code'] }
		},
		drawdown: {
			where: { status: { in: ['earmarked', 'applied', 'active', 'unclear'] } },
			fields: [
				...LINE_FIELDS,
				'discrepancy_note',
				'fx_rate_to_usd',
				'bank_reference',
				'expected_draw_date',
				'earliest_invoice_date',
				'lc_expiry_date'
			]
		},
		purchase_order: {
			where: {
				is_cancelled: { eq: false },
				or: [
					{
						lc_requested: { eq: true },
						financings: {
							none: {
								drawdown: {
									is: { or: [{ product: { eq: 'lc' } }, { lc_number: { is_null: false } }] }
								}
							}
						}
					},
					{
						no_financing: { eq: false },
						financings: { every: { drawdown: { is: { status: { eq: 'cancelled' } } } } }
					}
				]
			},
			fields: [
				'po_number',
				'po_date',
				'currency',
				'amount',
				'lc_requested',
				'no_financing',
				'payment_date'
			],
			financings: { fields: ['drawdown'], drawdown: { fields: ['product', 'lc_number', 'status'] } }
		},
		facility_form: {
			where: {
				or: [
					{
						facility_required: { eq: 'tt' },
						pay_by_date: { gte: addDays(today, -7), lte: addDays(today, 14) }
					},
					{ read_status: { in: ['differs', 'failed'] } },
					{ read_status: { eq: 'uploaded' }, attachments: { some: {} } }
				]
			},
			fields: [
				'po_number',
				'currency',
				'amount',
				'pay_by_date',
				'facility_required',
				'read_status'
			],
			attachments: { fields: [] }
		},
		bank_document: {
			where: WAITING_ADVICES,
			fields: [
				'revision',
				'advice_reference',
				'doc_type',
				'advice_date',
				'drawdown',
				'extracted',
				'read_status'
			]
		},
		fx_deal: {
			where: { status: { in: ['draft', 'live'] } },
			fields: FX_DEAL_READ.fx_deal.fields,
			fixings: FX_DEAL_READ.fx_deal.fixings,
			limit: 1000
		},
		fx_document: {
			where: { read_status: { in: ['uploaded', 'checked', 'failed'] } },
			fields: ['revision', 'kind', 'bank_reference', 'trade_date', 'read_status']
		},
		fx_proposal: {
			where: {
				or: [
					{ read_status: { in: ['uploaded', 'failed'] } },
					{ read_status: { eq: 'checked' }, read_note: { is_null: false } }
				]
			},
			fields: ['revision', 'title', 'read_status']
		}
	}) as const;

/** What one click does about an item: its document is read again, or its order earmarked. */
type AttentionAction =
	| { readonly kind: 'read'; readonly document: ReadDocument }
	| { readonly kind: 'earmark'; readonly po: Id<'purchase_order'> };

export type AttentionItem = {
	readonly id: string;
	readonly model:
		| 'drawdown'
		| 'facility'
		| 'purchase_order'
		| 'facility_form'
		| 'bank_document'
		| 'fx_deal'
		| 'fx_document'
		| 'fx_proposal';
	readonly reference: string;
	readonly date: string | null;
	readonly money: { readonly amount: string; readonly currency: string } | null;
	readonly reasons: readonly MessageKey[];
	readonly action: AttentionAction | null;
};

/** One item per record; overlapping conditions become reasons on that item. */
export function attention(
	data: ReadAnswer<ReturnType<typeof attentionRead>>,
	today: string
): AttentionItem[] {
	const items: AttentionItem[] = [];
	for (const line of data.drawdown.rows) {
		const reasons: MessageKey[] = [];
		if (line.status === 'unclear') reasons.push('app.alerts.unclear');
		if (line.discrepancy_note !== null) reasons.push('app.alerts.check');
		if (line.status === 'earmarked') {
			if (line.expected_draw_date !== null && line.expected_draw_date < today)
				reasons.push('app.alerts.stale');
		} else {
			if (line.due_date !== null && line.due_date <= addDays(today, 7))
				reasons.push(line.due_date < today ? 'app.alerts.past_due' : 'app.alerts.due');
			if (
				['lc', 'import_bill', 'da', 'tb'].includes(line.product) &&
				line.due_date !== null &&
				line.due_date <= addDays(today, 14)
			)
				reasons.push('app.alerts.bills');
			if (
				line.product === 'lc' &&
				line.lc_expiry_date !== null &&
				line.lc_expiry_date <= addDays(today, 14)
			)
				reasons.push('app.alerts.lc_expiry');
		}
		const latest = lineFigures(
			line,
			data.facility.rows.find((f) => f.id === line.facility) ?? null
		).latest_due_date;
		if (latest !== null && line.due_date !== null && line.due_date > latest)
			reasons.push('app.alerts.late');
		if (reasons.length > 0)
			items.push({
				id: line.id,
				model: 'drawdown',
				reference: line.bank_reference ?? line.product.toUpperCase(),
				date: line.due_date ?? line.expected_draw_date,
				money: { amount: line.amount, currency: line.currency },
				reasons,
				action: null
			});
	}
	const high = new Set(
		utilisation(data.facility.rows, data.drawdown.rows)
			.banks.filter((b) => b.high)
			.map((b) => b.bank)
	);
	for (const facility of data.facility.rows) {
		if (facility.status !== 'active') continue;
		const reasons: MessageKey[] = [];
		if (high.has(facility.bank?.code ?? '—')) reasons.push('app.alerts.high');
		if (facility.review_date === null) reasons.push('app.alerts.no_review');
		else if (facility.review_date <= addDays(today, 60)) reasons.push('app.alerts.reviews');
		if (reasons.length > 0)
			items.push({
				id: facility.id,
				model: 'facility',
				reference: facility.name,
				date: facility.review_date,
				money: null,
				reasons,
				action: null
			});
	}
	for (const po of data.purchase_order.rows) {
		const reasons: MessageKey[] = [];
		const lines = po.financings.flatMap((f) => (f.drawdown === null ? [] : [f.drawdown]));
		if (po.lc_requested && !lines.some((d) => d.product === 'lc' || d.lc_number != null))
			reasons.push('app.alerts.lcs');
		const needsEarmark = !po.no_financing && lines.every((d) => d.status === 'cancelled');
		if (needsEarmark)
			reasons.push(
				urgentPayment(po.payment_date) ? 'app.alerts.to_earmark_urgent' : 'app.alerts.to_earmark'
			);
		if (reasons.length > 0)
			items.push({
				id: po.id,
				model: 'purchase_order',
				reference: po.po_number ?? '—',
				date: po.payment_date ?? po.po_date,
				money: po.amount === null ? null : { amount: po.amount, currency: po.currency },
				reasons,
				action: needsEarmark ? { kind: 'earmark', po: po.id } : null
			});
	}
	for (const form of data.facility_form.rows) {
		const reasons: MessageKey[] = [];
		if (
			form.facility_required === 'tt' &&
			form.pay_by_date !== null &&
			form.pay_by_date >= addDays(today, -7) &&
			form.pay_by_date <= addDays(today, 14)
		)
			reasons.push('app.alerts.tt');
		const waiting = form.read_status === 'uploaded' && form.attachments.length > 0;
		if (form.read_status === 'failed') reasons.push('app.alerts.form_failed');
		if (waiting) reasons.push('app.alerts.form_pending');
		if (form.read_status === 'differs') reasons.push('app.alerts.form_check');
		items.push({
			id: form.id,
			model: 'facility_form',
			reference: form.po_number ?? '—',
			date: form.pay_by_date,
			money:
				form.amount === null || form.currency === null
					? null
					: { amount: form.amount, currency: form.currency },
			reasons,
			action:
				waiting || form.read_status === 'failed'
					? { kind: 'read', document: { model: 'facility_form', id: form.id } }
					: null
		});
	}
	for (const doc of data.bank_document.rows)
		items.push({
			id: doc.id,
			model: 'bank_document',
			reference: doc.advice_reference ?? doc.doc_type,
			date: doc.advice_date,
			money: null,
			reasons: [
				doc.read_status === 'failed'
					? 'app.alerts.advice_failed'
					: doc.read_status === 'uploaded'
						? 'app.alerts.advice_pending'
						: doc.drawdown === null
							? 'app.alerts.advice_unmatched'
							: doc.extracted !== null && !gives(doc.extracted, ADVICE_NEEDS[doc.doc_type])
								? 'app.alerts.advice_incomplete'
								: 'app.alerts.advice_review'
			],
			action:
				doc.read_status === 'checked'
					? null
					: { kind: 'read', document: { ...doc, model: 'bank_document' } }
		});
	for (const deal of data.fx_deal.rows) {
		const reasons: MessageKey[] = [];
		if (deal.status === 'draft') reasons.push('app.alerts.fx_confirm');
		const worked = workOut(deal, deal.fixings);
		const open = new Set(worked.results.filter((r) => r.outcome === null).map((r) => r.id));
		const waiting = deal.fixings
			.filter((f) => f.fixing_date < today && open.has(f.id))
			.map((f) => f.fixing_date)
			.sort();
		if (waiting.length > 0) reasons.push('app.alerts.fx_rate');
		if (reasons.length > 0)
			items.push({
				id: deal.id,
				model: 'fx_deal',
				reference: deal.bank_reference ?? deal.pair,
				date: waiting[0] ?? deal.trade_date,
				money:
					deal.notional === null
						? null
						: { amount: deal.notional, currency: deal.notional_currency ?? deal.pair.slice(0, 3) },
				reasons,
				action: null
			});
	}
	for (const doc of data.fx_document.rows)
		items.push({
			id: doc.id,
			model: 'fx_document',
			reference: doc.bank_reference ?? doc.kind,
			date: doc.trade_date,
			money: null,
			reasons: [
				doc.read_status === 'failed'
					? 'app.alerts.fx_failed'
					: doc.read_status === 'uploaded'
						? 'app.alerts.fx_pending'
						: 'app.alerts.fx_document'
			],
			action:
				doc.read_status === 'checked'
					? null
					: { kind: 'read', document: { ...doc, model: 'fx_document' } }
		});
	for (const proposal of data.fx_proposal.rows)
		items.push({
			id: proposal.id,
			model: 'fx_proposal',
			reference: proposal.title ?? '—',
			date: null,
			money: null,
			reasons: [
				proposal.read_status === 'failed'
					? 'app.alerts.fx_proposal_failed'
					: proposal.read_status === 'uploaded'
						? 'app.alerts.fx_proposal_pending'
						: 'app.alerts.fx_proposal_check'
			],
			action:
				proposal.read_status === 'checked'
					? null
					: { kind: 'read', document: { ...proposal, model: 'fx_proposal' } }
		});
	return items.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));
}
