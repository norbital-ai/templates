import {
	model,
	msg,
	type EffectCtx,
	type Id,
	type Notice,
	type Row,
	type WorkspaceQuery
} from '@norbital-ai/fuselage';
import * as Effect from 'effect/Effect';
import { memberByContact, memberKeys } from '../../../../lib/dispatch.js';
const contacted = (contact: string | null | undefined) => (contact?.trim() ?? '') !== '';
/** The members a batch's contacts may name, in one read by their keys (none when no row names a contact). */
const membersFor = Effect.fnUntraced(function* (
	db: WorkspaceQuery,
	contacts: readonly (string | null | undefined)[]
) {
	const keys = memberKeys(contacts.filter(contacted));
	if (keys === null) return [];
	const sys_user = yield* db.query.sys_user({ name: 'default', where: keys.where });
	return sys_user.rows;
});
/**
 * Tells each contractor the pending jobs a write has just handed them, in one notice however many they are. A job handed
 * back to nobody, one already done and one the writer took themselves are no news.
 */
const notifyDispatched = Effect.fnUntraced(function* (
	changes: readonly {
		readonly before: Row<'job_assignments'> | null;
		readonly after: Row<'job_assignments'>;
	}[],
	ctx: EffectCtx<'job_assignments'>
) {
	const handed = new Map<Id<'sys_user'>, Row<'job_assignments'>[]>();
	for (const { before, after } of changes) {
		const holder = after.assignee_user_id;
		if (holder === null || holder === before?.assignee_user_id || after.status === 'completed')
			continue;
		if (ctx.actor.kind === 'member' && ctx.actor.id === holder) continue;
		handed.set(holder, [...(handed.get(holder) ?? []), after]);
	}
	if (handed.size === 0) return;
	yield* ctx.notify(
		[...handed].flatMap(([user, jobs]): Notice[] => {
			const [job] = jobs;
			if (job === undefined) return [];
			return [
				{
					title:
						jobs.length === 1
							? 'notifications.job_dispatched.title_one'
							: msg('notifications.job_dispatched.title_many', { count: jobs.length }),
					description: msg('notifications.job_dispatched.description', {
						jobs: jobs
							.slice(0, 3)
							.map(({ title, scheduled_for }) => `${title} (${scheduled_for})`)
							.join(' · ')
					}),
					to: [{ user }],
					link:
						jobs.length === 1
							? { model: 'job_assignments', id: job.id }
							: { path: '/app/field_ops_contractor/jobs' },
					once: `job-dispatched:${job.id}:${job.revision}`
				}
			];
		})
	);
});
/**
 * The work order and its dispatch in one row: pending until completed, dispatched by linking the contractor who holds
 * it. `status` is where the work got to; findings about it live in `suspicious_activity_logs`, so a suspicion never
 * erases progress. A contractor's email or phone number (`assignee_contact`) links the member it names; a contact no
 * member holds leaves the job without a contractor, which the board shows as a warning, never as a status.
 *
 * A work order names its site and day and may carry the dispatch system's reference and the WhatsApp message it came
 * from; those identity keys are create-only. Naming a contractor is the dispatch. A WhatsApp report lands as one update:
 * the progress, the photos it carried and the messages that are this job's slice of the conversation (each child's own
 * create callback stamps it). `suspicion_checked_at` is the review's stamp; any other change clears it, so the review
 * judges the job again. A job with no photo or message stays unchecked, unjudged, until its first evidence.
 */
