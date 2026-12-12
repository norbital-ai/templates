import { automation, PlainDate } from '@norbital-ai/fuselage';
import { Cause, Effect } from 'effect';
import { isJsonObject } from '../lib/foundation.js';
import { idsOf, queryRows } from '../lib/reads.js';
import {
	raiseFailure,
	retire,
	syncEntitlements
} from '../data/model/employee_profile/employee_balance/service/service.js';

const ATTEMPTS = 8;

/**
 * The ledger's sync, one run at a time: entitlements for `employees` when their employment changed or a late posting moved
 * what carried, or for everyone when the law, the year, a work event or an entity did. Posting is no part of it: a record's
 * own write carries what it posts. It writes only what differs, so running it again changes nothing.
 */
export default automation({
	description: 'automations.ledger.description',
	input: {
		employees: { kind: 'ref', to: 'employee_profile', many: true, optional: true }
	},
	on: [
		{ cron: '0 0 1 1 *' },
		{ model: 'contract_terms', at: 'effective_from', zone: 'employment_id.entity_id.time_zone' },
		{
			model: 'statutory_parameters',
			at: 'effective_from',
			zone: 'employment_id.entity_id.time_zone'
		},
		{ model: 'entity_change', at: 'effective_from', zone: 'entity_id.time_zone' },
		{ model: 'work_event', at: 'from', zone: 'entity_id.time_zone' },
		{ model: 'jurisdiction_change', at: 'effective_from' }
	],
	policies: ['payroll_execution'],
	concurrency: { max: 1 },
	retry: { attempts: ATTEMPTS, backoff: '10s' },
	run: function* (input, ctx) {
		const { trigger } = ctx;
		const work = Effect.gen(function* () {
			// a person's own dated terms or parameters taking effect: theirs alone are synced
			const dated =
				trigger.kind === 'system' &&
				trigger.cause === 'time' &&
				(trigger.model === 'contract_terms' || trigger.model === 'statutory_parameters')
					? trigger
					: undefined;
			const employees =
				dated === undefined
					? (input.employees ?? undefined)
					: yield* queryRows(ctx.query, {
							employment: {
								// ids are unique across models: each side matches only its own rows
								where: {
									or: [
										{ terms: { some: { id: { in: idsOf('contract_terms', dated.records) } } } },
										{
											parameters: {
												some: { id: { in: idsOf('statutory_parameters', dated.records) } }
											}
										}
									]
								},
								fields: ['employee_id'],
								limit: 10000
							}
						}).pipe(
							Effect.map(({ employment }) =>
								idsOf(
									'employee_profile',
									employment.map((row) => row.employee_id)
								)
							)
						);
			const { boundary } = yield* syncEntitlements(ctx, employees);
			if (employees !== undefined) {
				if (boundary === undefined) return;
				// A scan batch wakes only itself. Re-expanding to the whole workforce at every
				// boundary would consume one more level of the engine's chain limit each day.
				if (
					trigger.kind === 'system' &&
					trigger.cause === 'schedule' &&
					trigger.key?.startsWith('ledger:next:')
				) {
					yield* ctx.schedule(
						'ledger',
						{ employees },
						{
							at: { day: PlainDate.unsafe(boundary) },
							key: trigger.key,
							conflict: 'replace'
						}
					);
					return;
				}
				yield* ctx.schedule(
					'ledger',
					{},
					{ at: { day: PlainDate.unsafe(boundary) }, key: 'ledger:next', conflict: 'earliest' }
				);
				return;
			}
			yield* retire(ctx);
			// the first day anyone's answer would differ, at the instant the workspace's own day turns to it: a figure
			// lands as its day begins, and nothing wakes before it
			if (boundary === undefined) yield* ctx.unschedule('ledger', 'ledger:next');
			else
				yield* ctx.schedule(
					'ledger',
					{},
					{ at: { day: PlainDate.unsafe(boundary) }, key: 'ledger:next', conflict: 'replace' }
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
					: raiseFailure(ctx);
			})
		);
	}
});
