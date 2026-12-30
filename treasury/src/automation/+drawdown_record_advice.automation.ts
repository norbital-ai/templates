import { automation, type WriteInput } from '@norbital-ai/fuselage';
import { cmpDecimal } from '@norbital-ai/fuselage/pure';
import { documentApplied } from '../service/charges/io.js';
import { decimal } from '../service/calculations/+service.ts';
import { CHARGES_INPUT, replaceStage } from '../service/charges/+service.ts';
import { appendNote, encodeNote } from '../service/notes/+service.ts';

export default automation({
	description: 'automations.drawdown_record_advice.description',
	input: {
		line: { kind: 'rows', of: 'drawdown' },
		bank_reference: { kind: 'text' },
		start_date: { kind: 'date' },
		due_date: { kind: 'date' },
		released_date: { kind: 'date', optional: true },
		interest_rate_pct: { kind: 'decimal', scale: 6, optional: true },
		charges: CHARGES_INPUT,
		document: { kind: 'ref', to: 'bank_document', optional: true }
	},
	policies: ['bank_advices'],
	starters: ['treasury'],
	run: function* (input, ctx) {
		if (input.line.length === 0) return yield* ctx.refuse('errors.line_not_open');
		const single = input.line[0];
		if (input.document != null && (input.line.length !== 1 || single === undefined))
			return yield* ctx.refuse('errors.one_advice');
		const row = input.line.findIndex((d) => !['earmarked', 'applied', 'active'].includes(d.status));
		if (row >= 0) return yield* ctx.refuse('errors.line_not_open', { row });
		if (input.due_date <= input.start_date) return yield* ctx.refuse('errors.due_before_start');
		const drawdown_charge = yield* ctx.query.drawdown_charge({
			name: 'row',
			where: { drawdown: { in: input.line.map((d) => d.id) } }
		});
		const updates: WriteInput<'drawdown.update'> = input.line.map((target) => {
			const rate = input.interest_rate_pct ?? null;
			const differs =
				rate !== null &&
				target.rate_source === 'manual' &&
				target.interest_rate_pct !== null &&
				cmpDecimal(decimal(target.interest_rate_pct), decimal(rate)) !== 0;
			return {
				target,
				set: {
					status: 'active' as const,
					bank_reference: input.bank_reference,
					start_date: input.start_date,
					due_date: input.due_date,
					released_date: input.released_date ?? target.released_date ?? input.start_date,
					...(rate === null
						? {}
						: { interest_rate_pct: rate, rate_source: 'bank_advice' as const }),
					...(differs && rate !== null && target.interest_rate_pct !== null
						? {
								discrepancy_note: appendNote(
									target.discrepancy_note,
									encodeNote('notes.advice_rate_differs', {
										advice: rate,
										agreed: target.interest_rate_pct
									})
								)
							}
						: {}),
					charges: replaceStage(
						drawdown_charge.rows.filter((c) => c.drawdown === target.id),
						'drawdown',
						input.charges ?? []
					)
				}
			};
		});
		yield* ctx.transaction([
			ctx.update.drawdown(updates),
			...(input.document == null || single === undefined
				? []
				: [
						ctx.update.bank_document(
							yield* documentApplied(input.document, single.id, 'drawdown_advice', ctx)
						)
					])
		]);
	}
});
