import { automation, PlainDate, type Id, type Instant } from '@norbital-ai/fuselage';
import { DateTime, Effect } from 'effect';
import { workspaceChannels } from '../service/conversations/io.js';
import { leadFollowUps, reminderMail } from '../service/follow_ups/io.js';
import { reminderFor, reminderStep, type Step } from '../service/follow_ups/+service.js';

const laterInstant = (a: Instant | null, b: Instant | null): Instant | null =>
	a === null ? b : b === null || a >= b ? a : b;

/**
 * Reminds follow-up owners at 09:00 in their own time zone (workspace zone when unset) the day before, on the due day
 * and when overdue, escalating to whoever raised it after three days — in the inbox and by direct message through the
 * workspace's channels. Also plans a qualified lead's next follow-up on its cadence when it qualifies, an activity is
 * logged against it or its follow-up closes. Closing a follow-up disarms its remaining timers inside the write.
 */
export default automation({
	description: 'automations.remind_follow_ups.description',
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
		},
		{
			model: 'tasks',
			verbs: ['update'],
			changed: ['status'],
			where: {
				kind: { eq: 'follow_up' },
				status: { in: ['done', 'cancelled'] },
				company: { is_null: false }
			}
		}
	],
	policies: ['hq_automation'],
	concurrency: { max: 1 },
	run: function* (_, ctx) {
		/** Plans the next follow-up of each qualified lead in a page that has none open. */
		const planBatch = Effect.fnUntraced(function* (leads: Parameters<typeof leadFollowUps>[0]) {
			const ids = leads.map((lead) => lead.id);
			const [touched, open, closed] = yield* Effect.all(
				[
					ctx.query.activities({
						name: 'timeline',
						where: { company: { in: ids } },
						aggregate: { by: 'company', max: ['occurred_at'] }
					}),
					ctx.query.tasks({
						name: 'due',
						where: { company: { in: ids }, kind: { eq: 'follow_up' }, status: { eq: 'open' } },
						aggregate: { by: 'company' }
					}),
					ctx.query.tasks({
						name: 'due',
						where: {
							company: { in: ids },
							kind: { eq: 'follow_up' },
							status: { in: ['done', 'cancelled'] }
						},
						aggregate: { by: 'company', max: ['updated_at'] }
					})
				],
				{ concurrency: 'unbounded' }
			);
			const lastTouched = new Map<Id<'companies'> | null, Instant | null>();
			for (const row of touched.rows)
				lastTouched.set(row.key.company, row.max?.occurred_at ?? null);
			for (const row of closed.rows)
				lastTouched.set(
					row.key.company,
					laterInstant(lastTouched.get(row.key.company) ?? null, row.max?.updated_at ?? null)
				);
			const planned = leadFollowUps(
				leads,
				lastTouched,
				new Set(open.rows.map((row) => row.key.company)),
				ctx.today,
				ctx.tz
			);
			if (planned.length > 0) yield* ctx.create.tasks(planned);
			return planned.length;
		});
		/** Plans the qualified leads named (every one with `null`), a page of leads at a time. */
		const planLeads = Effect.fnUntraced(function* (companyIds: readonly Id<'companies'>[] | null) {
			if (companyIds !== null && companyIds.length === 0) return 0;
			const initial: number = 0;
			return yield* ctx.query.companies(
				{
					name: 'card',
					where:
						companyIds === null
							? { stage: { eq: 'qualified' } }
							: { id: { in: companyIds }, stage: { eq: 'qualified' } },
					limit: 250,
					omit: ['company_key', 'domain']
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
				yield* ctx.update.tasks(
					owed.map(({ f, step }) => ({
						target: { id: f.id, revision: f.revision },
						set: { reminder: step satisfies Step, reminded_at: ctx.now }
					}))
				);
			return owed.length;
		});

		if (ctx.trigger.kind === 'system' && ctx.trigger.cause === 'time') {
			const offset = ctx.trigger.offset;
			const via = yield* workspaceChannels(ctx);
			const initial: number = 0;
			const total = yield* ctx.query.tasks(
				{
					name: 'due',
					where: {
						id: { in: [...ctx.trigger.records] },
						kind: { eq: 'follow_up' },
						status: { eq: 'open' }
					},
					limit: 500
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
			if (ctx.trigger.overflow) {
				planned = yield* planLeads(null);
			} else {
				const { changes } = ctx.trigger;
				const touched = changes.flatMap((change) =>
					change.model === 'activities' ? [change.id] : []
				);
				const closed = changes.flatMap((change) => (change.model === 'tasks' ? [change.id] : []));
				const { activities, tasks } = yield* Effect.all(
					{
						activities:
							touched.length === 0
								? Effect.succeed({ rows: [] })
								: ctx.query.activities({
										name: 'timeline',
										where: { id: { in: touched } },
										limit: touched.length
									}),
						tasks:
							closed.length === 0
								? Effect.succeed({ rows: [] })
								: ctx.query.tasks({
										name: 'due',
										where: { id: { in: closed } },
										limit: closed.length
									})
					},
					{ concurrency: 'unbounded' }
				);
				planned = yield* planLeads([
					...new Set([
						...changes.flatMap((change) => (change.model === 'companies' ? [change.id] : [])),
						...[...activities.rows, ...tasks.rows].flatMap((row) =>
							row.company == null ? [] : [row.company.id]
						)
					])
				]);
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
		const total = yield* ctx.query.tasks(
			{
				name: 'due',
				where: {
					kind: { eq: 'follow_up' },
					status: { eq: 'open' },
					due_on: { lte: tomorrow },
					reminder: { ne: 'escalated' }
				},
				limit: 500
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
