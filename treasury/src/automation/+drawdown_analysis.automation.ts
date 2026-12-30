import { automation, type QueryRow } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	accruedDays,
	addMonths,
	decimal,
	interest,
	sum,
	tenorDays,
	text
} from '../service/calculations/+service.ts';
import { CHARGE_TYPES } from '../service/charges/+service.ts';
import { PRODUCTS } from '../service/products/+service.ts';
import {
	QUOTE_NOTES,
	QUOTE_NOTE_KEYS,
	WARNING_KEYS,
	compareInvoice,
	decodeFeeRow,
	estimateCharges,
	headroom,
	lineFigures,
	lineWarnings,
	rateDates,
	ratesRead,
	subLimitUsage,
	type Stage
} from '../service/treasury/+service.ts';

export default automation({
	mode: 'call',
	description: 'automations.drawdown_analysis.description',
	input: { drawdown: { kind: 'ref', to: 'drawdown' } },
	output: {
		kind: 'object',
		fields: {
			tenor_days: { kind: 'int', optional: true },
			interest_to_maturity: { kind: 'text', optional: true },
			accrued_today: { kind: 'text', optional: true },
			latest_due_date: { kind: 'date', optional: true },
			charges: {
				kind: 'object',
				many: true,
				fields: {
					stage: { kind: 'enum', values: ['drawdown', 'settlement'] },
					charge_type: { kind: 'enum', values: CHARGE_TYPES },
					currency: { kind: 'currency' },
					amount: { kind: 'text', optional: true },
					description: { kind: 'text', optional: true },
					actual: { kind: 'bool' }
				}
			},
			has_missing_fx: { kind: 'bool' },
			warnings: {
				kind: 'object',
				many: true,
				fields: {
					key: { kind: 'enum', values: WARNING_KEYS },
					values: { kind: 'record', of: { kind: 'text' } }
				}
			},
			orders: {
				kind: 'object',
				many: true,
				fields: {
					id: { kind: 'ref', to: 'purchase_order' },
					po_number: { kind: 'text' },
					po_date: { kind: 'date', optional: true },
					currency: { kind: 'currency', optional: true },
					amount: { kind: 'text', optional: true }
				}
			},
			room: {
				kind: 'object',
				many: true,
				fields: {
					facility: { kind: 'ref', to: 'facility' },
					bank: { kind: 'text' },
					name: { kind: 'text' },
					limit: { kind: 'text' },
					used: { kind: 'text' },
					earmarked: { kind: 'text' },
					available: { kind: 'text' }
				}
			},
			allocation_quotes: {
				kind: 'object',
				many: true,
				fields: {
					rank: { kind: 'int' },
					facility: { kind: 'ref', to: 'facility' },
					facility_name: { kind: 'text' },
					bank: { kind: 'text' },
					ok: { kind: 'bool' },
					all_in_pct: { kind: 'text', optional: true },
					total: { kind: 'text', optional: true },
					available: { kind: 'text', optional: true },
					note_keys: { kind: 'enum', values: QUOTE_NOTE_KEYS, many: true }
				}
			}
		}
	},
	policies: ['reports'],
	starters: ['treasury', 'finance', 'viewer'],
	run: function* ({ drawdown: lineId }, ctx) {
		const today = ctx.today;
		const since = addMonths(today, -11);
		const { drawdown, drawdown_charge, po_financing } = yield* Effect.all(
			{
				drawdown: ctx.query.drawdown({ name: 'row', where: { id: { eq: lineId } }, limit: 1 }),
				drawdown_charge: ctx.query.drawdown_charge({
					name: 'row',
					where: { drawdown: { eq: lineId } }
				}),
				po_financing: ctx.query.po_financing({
					name: 'default',
					where: { drawdown: { eq: lineId } },
					omit: ['drawdown']
				})
			},
			{ concurrency: 'unbounded' }
		);
		const record = drawdown.rows[0];
		if (record === undefined) return yield* ctx.refuse('errors.line_not_open');

		const isOpen =
			record.status === 'earmarked' || record.status === 'applied' || record.status === 'active';
		const isEarmark = record.status === 'earmarked';

		const own = record.facility === null ? [] : [record.facility];
		const ofFacility = isEarmark ? {} : { where: { facility: { in: own } } };
		const { facility_terms, facility_fee, sub_limit, supplier_bank } = yield* Effect.all(
			{
				facility_terms: ctx.query.facility({
					name: 'terms',
					...(isEarmark ? {} : { where: { id: { in: own } } })
				}),
				facility_fee: ctx.query.facility_fee({ name: 'row', ...ofFacility }),
				sub_limit: ctx.query.sub_limit({ name: 'row', ...ofFacility }),
				supplier_bank: ctx.query.supplier_bank({
					name: 'default',
					where: { supplier: { in: record.supplier === null ? [] : [record.supplier] } },
					omit: ['supplier']
				})
			},
			{ concurrency: 'unbounded' }
		);
		const facilities = facility_terms.rows;
		const subLimits = isOpen ? sub_limit.rows : [];

		const fees = facility_fee.rows.flatMap((row) => {
			const decoded = decodeFeeRow(row);
			return decoded === null ? [] : [decoded];
		});
		const feeCurrencies = [
			...new Set(
				facility_fee.rows.flatMap((f) =>
					[f.currency, f.minimum_currency].flatMap((c) => (c === null || c === 'USD' ? [] : [c]))
				)
			)
		];
		const rateAnchor =
			record.start_date !== null && record.start_date < since ? record.start_date : since;
		const fxRows =
			feeCurrencies.length === 0
				? []
				: yield* (function* () {
						const found = yield* ctx.query.fx_rate({ name: 'rates', ...rateDates(rateAnchor) });
						const read = ratesRead(found.rows, { day: since, currencies: feeCurrencies });
						return read === null ? [] : (yield* ctx.query.fx_rate({ name: 'rates', ...read })).rows;
					})();

		const peerLines: QueryRow<'drawdown', 'figures', 'charges' | 'charge_rate_pct'>[] = [];
		if (isEarmark || (isOpen && record.facility !== null))
			yield* ctx.query.drawdown(
				{
					name: 'figures',
					where: isEarmark
						? {
								or: [
									{ status: { in: ['earmarked', 'applied', 'active', 'unclear'] } },
									{
										status: { eq: 'settled' },
										or: [
											{ start_date: { gte: since } },
											{ start_date: { is_null: true }, application_date: { gte: since } }
										]
									}
								]
							}
						: { facility: { in: own }, status: { in: ['earmarked', 'applied', 'active'] } },
					limit: 500,
					omit: ['charges', 'charge_rate_pct'],
					as_of: 'approved'
				},
				function* (batch) {
					peerLines.push(...batch);
				}
			);

		const eligibleCodes =
			!isOpen || record.supplier === null
				? null
				: supplier_bank.rows.flatMap((s) => (s.bank === null ? [] : [s.bank.code]));

		const facility = facilities.find((f) => f.id === record.facility) ?? null;
		const facilityNames = new Map<string, string>(facilities.map((f) => [f.id, f.name]));
		const rounding = facility?.interest_rounding ?? 'nearest_cent';
		const calculated = lineFigures(record, facility);
		const accrued = interest(
			record.amount,
			record.interest_rate_pct,
			accruedDays(record.start_date, record.due_date, today),
			record.day_count_basis,
			rounding
		);
		const actualStages: Stage[] = [...new Set(drawdown_charge.rows.map((c) => c.stage))];
		const estimates = estimateCharges(
			record,
			fees,
			actualStages,
			fxRows,
			record.start_date ?? today
		);
		const chargeTypeOf = (value: string) =>
			CHARGE_TYPES.find((c) => c === value) ?? ('other' as const);
		const charges = [
			...drawdown_charge.rows.map((c) => ({
				stage: c.stage,
				charge_type: c.charge_type,
				currency: c.currency,
				amount: c.amount,
				description: c.description,
				actual: true
			})),
			...estimates.map((c) => ({
				stage: c.stage,
				charge_type: chargeTypeOf(c.charge_type),
				currency: 'USD' as const,
				amount: c.amount,
				description: null,
				actual: false
			}))
		];
		const openLines = peerLines.filter(
			(l) => l.status === 'earmarked' || l.status === 'applied' || l.status === 'active'
		);
		const warnings = lineWarnings(record, {
			facility,
			offered: facility?.bank?.offered_products ?? [],
			lines: openLines,
			eligible_banks: eligibleCodes,
			sub_limits: subLimitUsage(record, subLimits, openLines),
			today
		}).map((w) => ({
			key: w.key,
			values: Object.fromEntries(Object.entries(w.values).map(([k, v]) => [k, String(v)]))
		}));

		const room = isEarmark ? headroom(facilities, openLines, record.id) : [];
		const roomByFacility = new Map<string, string>(room.map((r) => [r.facility, r.available]));
		const amountUsd =
			decimal(record.amount_usd).value > 0n
				? record.amount_usd
				: record.currency === 'USD' && decimal(record.amount).value > 0n
					? record.amount
					: null;
		const allocationQuotes =
			isEarmark && amountUsd !== null
				? compareInvoice(
						{
							amount: amountUsd,
							tenor: Math.max(
								1,
								record.terms_days ??
									tenorDays(record.start_date ?? record.expected_draw_date, record.due_date) ??
									90
							),
							product: PRODUCTS[record.product].trade ? record.product : 'if',
							eligible:
								eligibleCodes === null || eligibleCodes.length === 0
									? null
									: new Set(eligibleCodes),
							supplier: record.supplier,
							as_of: today
						},
						facilities,
						peerLines.filter((l) => l.id !== record.id),
						fees,
						fxRows,
						subLimits
					).map((q, index) => ({
						rank: index + 1,
						facility: q.facility,
						facility_name: facilityNames.get(q.facility) ?? '—',
						bank: q.bank,
						ok: q.ok,
						all_in_pct: q.all_in_pct,
						total: q.total,
						available: roomByFacility.get(q.facility) ?? null,
						note_keys: q.notes.map((n) => QUOTE_NOTES[n])
					}))
				: [];

		const orders = po_financing.rows.flatMap((l) =>
			l.purchase_order === null
				? []
				: [
						{
							id: l.purchase_order.id,
							po_number: l.purchase_order.po_number ?? '—',
							po_date: l.purchase_order.po_date,
							currency: l.purchase_order.currency,
							amount: text(sum(l.purchase_order.lines.map((line) => decimal(line.amount))))
						}
					]
		);

		return {
			tenor_days: calculated.tenor_days,
			interest_to_maturity: calculated.interest_to_maturity,
			accrued_today: accrued,
			latest_due_date: calculated.latest_due_date,
			charges,
			has_missing_fx: estimates.some((e) => e.amount === null),
			warnings,
			orders,
			room,
			allocation_quotes: allocationQuotes
		};
	}
});
