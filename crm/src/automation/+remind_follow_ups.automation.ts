import { automation, PlainDate, type Id } from '@norbital-ai/fuselage';
import { DateTime, Effect } from 'effect';
import { workspaceChannels } from '../lib/conversations.js';
import {
	leadFollowUps,
	reminderFor,
	reminderMail,
	reminderStep,
	type Step
} from '../lib/follow-ups.js';

/**
 * Reminds follow-up owners at 09:00 in their own time zone (workspace zone when unset) the day before, on the due day
 * and when overdue, escalating to whoever raised it after three days — in the inbox and by direct message through the
 * workspace's channels. Also plans a qualified lead's next follow-up on its cadence when it qualifies or an activity is
 * logged against it. Closing a follow-up disarms its remaining timers inside the write.
 */
export default automation({
	description:
		'Plans each qualified lead’s next follow-up on its cadence, and reminds follow-up owners by direct message the day before, on the due day and when overdue, escalating after three days.',
	on: [
		{
			model: 'tasks',
			at: 'due_on',
			offset: ['-1d', '0d', '1d', '3d'],
			time: '09:00',
			zone: 'owner.time_zone',
			where: { kind: { eq: 'follow_up' }, status: { eq: 'open' } }
		},
		{
			model: 'activities',
			verbs: ['create', 'update'],
			changed: ['company', 'occurred_at'],
			where: { company: { is_null: false } }
		},
		{
			model: 'companies',
			verbs: ['create', 'update'],
			where: { stage: { eq: 'qualified' } },
			enters: true
		}
	],
	policies: ['hq_automation'],
	concurrency: { max: 1 },
	run: function* (_, ctx) {
		/** Plans the next follow-up of each qualified lead in a page that has none open. */
		const planBatch = Effect.fnUntraced(function* (leads: Parameters<typeof leadFollowUps>[0]) {
			const ids = leads.map((lead) => lead.id);
			// two aggregates of one model: two reads (a read request names a model once)
			const touched = (yield* ctx.query({
				activities: {
					where: { company: { in: ids } },
					aggregate: { by: 'company', max: ['occurred_at'] }
				}
			})).activities.rows;
			const open = (yield* ctx.query({
				tasks: {
					where: { company: { in: ids }, kind: { eq: 'follow_up' }, status: { eq: 'open' } },
					aggregate: { by: 'company' }
				}
			})).tasks.rows;
			const planned = leadFollowUps(
				leads,
				new Map(touched.map((row) => [row.key.company, row.max?.occurred_at ?? null])),
				new Set(open.map((row) => row.key.company)),
				ctx.today,
				ctx.tz
			);
			if (planned.length > 0) yield* ctx.act({ 'tasks.create': planned });
			return planned.length;
		});
		/** Plans the qualified leads named (every one with `null`), a page of leads at a time. */
		const planLeads = Effect.fnUntraced(function* (companyIds: readonly Id<'companies'>[] | null) {
			if (companyIds !== null && companyIds.length === 0) return 0;
			const initial: number = 0;
			return yield* ctx.query(
				{
					companies: {
						where:
							companyIds === null
								? { stage: { eq: 'qualified' } }
								: { id: { in: companyIds }, stage: { eq: 'qualified' } },
						fields: ['name', 'owner', 'follow_up_days'],
						limit: 250
					}
				},
				function* (leads, { acc }) {
					return acc + (yield* planBatch(leads));
				},
				{ initial }
			);
		});

		const notifyRows = Effect.fnUntraced(function* (
			rows: readonly {
				readonly id: Id<'tasks'>;
				readonly subject: string;
				readonly due_on: PlainDate;
				readonly reminder: 'none' | Step;
				readonly created_by: Id<'sys_user'> | null;
				readonly owner: Id<'sys_user'> | null;
				readonly revision: number;
				readonly company: { readonly name: string } | null;
			}[],
			via: Effect.Success<ReturnType<typeof workspaceChannels>>,
			stepFor: (row: {
				readonly due_on: PlainDate;
				readonly reminder: 'none' | Step;
			}) => Step | null
		) {
			const owed = rows.flatMap((f) => {
				const step = stepFor(f);
				return step === null ? [] : [{ f, step }];
			});
			const notices = owed.flatMap(({ f, step }) => {
				const mail = reminderMail(step, {
					title: f.subject,
					due_on: f.due_on,
					about: f.company?.name ?? null
				});
				const readers = [f.owner, step === 'escalated' ? f.created_by : null].filter(
					(id): id is NonNullable<typeof id> => id != null
				);
				return readers.length === 0
					? []
					: [
							{
								to: [...new Set(readers)].map((user) => ({ user })),
								via,
								title: mail.subject,
								description: mail.text,
								link: { model: 'tasks' as const, id: f.id },
								once: `${f.id}:${step}:${f.due_on}`
							}
						];
			});
			if (notices.length > 0) yield* ctx.notify(notices);
			if (owed.length > 0)
				yield* ctx.act({
					'tasks.update': owed.map(({ f, step }) => ({
						target: { id: f.id, revision: f.revision },
						set: { reminder: step satisfies Step, reminded_at: ctx.now }
					}))
				});
			return owed.length;
		});

		if (ctx.trigger.kind === 'system' && ctx.trigger.cause === 'time') {
			const offset = ctx.trigger.offset;
			const via = yield* workspaceChannels(ctx);
			const initial: number = 0;
			const total = yield* ctx.query(
				{
					tasks: {
						where: {
							id: { in: [...ctx.trigger.records] },
							kind: { eq: 'follow_up' },
							status: { eq: 'open' }
						},
						fields: ['subject', 'due_on', 'reminder', 'created_by', 'owner', 'revision'],
						limit: 500,
						company: { fields: ['name'] }
					}
				},
				function* (rows, { acc }) {
					return acc + (yield* notifyRows(rows, via, (f) => reminderStep(offset, f.reminder)));
				},
				{ initial }
			);
			yield* ctx.progress({ text: `${total} reminders` });
			return;
		}

		if (ctx.trigger.kind === 'system' && ctx.trigger.cause === 'write') {
			let planned = 0;
			if (ctx.trigger.model === 'activities') {
				if (ctx.trigger.overflow) {
					planned = yield* planLeads(null);
				} else if (ctx.trigger.records.length > 0) {
					const activities = (yield* ctx.query({
						activities: {
							where: { id: { in: [...ctx.trigger.records] } },
							fields: ['company'],
							limit: ctx.trigger.records.length
						}
					})).activities.rows;
					const companyIds = [
						...new Set(activities.flatMap((row) => (row.company == null ? [] : [row.company])))
					];
					planned = yield* planLeads(companyIds);
				}
			} else {
				planned = yield* planLeads(ctx.trigger.overflow ? null : [...ctx.trigger.records]);
			}
			yield* ctx.progress({ text: `${planned} lead follow-ups planned` });
			return;
		}

		// Manual or scheduled run: plan qualified leads and deliver any owed reminders.
		const planned = yield* planLeads(null);
		const tomorrow = PlainDate.unsafe(
			DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(ctx.today), { days: 1 }))
		);
		const via = yield* workspaceChannels(ctx);
		const initial: number = 0;
		const total = yield* ctx.query(
			{
				tasks: {
					where: {
						kind: { eq: 'follow_up' },
						status: { eq: 'open' },
						due_on: { lte: tomorrow },
						reminder: { ne: 'escalated' }
					},
					fields: ['subject', 'due_on', 'reminder', 'created_by', 'owner', 'revision'],
					limit: 500,
					company: { fields: ['name'] }
				}
			},
			function* (rows, { acc }) {
				return (
					acc + (yield* notifyRows(rows, via, (f) => reminderFor(f.due_on, ctx.today, f.reminder)))
				);
			},
			{ initial }
		);
		yield* ctx.progress({ text: `${planned} lead follow-ups planned, ${total} reminders` });
	}
});
