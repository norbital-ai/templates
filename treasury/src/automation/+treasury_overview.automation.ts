import { automation, PlainDate, type QueryRow } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { readAttention } from '../service/attention/io.js';
import { ATTENTION_REASON_KEYS } from '../service/attention/+service.ts';
import { addMonths, monthStart } from '../service/calculations/+service.ts';
import {
	costOfFundsTrend,
	maturities,
	maturityLadder,
	openOn,
	periodCost,
	simpleRate,
	utilisation,
	weightedRate
} from '../service/treasury/+service.ts';

const USAGE_ROW = {
	bank: { kind: 'text' },
	limit: { kind: 'text' },
	used: { kind: 'text' },
	earmarked: { kind: 'text' },
	available: { kind: 'text' },
	free_after_earmarks: { kind: 'text' },
	used_pct: { kind: 'number', optional: true },
	high: { kind: 'bool' }
} as const;

const ATTENTION_ACTION = {
	kind: 'union',
	by: 'kind',
	arms: {
		none: {},
		earmark: { po: { kind: 'ref', to: 'purchase_order' } },
		read_form: { id: { kind: 'ref', to: 'facility_form' } },
		read_po: { id: { kind: 'ref', to: 'purchase_order' } },
		read_advice: {
			id: { kind: 'ref', to: 'bank_document' },
			revision: { kind: 'int' },
			read_status: { kind: 'text' }
		},
		read_fx_doc: {
			id: { kind: 'ref', to: 'fx_document' },
			revision: { kind: 'int' },
			read_status: { kind: 'text' }
		},
		read_fx_proposal: {
			id: { kind: 'ref', to: 'fx_proposal' },
			revision: { kind: 'int' },
			read_status: { kind: 'text' }
		}
	}
} as const;

const ATTENTION_ITEM = {
	id: { kind: 'text' },
	model: {
		kind: 'enum',
		values: [
			'drawdown',
			'facility',
			'purchase_order',
			'facility_form',
			'bank_document',
			'fx_deal',
			'fx_document',
			'fx_proposal'
		]
	},
	reference: { kind: 'text' },
	date: { kind: 'text', optional: true },
	amount: { kind: 'text', optional: true },
	currency: { kind: 'text', optional: true },
	reasons: { kind: 'enum', values: ATTENTION_REASON_KEYS, many: true },
	action: ATTENTION_ACTION
} as const;

