import { model } from '@norbital-ai/fuselage';

export default model('report', {
	description: 'models.report.description',
	icon: 'lucide:newspaper',
	record_label: "'Portfolio report · ' + string(record.for_date)",
	fields: {
		for_date: { kind: 'date' },
		base_currency: { kind: 'currency' },
		headline: { kind: 'text', format: 'markdown' },
		summary: { kind: 'text', format: 'markdown' },
		markets: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'symbol',
			fields: {
				symbol: { kind: 'text' },
				instrument: { kind: 'text' },
				level: { kind: 'decimal', scale: 2 },
				change_pct: { kind: 'decimal', scale: 2, optional: true },
				change_1w_pct: { kind: 'decimal', scale: 2, optional: true },
				change_1m_pct: { kind: 'decimal', scale: 2, optional: true },
				change_1y_pct: { kind: 'decimal', scale: 2, optional: true },
				trend: { kind: 'enum', values: ['up', 'sideways', 'down'], optional: true },
				pressure: { kind: 'enum', values: ['buying', 'balanced', 'selling'], optional: true }
			}
		},
		market_view: { kind: 'text', format: 'markdown', optional: true },
		net_assets: { kind: 'decimal', scale: 2 },
		invested: { kind: 'decimal', scale: 2 },
		cash: { kind: 'decimal', scale: 2 },
		liabilities: { kind: 'decimal', scale: 2 },
		unrealised_pl: { kind: 'decimal', scale: 2, optional: true },
		day_change: { kind: 'decimal', scale: 2, optional: true },
		allocation: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'label',
			fields: {
				label: { kind: 'text' },
				value: { kind: 'decimal', scale: 2 },
				weight: { kind: 'decimal', scale: 2 }
			}
		},
		exposure: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'currency',
			fields: {
				currency: { kind: 'text' },
				value: { kind: 'decimal', scale: 2 },
				weight: { kind: 'decimal', scale: 2 }
			}
		},
		fx_used: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'pair',
			fields: { pair: { kind: 'text' }, rate: { kind: 'decimal', scale: 6 } }
		},
		positions: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'holding_id',
			fields: {
				holding_id: { kind: 'text' },
				instrument: { kind: 'text' },
				symbol: { kind: 'text', optional: true },
				currency: { kind: 'currency' },
				value: { kind: 'decimal', scale: 2 },
				weight: { kind: 'decimal', scale: 2 },
				change_pct: { kind: 'decimal', scale: 2, optional: true },
				call: { kind: 'enum', values: ['buy', 'sell', 'hold', 'watch'], optional: true },
				headline: { kind: 'text', optional: true },
				pnl: { kind: 'decimal', scale: 2, optional: true },
				pnl_pct: { kind: 'decimal', scale: 2, optional: true },
				analysis: { kind: 'text', format: 'markdown', optional: true },
				confidence: { kind: 'decimal', scale: 2, optional: true }
			}
		},
		sources: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'url',
			fields: {
				title: { kind: 'text' },
				publisher: { kind: 'text' },
				url: { kind: 'text', format: 'url' },
				at: { kind: 'instant' }
			}
		},
		warnings: {
			kind: 'object',
			many: true,
			optional: true,
			fields: {
				category: {
					kind: 'enum',
					values: ['fx', 'quote', 'benchmark', 'research', 'model', 'delivery']
				},
				subject: { kind: 'text' },
				message: { kind: 'text' }
			}
		}
	},
	constraints: { one_per_day: { unique: ['for_date'], message: 'errors.report_exists' } },
	indexes: { find: { text: ['headline', 'summary', 'market_view'] } },
	queries: {
		default: 'all',
		trend: { fields: ['for_date', 'net_assets', 'invested', 'cash'] }
	},
	create: { fields: 'all' },
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			if (!ctx.policies.includes('portfolio_automation')) {
				return yield* ctx.refuse('errors.report_immutable');
			}
			const past = changes.findIndex(
				({ before, after }) => before.for_date !== ctx.today || after.for_date !== ctx.today
			);
			if (past >= 0) {
				return yield* ctx.refuse('errors.report_immutable', { row: past, field: 'for_date' });
			}
			return changes.map(({ set }) => set);
		}
	},
	delete: {}
});
