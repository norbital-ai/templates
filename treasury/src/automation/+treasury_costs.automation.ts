import { automation, type QueryRow } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { addMonths } from '../service/calculations/+service.ts';
import { PRODUCT_CODES } from '../service/products/+service.ts';
import {
	QUOTE_NOTES,
	QUOTE_NOTE_KEYS,
	bankSummary,
	chargesSummary,
	compareInvoice,
	decodeFeeRow,
	rateByMonth,
	rateDates,
	ratesRead
} from '../service/treasury/+service.ts';

export default automation({
	mode: 'call',
	description: 'automations.treasury_costs.description',
	input: {
		as_of: { kind: 'date' },
		amount: { kind: 'decimal', scale: 2, optional: true },
		tenor: { kind: 'int', min: 1, optional: true },
		product: { kind: 'enum', values: PRODUCT_CODES },
		supplier: { kind: 'ref', to: 'business_partner', optional: true }
	},
	output: {
		kind: 'object',
		fields: {
			facilities: {
				kind: 'object',
				many: true,
				fields: {
					id: { kind: 'ref', to: 'facility' },
					name: { kind: 'text' },
					bank_code: { kind: 'text' }
				}
			},
			quotes: {
				kind: 'object',
				many: true,
				fields: {
					facility: { kind: 'ref', to: 'facility' },
					facility_name: { kind: 'text' },
					bank: { kind: 'text' },
					rate: { kind: 'text', optional: true },
					interest: { kind: 'text', optional: true },
					charges: { kind: 'text', optional: true },
					total: { kind: 'text', optional: true },
					all_in_pct: { kind: 'text', optional: true },
					note_keys: { kind: 'enum', values: QUOTE_NOTE_KEYS, many: true },
					ok: { kind: 'bool' }
				}
			},
			summary: {
				kind: 'object',
				many: true,
				fields: {
					facility: { kind: 'ref', to: 'facility' },
					facility_name: { kind: 'text' },
					bank: { kind: 'text' },
					latest_rate: { kind: 'text', optional: true },
					recent_rate: { kind: 'text', optional: true },
					spread_bps: { kind: 'int', optional: true },
					book_rate: { kind: 'text', optional: true },
					margin_pct: { kind: 'text', optional: true },
					available: { kind: 'text' },
					charges_pct: { kind: 'text', optional: true },
					charges_pa: { kind: 'text', optional: true },
					all_in_pct: { kind: 'text', optional: true },
					rank: { kind: 'int', optional: true }
				}
			},
			months: { kind: 'text', many: true },
			heat: {
				kind: 'object',
				many: true,
				fields: {
					bank: { kind: 'text' },
					values: { kind: 'record', of: { kind: 'text', optional: true } }
				}
			}
		}
	},
	policies: ['reports'],
	starters: ['treasury', 'finance', 'viewer'],
	run: function* ({ as_of, amount, tenor, product, supplier }, ctx) {
		const since = addMonths(as_of, -11);
		const lines: QueryRow<'drawdown', 'figures'>[] = [];
		yield* ctx.query.drawdown(
			{
				name: 'figures',
				where: {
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
				},
				limit: 500,
				as_of: 'approved'
			},
			function* (batch) {
				lines.push(...batch);
			}
		);
		const { facility, facility_fee, sub_limit, supplier_bank, rate_dates } = yield* Effect.all(
			{
				facility: ctx.query.facility({ name: 'terms' }),
				facility_fee: ctx.query.facility_fee({ name: 'row' }),
				sub_limit: ctx.query.sub_limit({ name: 'row' }),
				supplier_bank: ctx.query.supplier_bank({
					name: 'default',
					where: { supplier: { in: supplier == null ? [] : [supplier] } },
					omit: ['supplier']
				}),
				rate_dates: ctx.query.fx_rate({ name: 'rates', ...rateDates(since) })
			},
			{ concurrency: 'unbounded' }
		);
		const facilities = facility.rows;

		const rateReq = ratesRead(rate_dates.rows, {
			day: since,
			currencies: [
				...new Set(
					facility_fee.rows.flatMap((f) =>
						[f.currency, f.minimum_currency].flatMap((c) => (c === null || c === 'USD' ? [] : [c]))
					)
				)
			]
		});
		const fxRows =
			rateReq === null ? [] : (yield* ctx.query.fx_rate({ name: 'rates', ...rateReq })).rows;

		const eligible =
			supplier == null
				? null
				: new Set(supplier_bank.rows.flatMap((s) => (s.bank === null ? [] : [s.bank.code])));

		const facilityNames = new Map<string, string>(facilities.map((f) => [f.id, f.name]));
		const banks = new Map(facilities.map((f) => [f.id, f.bank?.code ?? '—']));
		const fees = facility_fee.rows.flatMap((row) => {
			const decoded = decodeFeeRow(row);
			return decoded === null ? [] : [decoded];
		});
		const quotes =
			amount != null && tenor != null && Number(amount) > 0 && tenor > 0
				? compareInvoice(
						{ amount, tenor, product, eligible, supplier: supplier ?? null, as_of },
						facilities,
						lines,
						fees,
						fxRows,
						sub_limit.rows
					).map((q) => ({
						facility: q.facility,
						facility_name: facilityNames.get(q.facility) ?? '—',
						bank: q.bank,
						rate: q.rate,
						interest: q.interest,
						charges: q.charges,
						total: q.total,
						all_in_pct: q.all_in_pct,
						note_keys: q.notes.map((n) => QUOTE_NOTES[n]),
						ok: q.ok
					}))
				: [];
		const summary = bankSummary(
			facilities,
			lines,
			as_of,
			chargesSummary(lines, banks, fees, fxRows, as_of)
		).map((row) => ({
			...row,
			facility_name: facilityNames.get(row.facility) ?? '—'
		}));
		const rawHeat = rateByMonth(lines, banks, as_of);
		const months = Object.keys(rawHeat[0] ?? {}).filter((k) => k !== 'bank');
		const heat = rawHeat.map((row) => {
			const values: Record<string, string | null> = {};
			for (const [k, v] of Object.entries(row)) {
				if (k !== 'bank') values[k] = typeof v === 'string' ? v : null;
			}
			return { bank: row.bank ?? 'all', values };
		});
		return {
			facilities: facilities.map((f) => ({
				id: f.id,
				name: f.name,
				bank_code: f.bank?.code ?? '—'
			})),
			quotes,
			summary,
			months,
			heat
		};
	}
});
