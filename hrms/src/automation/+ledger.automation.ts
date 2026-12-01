import { automation } from '@norbital-ai/fuselage';
import { Cause, DateTime, Effect } from 'effect';
import { getErrorMessage, isJsonObject } from '../lib/foundation.js';
import {
	raiseFailure,
	retire,
	syncEntitlements
} from '../data/model/employee_profile/employee_balance/service/service.js';

const ATTEMPTS = 8;

/**
 * The ledger's sync, one run at a time: entitlements for `employees` when their employment changed or a late posting moved
 * what carried, or for everyone when the law, the year or an entity did. Posting is no part of it: a record's own write
 * carries what it posts. It writes only what differs, so running it again changes nothing.
 */
export default automation({
	description: 'Sync entitlements to the ledger; safe to run at any time.',
	input: {
		employees: { kind: 'ref', to: 'employee_profile', many: true, optional: true }
	},
	on: [{ cron: '0 0 1 1 *' }],
	policies: ['payroll_execution'],
	concurrency: { max: 1 },
	retry: { attempts: ATTEMPTS, backoff: '10s' },
	run: function* ({ employees }, ctx) {
		const work = Effect.gen(function* () {
			const { boundary } = yield* syncEntitlements(ctx, employees ?? undefined);
			if (employees != null) {
				if (boundary !== undefined)
					yield* ctx.wake(DateTime.formatIso(DateTime.makeUnsafe(boundary)), {
						conflict: 'earliest'
					});
				return;
			}
			yield* retire(ctx);
			// the next day anyone's window turns over, so a reset lands on its day and nothing wakes before it
			yield* ctx.wake(
				boundary === undefined ? null : DateTime.formatIso(DateTime.makeUnsafe(boundary))
			);
		});
		yield* work.pipe(
			// what can pass waits out its retries, which outlast an outage; a refusal will not change. A thrown error is
			// a failure too: every cause is reported, not only a typed one
			Effect.tapCause((cause) => {
				const error = Cause.squash(cause);
				const tag = isJsonObject(error) ? error._tag : undefined;
				return ctx.attempt < ATTEMPTS && tag !== 'ActRefused' && tag !== 'Refusal'
					? Effect.void
					: raiseFailure(ctx, 'entitlement sync', getErrorMessage(error));
			})
		);
	}
});
