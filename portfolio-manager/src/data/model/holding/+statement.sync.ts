import { msg, sync, type Finding, type NoticeMsg, type SyncRow } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';

/**
 * A bank statement as a sheet, over the book: a row updates the line with its ticker, else its ISIN, else its name, in
 * the same currency, and any other row is a new line. An empty cell leaves what the line holds; the totals it leaves
 * out are worked out (`valuation.ts`). Export writes the book as the same sheet.
 */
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
		price_date: { kind: 'date', optional: true },
		detail: { kind: 'text', optional: true },
		research_direction: { kind: 'text', optional: true }
	},
	read: function* ({ records }, ctx) {
		const { holding } = yield* ctx.query({
			holding: { fields: ['instrument', 'symbol', 'isin', 'asset_class', 'currency'] }
		});
		const key = (code: string, currency: string) => `${code.trim().toUpperCase()}:${currency}`;
		/** The book by each code a line goes by; a ticker's line before an ISIN's, an ISIN's before a name's. */
		const book = new Map(
			(['instrument', 'isin', 'symbol'] as const).flatMap((code) =>
				holding.rows.flatMap((row) =>
					row[code] ? [[key(row[code], row.currency), row] as const] : []
				)
			)
		);
		const findings: Finding[] = [];
		const rows: (Omit<SyncRow<'holding'>, '$id' | '$version'> & { readonly $at: number })[] = [];
		const seen = new Set<string>();
		for (const rec of records) {
			const refuse = (field: string, message: NoticeMsg) =>
				findings.push({ at: rec.$at, field, message, severity: 'refuse' });
			const line = [rec.symbol, rec.isin, rec.instrument]
				.map((code) => (code ? book.get(key(code, rec.currency)) : undefined))
				.find((row) => row !== undefined);
			const instrument = line?.instrument ?? rec.instrument.trim();
			const asset_class = rec.asset_class ?? line?.asset_class;
			const owned = (['value_base', 'market_value'] as const).find(
				(field) =>
					rec[field] != null && BigDecimal.isPositive(BigDecimal.fromStringUnsafe(rec[field]))
			);
			if (instrument === '') refuse('instrument', 'errors.statement_instrument_required');
			else if (seen.has(key(instrument, rec.currency)))
				refuse('instrument', msg('errors.statement_instrument_twice', { instrument }));
			else if (asset_class === 'loan' && owned !== undefined)
				refuse(owned, 'errors.statement_loan_is_owed');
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
					...(rec.price_date == null ? {} : { price_date: rec.price_date }),
					...(rec.detail?.trim() ? { detail: rec.detail.trim() } : {}),
					...(rec.research_direction?.trim()
						? { research_direction: rec.research_direction.trim() }
						: {})
				});
			seen.add(key(instrument, rec.currency));
		}
		return { rows, findings };
	},
	write: function* (_input, ctx) {
		const { holding } = yield* ctx.query({
			holding: {
				fields: [
					'instrument',
					'symbol',
					'isin',
					'asset_class',
					'currency',
					'quantity',
					'avg_cost',
					'unit_price',
					'fx_rate',
					'cost_value',
					'market_value',
					'value_base',
					'accrued_interest',
					'price_date',
					'detail',
					'research_direction'
				],
				order_by: { value_base: 'desc' }
			}
		});
		return holding.rows;
	}
});
