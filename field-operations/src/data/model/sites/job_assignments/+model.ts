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
import { memberKeys } from '../../../../service/dispatch/io.js';
import { memberByContact } from '../../../../service/dispatch/+service.js';

const contacted = (contact: string | null | undefined) => (contact?.trim() ?? '') !== '';

const membersFor = Effect.fnUntraced(function* (
	db: WorkspaceQuery,
	contacts: readonly (string | null | undefined)[]
) {
	const keys = memberKeys(contacts.filter(contacted));
	if (keys === null) return [];
	const sys_user = yield* db.query.sys_user({ name: 'default', where: keys.where });
	return sys_user.rows;
});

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

export default model('job_assignments', {
	description: 'models.job_assignments.description',
	icon: 'lucide:clipboard-check',
	record_label: 'record.title',
	fields: {
		site_id: { kind: 'ref', to: 'sites', inverse: 'job_assignments' },
		assignee_user_id: { kind: 'ref', to: 'sys_user', optional: true },
		assignee_contact: { kind: 'text', optional: true },
		external_ref: { kind: 'text', optional: true },
		title: { kind: 'text', translate: true },
		nature: { kind: 'text', translate: true, optional: true },
		scheduled_for: { kind: 'date' },
		description: { kind: 'text', translate: true },
		dispatched_at: { kind: 'instant', optional: true },
		status: {
			kind: 'state',
			initial: 'pending',
			states: {
				pending: { to: ['completed'] },
				completed: { to: ['pending'], stamp: 'completed_at' }
			}
		},
		completed_at: { kind: 'instant', optional: true },
		amount_charged: { kind: 'money', optional: true },
		location: { kind: 'point', optional: true },
		location_address: { kind: 'text', optional: true },
		summary: { kind: 'text', translate: true, optional: true },
		source_message_id: { kind: 'text', optional: true, hidden: true },
		suspicion_checked_at: { kind: 'instant', optional: true, hidden: true },
		open_findings: {
			kind: 'count',
			of: 'suspicion_logs',
			where: { status: { eq: 'open' } }
		}
	},
	constraints: {
		external_ref: { unique: ['external_ref'] },
		source_message_id: { unique: ['source_message_id'] }
	},
	indexes: {
		scheduled_for: { on: ['scheduled_for'] },
		suspicion_checked_at: { on: ['suspicion_checked_at'] },
		search: { text: ['title', 'nature', 'summary', 'site_id'] },
		semantic: {
			semantic: { fields: ['title', 'description', 'summary'], model: 'default', dim: 1536 }
		}
	},
	queries: {
		default: {
			fields: 'all',
			assignee_user_id: { fields: ['name'] },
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
				'amount_charged',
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
		},
		/** What a WhatsApp group is told of a job: the work order and its progress, never the charge. */
		group: {
			fields: [
				'site_id',
				'title',
				'nature',
				'scheduled_for',
				'description',
				'assignee_user_id',
				'status',
				'completed_at',
				'summary'
			]
		}
	},
	create: {
		fields: { exclude: ['suspicion_checked_at', 'completed_at'] },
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
					dispatched_at: linked.dispatched_at ?? (linked.assignee_user_id != null ? ctx.now : null)
				};
			});
		},
		effect: function* (changes, ctx) {
			yield* notifyDispatched(changes, ctx);
		}
	},
	update: {
		fields: { exclude: ['external_ref', 'source_message_id', 'completed_at'] },
		photo_evidence: { fields: ['photo', 'source'] },
		communication_logs: { fields: ['message', 'sent_at', 'sender', 'source_message_id'] },
		transform: function* (changes, ctx) {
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
				const clearStaleContact =
					given.assignee_user_id !== undefined &&
					given.assignee_contact === undefined &&
					before.assignee_contact != null;
				const set = contacted(given.assignee_contact)
					? { ...given, assignee_user_id: memberByContact(members, given.assignee_contact) }
					: clearStaleContact
						? { ...given, assignee_contact: null }
						: given;
				const reviewStamp = Object.keys(set).every((key) => key === 'suspicion_checked_at');
				return {
					...set,
					...(set.assignee_user_id != null &&
					before.dispatched_at == null &&
					set.dispatched_at === undefined
						? { dispatched_at: ctx.now }
						: {}),
					...(after.status === 'pending' && before.completed_at != null
						? { completed_at: null }
						: {}),
					...(reviewStamp ? {} : { suspicion_checked_at: null })
				};
			});
		},
		effect: function* (changes, ctx) {
			yield* notifyDispatched(changes, ctx);
		}
	},
	delete: {}
});
