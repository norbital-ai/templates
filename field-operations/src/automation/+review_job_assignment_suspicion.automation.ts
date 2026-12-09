import { automation } from '@norbital-ai/fuselage';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import {
	backfillScenes,
	inspectPendingPhotos,
	messageOf,
	nextRetrySlot,
	reviewAssignment,
	UNCHECKED_FIELDS,
	withEvidence
} from '../lib/suspicion-review.js';
/** Reviews in flight at once: bounded by the provider's rate, not by the run. */
const REVIEWS_AT_ONCE = 6;
/** Unchecked assignments read per keyset batch. */
const REVIEW_BATCH = 60;
/** What the batches have done so far: the run's output, kept in its durable checkpoint. */
type Tally = {
	readonly assignment_count: number;
	readonly inference_count: number;
	readonly counts: { readonly [status: string]: number };
	readonly failures: readonly string[];
};
export default automation({
	description:
		"Started when an assignment is filed or changes (`job_assignments` create and update effects): inspects photos awaiting facts (fills each one's sha256, perceptual embedding and integrity flags), then reviews every unchecked assignment that has a photo or a message with AI and creates an idempotent suspicion log only when the model judges the combined evidence suspicious. An assignment with no evidence yet is left unchecked without a model call. A review that fails stamps nothing and is retried at the next two-hour slot.",
	input: {
		/** Runs an inspection starts: the assignments that waited on its photos. */
		ids: { kind: 'ref', to: 'job_assignments', many: true, optional: true },
		/** Manual runs may target one unchecked assignment. */
		assignment_id: { kind: 'ref', to: 'job_assignments', optional: true }
	},
	output: {
		kind: 'object',
		fields: {
			assignment_count: { kind: 'int' },
			inference_count: { kind: 'int' },
			failure_count: { kind: 'int' },
			counts: { kind: 'record', of: { kind: 'int' } },
			failures: { kind: 'text', many: true, optional: true }
		}
	},
	policies: ['suspicion_review_automation'],
	concurrency: { max: 1 },
	run: function* (input, ctx) {
		yield* ctx.progress({ ratio: 0.02, text: 'Inspecting filed photos' });
		const inspection = yield* inspectPendingPhotos(ctx);
		const unreadable = new Set<string>(inspection.failures.map((failure) => failure.photo_id));
		yield* ctx.progress({ ratio: 0.03, text: 'Placing photos without a scene' });
		const scenes = yield* backfillScenes(ctx);
		// A checked stamp must not hide a later scene match when these photos are retried.
		// Staged timers commit atomically on success, so return the failures cleanly to keep the scheduled retry.
		if (scenes.failures.length > 0) {
			yield* ctx.schedule(
				'review_job_assignment_suspicion',
				{},
				{ at: nextRetrySlot(ctx.now), key: 'suspicion_retry' }
			);
			return {
				assignment_count: 0,
				inference_count: 0,
				failure_count: scenes.failures.length,
				counts: {
					checked: 0,
					inspected_photos: inspection.inspected,
					inspection_failed: inspection.failures.length,
					scene_embeddings: scenes.filled
				},
				failures: scenes.failures.map((f) => `${f.photo_id}: ${f.reason}`)
			};
		}
		yield* ctx.progress({ ratio: 0.05, text: 'Reviewing unchecked assignments' });
		const only = input.assignment_id != null ? [input.assignment_id] : (input.ids ?? undefined);
		// an assignment with a photo another run is inspecting is reviewed by the run that run starts once it is settled
		const held = new Set<string>(inspection.held);
		const initial: Tally = {
			assignment_count: 0,
			inference_count: 0,
			counts: {
				checked: 0,
				inspected_photos: inspection.inspected,
				inspection_failed: inspection.failures.length,
				scene_embeddings: scenes.filled
			},
			failures: []
		};
		// the unchecked worklist in keyset batches: stamps shrink it as reviews succeed
		const tally = yield* ctx.query(
			{
				job_assignments: {
					where: {
						suspicion_checked_at: { is_null: true },
						...(only === undefined ? {} : { id: { in: only } })
					},
					fields: [...UNCHECKED_FIELDS],
					limit: REVIEW_BATCH
				}
			},
			function* (rows, { acc }) {
				const counts: Record<string, number> = { ...acc.counts };
				const add = (status: string, n = 1) => {
					if (n > 0) counts[status] = (counts[status] ?? 0) + n;
				};
				const failures = [...acc.failures];
				let inferences = acc.inference_count;
				const free = rows.filter((row) => !held.has(row.id));
				add('awaiting_inspection', rows.length - free.length);
				const assignments = yield* withEvidence(ctx, free);
				add('no_evidence', free.length - assignments.length);
				// each review is one model call on its own evidence: REVIEWS_AT_ONCE run side by side, not one after another
				let done = acc.assignment_count;
				const reviewOne = (assignment: (typeof assignments)[number]) =>
					Effect.flatMap(Effect.exit(reviewAssignment(ctx, ctx.trigger.id, assignment)), (exit) => {
						Exit.match(exit, {
							onSuccess: (status) => {
								inferences += 1;
								add('checked');
								add(status);
							},
							// any other failure, a defect included, is this assignment's: the run goes on and fails naming it
							onFailure: (cause) => {
								const error = Cause.squash(cause);
								const failure = Cause.findErrorOption(cause);
								const waiting =
									Option.isSome(failure) &&
									failure.value._tag === 'AwaitingInspection' &&
									error === failure.value
										? failure.value
										: undefined;
								if (waiting !== undefined && !unreadable.has(waiting.photoId))
									add('awaiting_inspection');
								else failures.push(`${assignment.id}: ${messageOf(error)}`);
								if (waiting === undefined) inferences += 1;
							}
						});
						done += 1;
						return ctx.progress({ text: `Reviewed assignment ${done}` });
					});
				// Native reviews must finish before a progress failure releases the guest crossing.
				yield* Effect.forEach(
					assignments,
					(assignment) => reviewOne(assignment).pipe(Effect.uninterruptible),
					{ concurrency: REVIEWS_AT_ONCE, discard: true }
				);
				return {
					assignment_count: acc.assignment_count + assignments.length,
					inference_count: inferences,
					counts,
					failures
				};
			},
			{ initial }
		);
		// anything left unread (a failed turn, a photo still queued) is retried at the next two-hour slot, once; a photo the
		// host could not read is durably marked, so it is not re-inspected and schedules no retry of its own
		if (tally.failures.length > 0 || (tally.counts.awaiting_inspection ?? 0) > 0)
			yield* ctx.schedule(
				'review_job_assignment_suspicion',
				{},
				{ at: nextRetrySlot(ctx.now), key: 'suspicion_retry' }
			);
		return {
			assignment_count: tally.assignment_count,
			inference_count: tally.inference_count,
			failure_count: tally.failures.length,
			counts: tally.counts,
			...(tally.failures.length > 0 ? { failures: [...tally.failures] } : {})
		};
	}
});
