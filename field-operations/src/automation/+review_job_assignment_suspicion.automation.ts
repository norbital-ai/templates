import { automation, Instant, type Id } from '@norbital-ai/fuselage';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import {
	backfillScenes,
	inspectPendingPhotos,
	judgeAssignment,
	ReviewRunFailed,
	settleJudged,
	withEvidence,
	type Judged
} from '../service/suspicion_review/io.js';
import { nextRetrySlotIso } from '../service/suspicion/+service.js';

const REVIEWS_AT_ONCE = 6;
const JOBS_PER_PAGE = 60;

type Tally = {
	readonly assignment_count: number;
	readonly inference_count: number;
	readonly counts: { readonly [status: string]: number };
	readonly failures: readonly string[];
	/** Verdicts the model gave that are still to be written. */
	readonly judged: readonly Judged[];
};

const counted = (counts: Tally['counts'], status: string, n: number): Tally['counts'] =>
	n === 0 ? counts : { ...counts, [status]: (counts[status] ?? 0) + n };

const checked = (tally: Tally, statuses: ReadonlyMap<string, string>): Tally => ({
	...tally,
	counts: [...statuses.values()].reduce(
		(counts, status) => counted(counts, status, 1),
		counted(tally.counts, 'checked', statuses.size)
	),
	judged: tally.judged.filter(({ review }) => !statuses.has(review.job_assignment_id))
});

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default automation({
	description: 'automations.review_job_assignment_suspicion.description',
	input: {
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
	on: [
		{ model: 'photo_evidence', verbs: ['create', 'delete'] },
		{ model: 'communication_logs', verbs: ['create'] },
		{
			model: 'job_assignments',
			verbs: ['update'],
			changed: [
				'site_id',
				'title',
				'nature',
				'scheduled_for',
				'description',
				'status',
				'amount_charged',
				'location',
				'location_address',
				'summary'
			]
		}
	],
	batch: '2s',
	policies: ['suspicion_review_automation'],
	starters: ['field_ops_controller'],
	concurrency: { max: 1 },
	run: function* (input, ctx) {
		yield* ctx.progress({ ratio: 0.02, text: 'Inspecting filed photos' });
		const inspection = yield* inspectPendingPhotos(ctx);
		yield* ctx.progress({ ratio: 0.05, text: 'Backfilling scene embeddings' });
		const scenes = yield* backfillScenes(ctx, inspection.failedScenePhotos);
		const retryingJobs = new Set([...inspection.retryingJobs, ...scenes.retryingJobs]);
		const sceneFailures = scenes.failures.map((f) => `${f.photo_id}: ${f.reason}`);

		yield* ctx.progress({ ratio: 0.1, text: 'Reviewing unchecked assignments' });
		const none: { readonly evidenced: readonly Id<'job_assignments'>[]; readonly bare: number } = {
			evidenced: [],
			bare: 0
		};
		const { evidenced, bare } = yield* ctx.query.job_assignments(
			{
				name: 'unchecked',
				where: {
					suspicion_checked_at: { is_null: true },
					...(input.assignment_id == null ? {} : { id: { eq: input.assignment_id } })
				},
				limit: JOBS_PER_PAGE
			},
			function* (rows, { acc }) {
				const jobs = yield* withEvidence(
					ctx,
					rows.map((row) => row.id)
				);
				return {
					evidenced: [...acc.evidenced, ...jobs],
					bare: acc.bare + rows.length - jobs.length
				};
			},
			{ initial: none }
		);
		const ready = evidenced.filter((job) => !retryingJobs.has(job));
		const initial: Tally = {
			assignment_count: 0,
			inference_count: 0,
			counts: {
				checked: 0,
				inspected_photos: inspection.inspected,
				inspection_failed: inspection.failed,
				scene_embeddings: scenes.filled,
				scene_failures: scenes.failures.length + inspection.failedScenePhotos.size,
				...(bare > 0 ? { no_evidence: bare } : {}),
				...(ready.length < evidenced.length
					? { awaiting_scene: evidenced.length - ready.length }
					: {})
			},
			failures: [],
			judged: []
		};
		const asked = yield* ctx.query.job_assignments(
			{
				name: 'unchecked',
				where: { id: { in: ready }, suspicion_checked_at: { is_null: true } },
				limit: REVIEWS_AT_ONCE
			},
			function* (rows, { acc }) {
				// the answers of the batch before: the reads behind them ended with it, so only what is read now holds their
				// write. Those not written here are tried again below
				const settled = yield* Effect.result(settleJudged(ctx, ctx.trigger.id, acc.judged));
				const tally = Result.isSuccess(settled) ? checked(acc, settled.success) : acc;
				const answers = yield* Effect.forEach(
					rows,
					(row) =>
						Effect.exit(judgeAssignment(ctx, row)).pipe(
							Effect.map((exit) => ({ job: row.id, exit })),
							Effect.uninterruptible
						),
					{ concurrency: 'unbounded' }
				);
				const judged = answers.flatMap(({ exit }) =>
					Exit.isSuccess(exit) && exit.value !== null ? [exit.value] : []
				);
				const failures = answers.flatMap(({ job, exit }) =>
					Exit.isFailure(exit) ? [`${job}: ${messageOf(Cause.squash(exit.cause))}`] : []
				);
				const inferences = judged.length + failures.length;
				const assignment_count = tally.assignment_count + rows.length;
				yield* ctx.progress({ text: `Reviewed assignment ${assignment_count}` });
				return {
					assignment_count,
					inference_count: tally.inference_count + inferences,
					counts: counted(tally.counts, 'awaiting_inspection', rows.length - inferences),
					failures: [...tally.failures, ...failures],
					judged: [...tally.judged, ...judged]
				};
			},
			{ initial }
		);
		// the answers still to be written, a job at a time, so what changed for one holds back no other
		const tally = yield* ctx.query.job_assignments(
			{
				name: 'unchecked',
				where: { id: { in: asked.judged.map(({ review }) => review.job_assignment_id) } },
				limit: 1
			},
			function* (rows, { acc }) {
				const own = acc.judged.filter(({ review }) =>
					rows.some((row) => row.id === review.job_assignment_id)
				);
				const settled = yield* Effect.result(settleJudged(ctx, ctx.trigger.id, own));
				if (Result.isSuccess(settled)) return checked(acc, settled.success);
				if (settled.failure._tag === 'ActConflict') return acc;
				const reason = messageOf(settled.failure);
				return {
					...acc,
					failures: [
						...acc.failures,
						...own.map(({ review }) => `${review.job_assignment_id}: ${reason}`)
					],
					judged: acc.judged.filter((one) => !own.includes(one))
				};
			},
			{ initial: asked }
		);
		const counts = counted(tally.counts, 'evidence_changed', tally.judged.length);

		const allFailures = [...sceneFailures, ...tally.failures];
		const needsRetry =
			tally.failures.length > 0 ||
			retryingJobs.size > 0 ||
			(counts['awaiting_inspection'] ?? 0) > 0;
		const isScheduledRetry =
			ctx.trigger.kind === 'system' &&
			ctx.trigger.cause === 'schedule' &&
			ctx.trigger.key === 'suspicion_retry';
		const madeProgress =
			(counts['checked'] ?? 0) > 0 || scenes.filled > 0 || inspection.inspected > 0;

		if (isScheduledRetry && tally.failures.length > 0 && !madeProgress) {
			return yield* new ReviewRunFailed({
				message: `Suspicion review retry failed with ${tally.failures.length} error(s): ${tally.failures[0]}`
			});
		}

		if (inspection.more || tally.judged.length > 0) {
			yield* ctx.schedule('review_job_assignment_suspicion', {}, { key: 'suspicion_continuation' });
		}
		if (needsRetry) {
			yield* ctx.schedule(
				'review_job_assignment_suspicion',
				{},
				{ at: Instant.unsafe(nextRetrySlotIso(String(ctx.now))), key: 'suspicion_retry' }
			);
		}
		return {
			assignment_count: tally.assignment_count,
			inference_count: tally.inference_count,
			failure_count: allFailures.length,
			counts,
			...(allFailures.length > 0 ? { failures: allFailures } : {})
		};
	}
});