export default model('job_assignments', {
	description: 'models.job_assignments.description',
	icon: 'lucide:clipboard-check',
	record_label: 'record.title',
	fields: {
		site_id: { kind: 'ref', to: 'sites', inverse: 'job_assignments' },
		/** The contractor holding the work: a member whose team holds `field_ops_contractor`, not a record. */
		assignee_user_id: { kind: 'ref', to: 'sys_user', optional: true },
		/** The contractor's email or phone number as entered; the write callbacks link the member it names. */
		assignee_contact: { kind: 'text', optional: true },
		/** The dispatch system's reference, when an imported sheet carries one; a sheet imported twice files once. */
		external_ref: { kind: 'text', optional: true },
		title: { kind: 'text' },
		nature: { kind: 'text', optional: true },
		scheduled_for: { kind: 'date' },
		description: { kind: 'text' },
		dispatched_at: { kind: 'instant', optional: true },
		status: {
			kind: 'enum',
			values: ['pending', 'completed'],
			default: 'pending'
		},
		completed_at: { kind: 'instant', optional: true },
		amount_charged: { kind: 'money', optional: true },
		/** Where the contractor reported the work from. */
		location: { kind: 'point', optional: true },
		location_address: { kind: 'text', optional: true },
		summary: { kind: 'text', optional: true },
		/** The WhatsApp message a job came from; retries of one delivery file it once. */
		source_message_id: { kind: 'text', optional: true, hidden: true },
		/** Written by the suspicion review only; any other change clears it. */
		suspicion_checked_at: { kind: 'instant', optional: true, hidden: true },
		/** Findings nobody has resolved yet: what the dispatch board marks. */
		open_findings: {
			kind: 'count',
			of: 'suspicion_logs',
			where: { resolved_at: { is_null: true } }
		}
	},
	constraints: {
		external_ref: { unique: ['external_ref'] },
		source_message_id: { unique: ['source_message_id'] }
	},
	indexes: {
		scheduled_for: { on: ['scheduled_for'] },
		suspicion_checked_at: { on: ['suspicion_checked_at'] },
		// `site_id` matches the site's own search text (name, address, unit, code, client); `external_ref` stays out, as
		// the contractor's output omits it
		search: { text: ['title', 'nature', 'summary', 'site_id'] },
		// `/semantic` in the jobs search box: the work described, on the host's default embedding model. `dim` is the width
		// of the `fus_embedding` column every job's vector and every probe are read at, so the host's model must honour it.
		semantic: {
			semantic: { fields: ['title', 'description', 'summary'], model: 'default', dim: 1536 }
		}
	},
	queries: {
		default: {
			fields: 'all',
			/** The photos filed on a job: so a reader (a controller, the WhatsApp envoy) sees what was sent for it. */
			photo_evidence: { fields: ['photo', 'source', 'flags', 'created_at'] },
			site_id: {
				fields: [
					'name',
					'address',
					'unit_number',
					'house_type',
					'site_code',
					'client_name',
					'site_key'
				]
			}
		},
		row: { fields: 'all' },
		/** A day's jobs as the dispatch map places them on their sites. */
		day: { fields: ['site_id', 'title', 'nature', 'scheduled_for'] },
		/** The work done at a site, as its history lists it. */
		history: {
			fields: [
				'site_id',
				'title',
				'dispatched_at',
				'status',
				'completed_at',
				'amount_charged',
				'location_address',
				'summary'
			]
		},
		/** What a review reads of each unchecked assignment; its basis keeps exactly these but the stamp. */
		unchecked: {
			fields: [
				'site_id',
				'title',
				'nature',
				'scheduled_for',
				'description',
				'status',
				'summary',
				'location',
				'suspicion_checked_at'
			]
		},
		/** A contractor's view of the jobs they hold: the work order and its progress, never dispatch provenance. */
		contractor: {
			fields: {
				exclude: [
					'assignee_contact',
					'external_ref',
					'source_message_id',
					'suspicion_checked_at',
					'open_findings'
				]
			}
		}
	},
	create: {
		fields: { exclude: ['suspicion_checked_at'] },
		transform: function* (changes, ctx) {
			const members = yield* membersFor(
				ctx,
				changes.map(({ set }) => set.assignee_contact)
			);
			return changes.map(({ set: row }) => {
				const linked = contacted(row.assignee_contact)
					? { ...row, assignee_user_id: memberByContact(members, row.assignee_contact) }
					: row;
				return {
					...linked,
					status: linked.status ?? ('pending' as const),
					dispatched_at: linked.dispatched_at ?? (linked.assignee_user_id != null ? ctx.now : null)
				};
			});
		},
		effect: function* (changes, ctx) {
			yield* ctx.schedule('review_job_assignment_suspicion', {}, { key: 'suspicion_review' });
			yield* notifyDispatched(changes, ctx);
		}
	},
	update: {
		fields: { exclude: ['external_ref', 'source_message_id'] },
		photo_evidence: { fields: ['photo', 'source'] },
		communication_logs: { fields: ['message', 'sent_at', 'sender', 'source_message_id'] },
		transform: function* (changes, ctx) {
			// a report files photos and messages; it never changes or removes one already filed
			const rewrite = changes.findIndex(({ set }) =>
				[set.photo_evidence, set.communication_logs].some(
					(filed) => filed !== undefined && Object.keys(filed).some((verb) => verb !== 'create')
				)
			);
			if (rewrite >= 0) return yield* ctx.refuse('errors.assignment_files_only', { row: rewrite });
			const members = yield* membersFor(
				ctx,
				changes.map(({ set }) => set.assignee_contact)
			);
			return changes.map(({ before, after, set: given }) => {
				// a new contact relinks the job: to the member it names, or to nobody
				const set = contacted(given.assignee_contact)
					? { ...given, assignee_user_id: memberByContact(members, given.assignee_contact) }
					: given;
				// only the review's own stamp leaves the job read; any other change is new evidence
				const reviewStamp = Object.keys(set).every((key) => key === 'suspicion_checked_at');
				return {
					...set,
					...(set.assignee_user_id != null &&
					before.dispatched_at == null &&
					set.dispatched_at === undefined
						? { dispatched_at: ctx.now }
						: {}),
					...(after.status === 'completed' && after.completed_at == null
						? { completed_at: ctx.now }
						: {}),
					...(reviewStamp ? {} : { suspicion_checked_at: null })
				};
			});
		},
		// a change that leaves the job unchecked: one that cleared the review's stamp, or new evidence on a job still
		// waiting for its first (a writer whose output omits the stamp sees it `undefined` and counts); the review's own
		// stamp is skipped
		effect: function* (changes, ctx) {
			if (changes.some(({ after }) => after.suspicion_checked_at == null))
				yield* ctx.schedule('review_job_assignment_suspicion', {}, { key: 'suspicion_review' });
			yield* notifyDispatched(changes, ctx);
		}
	},
	delete: {}
});
