import type { WriteCtx } from '@norbital-ai/fuselage';
import { Effect, Predicate } from 'effect';
import type { JsonObject, Refusal } from '../../../../lib/foundation.js';
import type { Reader } from '../../../../lib/reads.js';

/** A check's refusal, said in its own words, refuses the write: the message carries that text. */
export const refusing =
	<M>(ctx: WriteCtx<M>) =>
	<A, E, R>(effect: Effect.Effect<A, E | Refusal, R>) =>
		Effect.catchIf(
			effect,
			(error): error is Refusal => Predicate.isTagged(error, 'Refusal'),
			(error) => ctx.refuse('errors.payroll_refused', { values: { message: error.message } })
		);

/** Whether a closed run answers this filter. What closed months were worked out on keeps its shape: a change is a new one. */
export const closedUnder = Effect.fn('payroll.closedUnder')(function* (
	read: Reader,
	where: JsonObject
) {
	const { payroll_run } = yield* read({
		payroll_run: {
			where: { ...where, state: { eq: 'CLOSED' } },
			fields: ['id'],
			limit: 1,
			as_of: 'approved'
		}
	});
	return payroll_run.rows.length > 0;
});
