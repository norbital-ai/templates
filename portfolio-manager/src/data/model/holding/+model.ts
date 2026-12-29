import { model } from '@norbital-ai/fuselage';
import { OWNER_HOLDING_FIELDS } from '../../../service/holding/+service.ts';
import { withTotals } from '../../../service/holding/io.ts';

export default model('holding', {
	description: 'models.holding.description',
	icon: 'lucide:trending-up',
	record_label: 'record.instrument',
	fields: {
		instrument: { kind: 'text' },
		symbol: { kind: 'text', optional: true },
		isin: { kind: 'text', optional: true },
		asset_class: {
			kind: 'enum',
			values: ['equity', 'structured', 'fund', 'bond', 'metal', 'cash', 'loan', 'other'],
			default: 'equity'
		},
		currency: { kind: 'currency' },
		quantity: { kind: 'decimal', scale: 4, default: 1 },
		avg_cost: { kind: 'decimal', scale: 4, optional: true },
		unit_price: { kind: 'decimal', scale: 4, optional: true },
		fx_rate: { kind: 'decimal', scale: 6, optional: true },
		statement_base_currency: { kind: 'currency', optional: true },
		cost_value: { kind: 'decimal', scale: 2, optional: true },
		market_value: { kind: 'decimal', scale: 2 },
		value_base: { kind: 'decimal', scale: 2 },
		unrealised_pl: { kind: 'decimal', scale: 2, optional: true },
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
			fields: { label: { kind: 'text' }, url: { kind: 'text', format: 'url' } }
		},
		research_direction: { kind: 'text', optional: true },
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
		volume_ratio: { kind: 'decimal', scale: 2, optional: true },
		movement: {
			kind: 'enum',
			values: ['surge', 'active', 'normal', 'quiet'],
			optional: true
		},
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
				url: { kind: 'text', format: 'url' }
			}
		}
	},
	constraints: {
		holding_key: {
			unique: ['instrument', 'currency'],
			import_key: true,
			message: 'errors.duplicate_holding'
		},
		loan_is_owed: {
			check: { or: [{ asset_class: { ne: 'loan' } }, { value_base: { lte: '0' } }] },
			message: 'errors.loan_is_owed'
		},
		fx_rate_positive: {
			check: { or: [{ fx_rate: { is_null: true } }, { fx_rate: { gt: '0' } }] },
			message: 'errors.fx_rate_positive'
		}
	},
	indexes: {
		find: { text: ['instrument', 'symbol', 'detail', 'research_direction', 'research_summary'] }
	},
	queries: {
		default: 'all',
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
				'risk_rating',
				'price_date',
				'detail',
				'research_direction'
			]
		}
	},
	create: {
		fields: OWNER_HOLDING_FIELDS,
		filled: { fields: ['market_value', 'value_base'] },
		transform: function* (changes, ctx) {
			return yield* withTotals(
				changes.map(({ set, after }) => ({ before: null, set, after })),
				ctx
			);
		}
	},
	update: {
		fields: { exclude: ['statement_base_currency'] },
		transform: function* (changes, ctx) {
			return yield* withTotals(changes, ctx);
		}
	},
	delete: {}
});
