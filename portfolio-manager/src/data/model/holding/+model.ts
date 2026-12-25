import { model } from '@norbital-ai/fuselage';
import { withTotals } from './valuation.ts';

/**
 * One line of the book: a security, a cash balance or a facility. The research on the line lives
 * here too: the direction the agent should follow, and the insights with the references behind them.
 */
export default model('holding', {
	description: 'models.holding.description',
	icon: 'lucide:trending-up',
	record_label: 'record.instrument',
	fields: {
		instrument: { kind: 'text' },
		symbol: {
			kind: 'text',
			optional: true
		},
		isin: { kind: 'text', optional: true },
		asset_class: {
			kind: 'enum',
			values: ['equity', 'structured', 'fund', 'bond', 'metal', 'cash', 'loan', 'other'],
			default: 'equity'
		},
		currency: { kind: 'currency' },
		quantity: { kind: 'decimal', scale: 4, default: 1 },
		/** What a unit cost and is worth on the statement, in the line's currency, and base per unit of that currency; the totals below are worked out from them (`valuation.ts`). */
		avg_cost: { kind: 'decimal', scale: 4, optional: true },
		unit_price: { kind: 'decimal', scale: 4, optional: true },
		fx_rate: { kind: 'decimal', scale: 6, optional: true },
		cost_value: { kind: 'decimal', scale: 2, optional: true },
		market_value: { kind: 'decimal', scale: 2, default: 0 },
		value_base: { kind: 'decimal', scale: 2 },
		unrealised_pl: { kind: 'decimal', scale: 2, optional: true },
		/** Interest earned and not yet paid (a time deposit's), in the line's currency: part of what the line is worth. */
		accrued_interest: { kind: 'decimal', scale: 2, optional: true },
		risk_rating: { kind: 'int', optional: true, min: 1, max: 5 },
		price_date: { kind: 'date', optional: true },
		detail: { kind: 'text', optional: true },
		documents: {
			kind: 'file',
			accept: ['application/pdf', 'image/png', 'image/jpeg', 'text/csv'],
			max: '32MiB',
			many: true,
			optional: true
		},
		sources: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'url',
			fields: { label: { kind: 'text' }, url: { kind: 'text' } }
		},
		research_direction: {
			kind: 'text',
			optional: true
		},
		quote_basis: {
			kind: 'object',
			optional: true,
			fields: {
				source: { kind: 'text' },
				currency: { kind: 'text' },
				base_currency: { kind: 'text' },
				observed_at: { kind: 'instant', optional: true }
			}
		},
		live_price: { kind: 'decimal', scale: 4, optional: true },
		live_value_base: { kind: 'decimal', scale: 2, optional: true },
		live_change_pct: { kind: 'decimal', scale: 2, optional: true },
		price_updated_at: { kind: 'instant', optional: true },
		volume_ratio: {
			kind: 'decimal',
			scale: 2,
			optional: true
		},
		movement: {
			kind: 'enum',
			values: ['surge', 'active', 'normal', 'quiet'],
			optional: true
		},
		/** The year's bars, as the agent last read them (`Signals` in `market.ts`). */
		change_1w_pct: { kind: 'decimal', scale: 2, optional: true },
		change_1m_pct: { kind: 'decimal', scale: 2, optional: true },
		change_1y_pct: { kind: 'decimal', scale: 2, optional: true },
		trend: { kind: 'enum', values: ['up', 'sideways', 'down'], optional: true },
		money_flow: { kind: 'decimal', scale: 2, optional: true },
		pressure: { kind: 'enum', values: ['buying', 'balanced', 'selling'], optional: true },
		rsi: { kind: 'decimal', scale: 2, optional: true },
		from_high_pct: { kind: 'decimal', scale: 2, optional: true },
		volatility_pct: { kind: 'decimal', scale: 2, optional: true },
		pnl_history: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'date',
			fields: {
				date: { kind: 'date' },
				pnl: { kind: 'decimal', scale: 2 },
				pnl_pct: { kind: 'decimal', scale: 2, optional: true }
			}
		},
		research_summary: { kind: 'text', format: 'markdown', optional: true },
		research_at: { kind: 'instant', optional: true },
		insights: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'url',
			fields: {
				headline: { kind: 'text' },
				source_name: { kind: 'text', optional: true },
				url: { kind: 'text' }
			}
		}
	},
	constraints: {
		/** A statement updates the line it names (`+statement.sync.ts`). */
		holding_key: {
			unique: ['instrument', 'currency'],
			import_key: true,
			message: 'errors.duplicate_holding'
		},
		/** A facility is owed: its base value is never positive, so the metrics add up without a model of its own. */
		loan_is_owed: {
			check: { or: [{ asset_class: { ne: 'loan' } }, { value_base: { lte: '0' } }] },
			message: 'errors.loan_is_owed'
		}
	},
	indexes: {
		find: { text: ['instrument', 'symbol', 'detail', 'research_direction', 'research_summary'] }
	},
	queries: {
		default: 'all',
		names: { fields: ['instrument', 'symbol'] },
		statement: {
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
			]
		}
	},
	create: {
		fields: 'all',
		filled: { fields: ['value_base'] },
		transform: function* (changes, ctx) {
			return yield* withTotals(
				changes.map(({ set, after }) => ({ before: null, set, after })),
				ctx
			);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			return yield* withTotals(changes, ctx);
		}
	},
	delete: {}
});
