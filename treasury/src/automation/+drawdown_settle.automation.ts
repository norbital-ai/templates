import { automation } from '@norbital-ai/fuselage';
import { absDecimal, cmpDecimal, subDecimal } from '@norbital-ai/fuselage/pure';
import { Effect } from 'effect';
import { documentApplied } from '../service/charges/io.js';
import { decimal, interest, tenorDays } from '../service/calculations/+service.ts';
import { CHARGES_INPUT, replaceStage } from '../service/charges/+service.ts';
import { appendNote, encodeNote } from '../service/notes/+service.ts';

export default automation({
	description: 'automations.drawdown_settle.description',
	input: {
		line: { kind: 'rows', of: 'drawdown' },
		settlement_date: { kind: 'date' },
		principal: { kind: 'decimal', scale: 2 },
		interest: { kind: 'decimal', scale: 2 },
		interest_rate_pct: { kind: 'decimal', scale: 6, optional: true },
		charges: CHARGES_INPUT,
		document: { kind: 'ref', to: 'bank_document', optional: true }
	},
	output: { kind: 'object', fields: { discrepancies: { kind: 'int' } } },
	policies: ['bank_advices'],
	starters: ['treasury'],
	run: function* (input, ctx) {
		if (input.line.length === 0) return yield* ctx.refuse('errors.line_not_open');
		const single = input.line[0];
		if (input.document != null && (input.line.length !== 1 || single === undefined))
			return yield* ctx.refuse('errors.one_advice');
		const row = input.line.findIndex((d) => !['active', 'unclear'].includes(d.status));
		if (row >= 0) return yield* ctx.refuse('errors.line_not_open', { row });
		const ids = input.line.map((d) => d.id);
		const { drawdown_charge, drawdown } = yield* Effect.all(
			{
				drawdown_charge: ctx.query.drawdown_charge({
					name: 'row',
					where: { drawdown: { in: ids } }
				}),
				drawdown: ctx.query.drawdown({
					name: 'default',
					where: { id: { in: ids } },
					omit: ['supplier', 'converted_from', 'charges', 'invoices', 'documents', 'financings']
				})
			},
			{ concurrency: 'unbounded' }
		);
		const rounding = new Map(
			drawdown.rows.map((d) => [d.id, d.facility?.interest_rounding ?? 'nearest_cent'])
		);
		let discrepancies = 0;
		yield* ctx.transaction([
			ctx.update.drawdown(
				input.line.map((target) => {
					const rate = input.interest_rate_pct ?? target.interest_rate_pct;
					const expected = interest(
						input.principal,
						rate,
						tenorDays(target.start_date, input.settlement_date),
						target.day_count_basis,
						rounding.get(target.id)
					);
					const differs =
						expected !== null &&
						cmpDecimal(
							absDecimal(subDecimal(decimal(expected), decimal(input.interest))),
							decimal('0.01')
						) >= 0;
					if (differs) discrepancies += 1;
					return {
						target,
						set: {
							status: 'settled' as const,
							settled_by: 'repaid' as const,
							settlement_date: input.settlement_date,
							settled_interest: input.interest,
							is_archived: true,
							...(input.interest_rate_pct == null
								? {}
								: {
										interest_rate_pct: input.interest_rate_pct,
										rate_source: 'bank_advice' as const
									}),
							...(differs && expected !== null
								? {
										discrepancy_note: appendNote(
											target.discrepancy_note,
											encodeNote('notes.advice_interest_differs', {
												charged: input.interest,
												expected
											})
										)
									}
								: {}),
							charges: replaceStage(
								drawdown_charge.rows.filter((c) => c.drawdown === target.id),
								'settlement',
								input.charges ?? []
							)
						}
					};
				})
			),
			...(input.document == null || single === undefined
				? []
				: [
						ctx.update.bank_document(
							yield* documentApplied(input.document, single.id, 'settlement_advice', ctx)
						)
					])
		]);
		return { discrepancies };
	}
});