export default automation({
	mode: 'call',
	description: 'automations.treasury_overview.description',
	input: {
		as_of: { kind: 'date' },
		from: { kind: 'date' },
		to: { kind: 'date' },
		include_attention: { kind: 'bool', optional: true }
	},
	output: {
		kind: 'object',
		fields: {
			facilities_count: { kind: 'int' },
			usage: {
				kind: 'object',
				fields: {
					banks: { kind: 'object', many: true, fields: USAGE_ROW },
					total: { kind: 'object', fields: USAGE_ROW },
					unallocated: { kind: 'text' }
				}
			},
			due: {
				kind: 'object',
				many: true,
				fields: {
					key: { kind: 'enum', values: ['past', 'd30', 'd60', 'd90'] },
					count: { kind: 'int' },
					amount: { kind: 'text' }
				}
			},
			ladder: {
				kind: 'object',
				many: true,
				fields: {
					month: { kind: 'text' },
					amount: { kind: 'text' },
					count: { kind: 'int' }
				}
			},
			trend: {
				kind: 'object',
				many: true,
				fields: {
					month: { kind: 'text' },
					month_end: { kind: 'text' },
					weighted: { kind: 'number', optional: true },
					simple: { kind: 'number', optional: true },
					lines: { kind: 'int' },
					outstanding: { kind: 'text' },
					coverage: { kind: 'text', optional: true }
				}
			},
			cost: {
				kind: 'object',
				many: true,
				fields: {
					bank: { kind: 'text' },
					rate: { kind: 'text', optional: true },
					interest: { kind: 'text' },
					average_balance: { kind: 'text' },
					lines: { kind: 'int' }
				}
			},
			open_weighted_rate: { kind: 'text', optional: true },
			open_simple_rate: { kind: 'text', optional: true },
			latest_month_end: {
				kind: 'object',
				optional: true,
				fields: {
					month: { kind: 'date' },
					source: { kind: 'enum', values: ['portal', 'excel'] },
					is_locked: { kind: 'bool' }
				}
			},
			attention_items: { kind: 'object', many: true, fields: ATTENTION_ITEM }
		}
	},
	policies: ['reports'],
	starters: ['treasury', 'finance', 'viewer'],
	run: function* ({ as_of, from, to, include_attention }, ctx) {
		const today = ctx.today;
		const trendFrom = monthStart(addMonths(as_of, -23));
		const minDate = [from, trendFrom, as_of].reduce((a, b) => (a < b ? a : b));
		const settledFrom = PlainDate.unsafe(minDate);

		const lines: QueryRow<'drawdown', 'figures', 'charges' | 'charge_rate_pct' | 'supplier'>[] = [];
		yield* ctx.query.drawdown(
			{
				name: 'figures',
				where: {
					or: [
						{ status: { in: ['earmarked', 'applied', 'active'] } },
						{
							status: { eq: 'settled' },
							or: [
								{ settlement_date: { gte: settledFrom } },
								{ settlement_date: { is_null: true }, due_date: { gte: settledFrom } }
							]
						}
					]
				},
				limit: 500,
				omit: ['charges', 'charge_rate_pct', 'supplier'],
				as_of: 'approved'
			},
			function* (batch) {
				lines.push(...batch);
			}
		);
		const { facility, month_end } = yield* Effect.all(
			{
				facility: ctx.query.facility({ name: 'terms' }),
				month_end: ctx.query.month_end({ name: 'row', order_by: { month: 'desc' }, limit: 1 })
			},
			{ concurrency: 'unbounded' }
		);
		const facilities = facility.rows;
		const latest = month_end.rows[0];

		const banks = new Map(facilities.map((f) => [f.id, f.bank?.code ?? '—']));
		const open = openOn(lines, { as_of, today });
		const attentionRaw = include_attention === true ? yield* readAttention(ctx, today) : [];

		return {
			facilities_count: facilities.length,
			usage: utilisation(facilities, lines, { as_of, today }),
			due: maturities(lines, as_of, today),
			ladder: maturityLadder(lines, as_of, 12, today),
			trend: costOfFundsTrend(lines, as_of),
			cost: periodCost(lines, banks, from, to),
			open_weighted_rate: weightedRate(open),
			open_simple_rate: simpleRate(open),
			...(latest === undefined
				? {}
				: {
						latest_month_end: {
							month: latest.month,
							source: latest.source,
							is_locked: latest.is_locked
						}
					}),
			attention_items: attentionRaw.map((item) => {
				const action =
					item.action === null
						? { kind: 'none' as const }
						: item.action.kind === 'earmark'
							? { kind: 'earmark' as const, po: item.action.po }
							: item.action.document.model === 'facility_form'
								? { kind: 'read_form' as const, id: item.action.document.id }
								: item.action.document.model === 'purchase_order'
									? { kind: 'read_po' as const, id: item.action.document.id }
									: item.action.document.model === 'bank_document'
										? {
												kind: 'read_advice' as const,
												id: item.action.document.id,
												revision: item.action.document.revision,
												read_status: item.action.document.read_status
											}
										: item.action.document.model === 'fx_document'
											? {
													kind: 'read_fx_doc' as const,
													id: item.action.document.id,
													revision: item.action.document.revision,
													read_status: item.action.document.read_status
												}
											: {
													kind: 'read_fx_proposal' as const,
													id: item.action.document.id,
													revision: item.action.document.revision,
													read_status: item.action.document.read_status
												};
				return {
					id: item.id,
					model: item.model,
					reference: item.reference,
					date: item.date,
					amount: item.money?.amount ?? null,
					currency: item.money?.currency ?? null,
					reasons: [...item.reasons],
					action
				};
			})
		};
	}
});
