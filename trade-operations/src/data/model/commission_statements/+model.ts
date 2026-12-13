import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { boardRead, calculateBoard, readCommissionBoard } from '../../../lib/monthly-commission.js';
export default model('commission_statements', {
	description: 'models.commission_statements.description',
	record_label: 'record.number',
	fields: {
		owner: { kind: 'ref', to: 'sys_user' },
		acknowledged_by: { kind: 'ref', to: 'sys_user', default: { var: 'actor.id' } },
		number: { kind: 'seq', pattern: 'CS-{yyyy}-{0000}' },
		period: { kind: 'date' },
		currency: { kind: 'currency' },
		calculation_hash: { kind: 'text', hidden: true },
		amount: { kind: 'money', currency: 'currency' },
		order_count: { kind: 'int' },
		acknowledged_at: { kind: 'instant' },
		snapshot: {
			hidden: true,
			kind: 'json',
			shape: {
				kind: 'object',
				fields: {
					order: { kind: 'text' },
					number: { kind: 'text' },
					calculation_hash: { kind: 'text' },
					amount: { kind: 'text', optional: true },
					unresolved_lines: { kind: 'int' },
					awaiting_approval: { kind: 'bool' }
				},
				many: true
			}
		}
	},
	outputs: { default: { fields: 'all', payouts: { fields: ['paid_at'] } } },
	constraints: {
		one_monthly_commission_statement: {
			unique: ['owner', 'period', 'currency', 'calculation_hash']
		}
	},
	create: {
		fields: ['owner', 'period', 'currency', 'calculation_hash'],
		transform: function* (changes, ctx) {
			if (ctx.actor.kind !== 'member') return yield* ctx.refuse('errors.commission_member');
			const acknowledged_by = ctx.actor.id;
			if (changes.some(({ after }) => !after.period || after.period.slice(8) !== '01'))
				return yield* ctx.refuse('errors.commission_month');
			// one board per salesperson and month, however many statements the write names
			const groups = new Map(
				changes.flatMap(({ after: { owner, period } }) =>
					period ? [[`${owner}:${period}`, { owner, period }] as const] : []
				)
			);
			const boards = new Map(
				yield* Effect.forEach(
					[...groups],
					([key, { owner, period }]) =>
						Effect.gen(function* () {
							const request = boardRead(period, false, owner);
							const answer = yield* ctx.query(request);
							const complete = yield* readCommissionBoard(ctx, request, answer).pipe(
								Effect.catchTag('ReportRowsChanged', () =>
									ctx.refuse('errors.commission_incomplete')
								)
							);
							const rows = yield* calculateBoard(
								complete.facts,
								complete.statements,
								complete.users,
								complete.invoices,
								complete.payments,
								{
									floors: complete.floors,
									warehouses: complete.warehouses,
									planStarts: complete.planStarts
								},
								period
							).pipe(
								Effect.catchTag('ReportRowsChanged', () =>
									ctx.refuse('errors.commission_incomplete')
								)
							);
							return [key, { rows, statements: complete.statements }] as const;
						}),
					{ concurrency: 'unbounded' }
				)
			);
			const out = [];
			for (const { after: input, set } of changes) {
				const board = boards.get(`${input.owner}:${input.period}`);
				const current = board?.rows.find(
					(row) =>
						row.state !== 'paid' && row.owner === input.owner && row.currency === input.currency
				);
				if (!board || !current) return yield* ctx.refuse('errors.commission_nothing');
				if (current.amount === null) return yield* ctx.refuse('errors.commission_unresolved');
				if (current.calculation_hash !== input.calculation_hash)
					return yield* ctx.refuse('errors.commission_changed');
				if (
					board.statements.some(
						(row) =>
							row.owner === input.owner &&
							row.period === input.period &&
							row.currency === input.currency &&
							row.calculation_hash === current.calculation_hash
					)
				)
					return yield* ctx.refuse('errors.commission_unchanged');
				out.push({
					...set,
					amount: current.amount,
					order_count: current.order_count,
					snapshot: current.snapshot,
					acknowledged_by,
					acknowledged_at: ctx.now
				});
			}
			return out;
		}
	}
});
