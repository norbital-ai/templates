import type { WriteCtx } from '@norbital-ai/fuselage';
import { Effect, Predicate, Result, Schema } from 'effect';
import { Refusal } from '../../../../service/foundation/+service.js';
import type { Reader } from '../../../../service/reads/io.js';

/** The law in force does not have a law's shape, or does not hold together: the message names the family, the row and the key. */
export class LawInvalid extends Schema.TaggedError<LawInvalid>()('LawInvalid', {
	message: Schema.String
}) {}
/** A record a run reads is missing or cannot be read: the message names the model, the row and the key. */
export class InputMissing extends Schema.TaggedError<InputMissing>()('InputMissing', {
	message: Schema.String
}) {}
/** A formula of the law answered with what its row cannot take. */
export class FormulaFailed extends Schema.TaggedError<FormulaFailed>()('FormulaFailed', {
	message: Schema.String
}) {}
/**
 * Why a run cannot be worked out, in words HR reads on the run. A `Refusal` is a formula's own. Whatever else ends a
 * calculation is a fault of ours: it fails the run, and no draft says it was the law's.
 */
export type PayrollFailure = LawInvalid | InputMissing | FormulaFailed | Refusal;
export const PAYROLL_FAILURES = ['LawInvalid', 'InputMissing', 'FormulaFailed', 'Refusal'] as const;
export const isPayrollFailure = (cause: unknown): cause is PayrollFailure =>
	cause instanceof Refusal ||
	cause instanceof LawInvalid ||
	cause instanceof InputMissing ||
	cause instanceof FormulaFailed;

/** What a formula or the law refuses is HR's to read; anything else thrown is a fault of ours, and is not caught. */
export const orFailure = <Answer>(work: () => Answer): Result.Result<Answer, PayrollFailure> =>
	Result.try({
		try: work,
		catch: (cause) => {
			if (isPayrollFailure(cause)) return cause;
			throw cause;
		}
	});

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
	where: NonNullable<Parameters<Reader['payroll_run']>[0]['where']>
) {
	const asked: Parameters<Reader['payroll_run']>[0] = {
		name: 'payroll',
		where: { ...where, state: { eq: 'CLOSED' } },
		limit: 1,
		as_of: 'approved'
	};
	const payroll_run = yield* read.payroll_run(asked);
	return payroll_run.rows.length > 0;
});
