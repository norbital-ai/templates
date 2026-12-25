import { model } from '@norbital-ai/fuselage';

/**
 * One day's report, written to be read in a minute: the lead, what is in it, the markets table with the data line and
 * the move, and one section per line with cited news. Every claim links its source; `sources` keeps them. The book's
 * totals, allocation and rates stay on the record. The daily agent sends its record view, rendered to PDF, to every
 * subscriber through the envoy's accounts.
 */
export default model('report', {
	description: 'models.report.description',
	icon: 'lucide:newspaper',
	record_label: "'Portfolio report · ' + string(record.for_date)",
	fields: {
		for_date: { kind: 'date' },
		base_currency: { kind: 'currency' },
		/** The lead: one sentence, the most important thing today, with its source linked. */
		headline: { kind: 'text', format: 'markdown' },
		/** In today's report: two to four bullets. */
		summary: { kind: 'text', format: 'markdown' },
		/**
		 * The benchmarks and every quoted line of the book: price, the move over a day, a week, a month and a year, the
		 * trend, and whether buyers or sellers lead.
		 */
		markets: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'instrument',
			fields: {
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
		/** The data line (as of, providers) and one cited paragraph on the move. */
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
		/** The book by currency, in base, weighed against total assets: what a move in each rate touches. */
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
		/** Every rate the run valued a line or a quote at: base per unit of the currency. */
		fx_used: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'pair',
			fields: { pair: { kind: 'text' }, rate: { kind: 'decimal', scale: 6 } }
		},
		/**
		 * Every position of the book as the run valued it (value and P&L in base, weight of total assets), with the call
		 * where the agent made a cited one: `call`, `headline` and `analysis` are written together as a single cited-call
		 * unit (with optional `confidence`) and are all absent on a line it had nothing to cite for.
		 */
		positions: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'instrument',
			fields: {
				instrument: { kind: 'text' },
				symbol: { kind: 'text', optional: true },
				value: { kind: 'decimal', scale: 2 },
				weight: { kind: 'decimal', scale: 2 },
				change_pct: { kind: 'decimal', scale: 2, optional: true },
				call: { kind: 'enum', values: ['buy', 'sell', 'hold', 'watch'], optional: true },
				headline: { kind: 'text', optional: true },
				pnl: { kind: 'decimal', scale: 2 },
				pnl_pct: { kind: 'decimal', scale: 2, optional: true },
				/** What happened, why it matters for the book, the call: each paragraph cites its sources inline. */
				analysis: { kind: 'text', format: 'markdown', optional: true },
				confidence: { kind: 'decimal', scale: 2, optional: true }
			}
		},
		/** Every source the report cites, as read on the run. */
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
		/** Structured warnings recorded when FX rates, quotes, benchmarks, research, LLM calls or delivery partially failed. */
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
	update: { fields: 'all' },
	delete: {}
});
