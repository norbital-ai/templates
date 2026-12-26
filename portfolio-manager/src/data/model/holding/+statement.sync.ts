import { msg, sync, type Finding, type NoticeMsg, type SyncRow } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import { dec } from '../../../lib/portfolio/format.ts';

export default sync('holding', 'statement', {
	with: 'file',
	parser: ['xlsx', 'csv'],
	schema: {
		instrument: { kind: 'text' },
		symbol: { kind: 'text', optional: true },
		isin: { kind: 'text', optional: true },
		asset_class: {
			kind: 'enum',
			values: ['equity', 'structured', 'fund', 'bond', 'metal', 'cash', 'loan', 'other'],
			optional: true
		},
		currency: { kind: 'currency' },
		quantity: { kind: 'decimal', scale: 4, optional: true },
		avg_cost: { kind: 'decimal', scale: 4, optional: true },
		unit_price: { kind: 'decimal', scale: 4, optional: true },
		fx_rate: { kind: 'decimal', scale: 6, optional: true },
		cost_value: { kind: 'decimal', scale: 2, optional: true },
		market_value: { kind: 'decimal', scale: 2, optional: true },
		value_base: { kind: 'decimal', scale: 2, optional: true },
		accrued_interest: { kind: 'decimal', scale: 2, optional: true },
		risk_rating: { kind: 'int', optional: true, min: 1, max: 5 },
		price_date: { kind: 'date', optional: true },
		detail: { kind: 'text', optional: true },
		research_direction: { kind: 'text', optional: true }
	},
	read: function* ({ records }, ctx) {
		const holding = yield* ctx.query.holding({ name: 'statement' });
		const key = (code: string, currency: string) => `${code.trim().toUpperCase()}:${currency}`;
		const bySymbol = new Map<string, (typeof holding.rows)[number]>();
		const byIsin = new Map<string, (typeof holding.rows)[number]>();
		const byInstrument = new Map<string, (typeof holding.rows)[number]>();
		for (const row of holding.rows) {
			if (row.symbol) bySymbol.set(key(row.symbol, row.currency), row);
			if (row.isin) byIsin.set(key(row.isin, row.currency), row);
			byInstrument.set(key(row.instrument, row.currency), row);
		}

		const findings: Finding[] = [];
		const rows: (Omit<SyncRow<'holding'>, '$id' | '$version'> & { readonly $at: number })[] = [];
		const seen = new Set<string>();

		for (const rec of records) {
			const refuse = (field: string, message: NoticeMsg) =>
				findings.push({ at: rec.$at, field, message, severity: 'refuse' });

			const line =
				(rec.symbol?.trim() ? bySymbol.get(key(rec.symbol, rec.currency)) : undefined) ??
				(rec.isin?.trim() ? byIsin.get(key(rec.isin, rec.currency)) : undefined) ??
				(rec.instrument.trim() ? byInstrument.get(key(rec.instrument, rec.currency)) : undefined);

			const instrument = line?.instrument ?? rec.instrument.trim();
			const asset_class = rec.asset_class ?? line?.asset_class;

			const positiveField = (['value_base', 'market_value'] as const).find(
				(field) => rec[field] != null && BigDecimal.isPositive(dec(rec[field]))
			);
			const derivedLoanPositive =
				asset_class === 'loan' &&
				rec.value_base == null &&
				rec.market_value == null &&
				rec.unit_price != null &&
				BigDecimal.isPositive(
					BigDecimal.multiply(dec(rec.quantity ?? line?.quantity ?? '1'), dec(rec.unit_price))
				);
			const badFx = rec.fx_rate != null && !BigDecimal.isPositive(dec(rec.fx_rate));

			if (instrument === '') refuse('instrument', 'errors.statement_instrument_required');
			else if (seen.has(key(instrument, rec.currency)))
				refuse('instrument', msg('errors.statement_instrument_twice', { instrument }));
			else if (badFx) refuse('fx_rate', 'errors.fx_rate_positive');
			else if (asset_class === 'loan' && positiveField !== undefined)
				refuse(positiveField, 'errors.statement_loan_is_owed');
			else if (derivedLoanPositive) refuse('unit_price', 'errors.statement_loan_is_owed');
			else
				rows.push({
					$at: rec.$at,
					instrument,
					currency: rec.currency,
					...(asset_class === undefined ? {} : { asset_class }),
					...(rec.symbol?.trim() ? { symbol: rec.symbol.trim() } : {}),
					...(rec.isin?.trim() ? { isin: rec.isin.trim() } : {}),
					...(rec.quantity == null ? {} : { quantity: rec.quantity }),
					...(rec.avg_cost == null ? {} : { avg_cost: rec.avg_cost }),
					...(rec.unit_price == null ? {} : { unit_price: rec.unit_price }),
					...(rec.fx_rate == null ? {} : { fx_rate: rec.fx_rate }),
					...(rec.cost_value == null ? {} : { cost_value: rec.cost_value }),
					...(rec.market_value == null ? {} : { market_value: rec.market_value }),
					...(rec.value_base == null ? {} : { value_base: rec.value_base }),
					...(rec.accrued_interest == null ? {} : { accrued_interest: rec.accrued_interest }),
					...(rec.risk_rating == null ? {} : { risk_rating: rec.risk_rating }),
					...(rec.price_date == null ? {} : { price_date: rec.price_date }),
					...(rec.detail?.trim() ? { detail: rec.detail.trim() } : {}),
					...(rec.research_direction?.trim()
						? { research_direction: rec.research_direction.trim() }
						: {})
				});
			if (instrument !== '') seen.add(key(instrument, rec.currency));
		}
		return { rows, findings };
	},
	write: function* (_input, ctx) {
		const holding = yield* ctx.query.holding({
			name: 'statement',
			order_by: { value_base: 'desc' }
		});
		return holding.rows;
	}
});
