/**
 * Reminders: time triggers on `tasks.due_on` (`-1d`, `0d`, `1d`, `3d` at 09:00 in `owner.time_zone` with workspace
 * fallback), disarming on close with zero wakes (`t.quiet`), and write-triggered lead follow-up planning on activities
 * and qualification.
 */
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { describe } from 'vitest';
import { leadFollowUps, reminderFor } from '../src/lib/follow-ups.js';
import {
	connectedAccount,
	idOf,
	member,
	nativeId,
	pageOf,
	recordOf,
	targetOf,
	workspace
} from './workspace.js';

describe('reminderFor', () => {
	it.each([
		['2026-10-05', '2026-10-01', 'none', null],
		['2026-10-02', '2026-10-01', 'none', 'before'],
		['2026-10-02', '2026-10-01', 'before', null],
		['2026-10-01', '2026-10-01', 'before', 'due'],
		['2026-10-01', '2026-10-01', 'none', 'due'],
		['2026-10-01', '2026-10-02', 'due', 'overdue'],
		['2026-10-01', '2026-10-03', 'overdue', null],
		['2026-10-01', '2026-10-04', 'overdue', 'escalated'],
		['2026-10-01', '2026-10-09', 'none', 'escalated'],
		['2026-10-01', '2026-10-09', 'escalated', null]
	] satisfies readonly [
		string,
		string,
		Parameters<typeof reminderFor>[2],
		ReturnType<typeof reminderFor>
	][])('due %s, today %s, last %s → %s', (due, today, sent, owed) => {
		expect(reminderFor(due, today, sent)).toBe(owed);
	});
});

it.live(
	'time triggers notify the owner once per rung through the workspace channel, and escalate to whoever raised it',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace({
				now: '2026-10-01T00:30:00Z'
			});
			const lead = yield* member(t, [], { email: 'lead@norbital.test', admin: true });
			const owner = yield* member(t, [], { email: 'owner@norbital.test', admin: true });
			// the workspace's own account: a notice via it reaches each recipient's handle there
			const mail = yield* connectedAccount(t, 'email', 'Client mailbox');
			const as = yield* t.as(lead);
			const created = yield* as.act({
				'tasks.create': [
					{
						kind: 'follow_up',
						subject: 'Chase the signed NDA',
						due_on: PlainDate.make('2026-10-02'),
						owner: owner.id
					},
					{
						kind: 'follow_up',
						subject: 'Send the UAT plan',
						due_on: PlainDate.make('2026-09-27'),
						owner: owner.id
					},
					{
						kind: 'follow_up',
						subject: 'Nothing yet',
						due_on: PlainDate.make('2026-10-20'),
						owner: owner.id
					}
				]
			});
			expect(created.kind).toBe('committed');
			const mailed = () =>
				t.fakes.links.sent
					.filter((sent) => sent.instance === mail)
					.map((s) => {
						const m = Schema.decodeUnknownSync(
							Schema.Struct({ to: Schema.Array(Schema.String), subject: Schema.String })
						)(s.message);
						return [m.subject, [...m.to].sort()];
					});
			t.clock.set('2026-10-01T01:00:30Z'); // 09:00 in Singapore
			yield* t.run_due(); // the queued direct messages go out
			expect(mailed()).toEqual(
				expect.arrayContaining([
					['Due tomorrow: Chase the signed NDA', ['owner@norbital.test']],
					['Overdue — escalated: Send the UAT plan', ['owner@norbital.test']],
					['Overdue — escalated: Send the UAT plan', ['lead@norbital.test']]
				])
			);
			expect(mailed()).toHaveLength(3);
			const { rows } = pageOf(yield* as.query({ tasks: { order_by: { due_on: 'asc' } } }), 'tasks');
			expect(rows.map((r) => [r['subject'], r['reminder']])).toEqual([
				['Send the UAT plan', 'escalated'],
				['Chase the signed NDA', 'before'],
				['Nothing yet', 'none']
			]);
			const notices = pageOf(
				yield* (yield* t.as(owner)).query({ sys_notification: {} }),
				'sys_notification'
			);
			expect(notices.rows.length).toBeGreaterThanOrEqual(2);
			// due day (0d): the NDA is due today, the escalation is not repeated
			t.clock.set('2026-10-02T01:00:30Z');
			yield* t.run_due();
			expect(mailed().slice(3)).toEqual([
				['Due today: Chase the signed NDA', ['owner@norbital.test']]
			]);
			// one day overdue (1d)
			t.clock.set('2026-10-03T01:00:30Z');
			yield* t.run_due();
			expect(mailed().slice(4)).toEqual([
				['Overdue: Chase the signed NDA', ['owner@norbital.test']]
			]);
			// three days overdue (3d): escalates to whoever raised it
			t.clock.set('2026-10-05T01:00:30Z');
			yield* t.run_due();
			expect(mailed().slice(5)).toEqual(
				expect.arrayContaining([
					['Overdue — escalated: Chase the signed NDA', ['owner@norbital.test']],
					['Overdue — escalated: Chase the signed NDA', ['lead@norbital.test']]
				])
			);
			expect(mailed()).toHaveLength(7);
		}).pipe(Effect.scoped)
);

it.live('fires at 09:00 in the owner’s own time zone', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-01T00:30:00Z' });
		const owner = yield* member(t, [], { email: 'ny@norbital.test', admin: true });
		const mail = yield* connectedAccount(t, 'email', 'Client mailbox');
		const asOwner = yield* t.as(owner);
		const setZone = yield* asOwner.act({
			'sys_user.update': [
				{
					target: yield* targetOf(t, 'sys_user', owner.id),
					set: { time_zone: 'America/New_York' }
				}
			]
		});
		expect(setZone.kind).toBe('committed');
		const created = yield* asOwner.act({
			'tasks.create': [
				{
					kind: 'follow_up',
					subject: 'New York call',
					due_on: PlainDate.make('2026-10-02'),
					owner: owner.id
				}
			]
		});
		expect(created.kind).toBe('committed');
		// 09:00 Singapore (21:00 Sep 30 New York): too early for the New York owner
		t.clock.set('2026-10-01T01:00:30Z');
		yield* t.run_due();
		expect(t.fakes.links.sent.filter((s) => s.instance === mail)).toHaveLength(0);
		// 09:00 EDT (13:00 UTC): fires in the owner's zone
		t.clock.set('2026-10-01T13:00:30Z');
		yield* t.run_due();
		expect(t.fakes.links.sent.filter((s) => s.instance === mail)).toHaveLength(1);
	}).pipe(Effect.scoped)
);

it.live('closing a follow-up disarms its timers immediately with zero wakes', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-01T00:30:00Z' });
		const owner = yield* member(t, [], { email: 'close@norbital.test', admin: true });
		const mail = yield* connectedAccount(t, 'email', 'Client mailbox');
		const admin = yield* t.as(owner);
		const created = yield* admin.act({
			'tasks.create': [
				{
					kind: 'follow_up',
					subject: 'Close me early',
					due_on: PlainDate.make('2026-10-10'),
					owner: owner.id
				}
			]
		});
		if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
		const task = recordOf(created.records, 'tasks');
		expect(yield* t.quiet('remind_follow_ups')).toBe(false);
		const closed = yield* admin.act({
			'tasks.update': [
				{ target: { id: task.id, revision: task.revision }, set: { status: 'done' } }
			]
		});
		expect(closed.kind).toBe('committed');
		expect(yield* t.quiet('remind_follow_ups')).toBe(true);
		t.clock.set('2026-10-15T01:00:30Z');
		yield* t.run_due();
		expect(t.fakes.links.sent.filter((s) => s.instance === mail)).toHaveLength(0);
	}).pipe(Effect.scoped)
);

it.live('plans a qualified lead’s next follow-up on activity writes and arms its reminders', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-01T02:00:00Z' });
		const owner = yield* member(t, [], { email: 'rep@norbital.test', admin: true });
		const mail = yield* connectedAccount(t, 'email', 'Client mailbox');
		const admin = yield* t.as(owner);
		const companies = yield* admin.act({
			'companies.create': [
				{
					name: 'Signal Works',
					follow_up_days: 5,
					owner: owner.id
				},
				{
					name: 'Cold Lead',
					follow_up_days: 3,
					owner: owner.id
				}
			]
		});
		if (companies.kind !== 'committed') throw new Error(JSON.stringify(companies));
		const qualified = recordOf(companies.records, 'companies', 0).id;
		const cold = recordOf(companies.records, 'companies', 1).id;
		expect(
			(yield* admin.act({
				'companies.update': [
					{ target: yield* targetOf(t, 'companies', qualified), set: { stage: 'qualified' } }
				]
			})).kind
		).toBe('committed');
		yield* t.run_due();
		const initialTasks = pageOf(
			yield* admin.query({ tasks: { where: { kind: { eq: 'follow_up' } } } }),
			'tasks'
		).rows;
		expect(initialTasks.map((r) => [r['subject'], r['due_on']])).toEqual([
			['Follow up Signal Works', '2026-10-01']
		]);
		// close the initial follow-up, then log activities on both companies
		const first = initialTasks[0];
		if (first === undefined) throw new Error('Expected initial follow-up');
		const closed = yield* admin.act({
			'tasks.update': [
				{
					target: yield* targetOf(t, 'tasks', nativeId('tasks', first.id)),
					set: { status: 'done' }
				}
			]
		});
		expect(closed.kind).toBe('committed');
		const logged = yield* admin.act({
			'activities.create': [
				{
					kind: 'call',
					subject: 'Discovery call',
					company: qualified,
					occurred_at: Instant.make('2026-10-01T10:00:00Z')
				},
				{
					kind: 'call',
					subject: 'Intro call',
					company: cold,
					occurred_at: Instant.make('2026-10-01T10:00:00Z')
				}
			]
		});
		expect(logged.kind).toBe('committed');
		yield* t.run_due();
		const openAfter = pageOf(
			yield* admin.query({
				tasks: { where: { kind: { eq: 'follow_up' }, status: { eq: 'open' } } }
			}),
			'tasks'
		).rows;
		expect(openAfter.map((r) => [r['subject'], r['due_on'], r['owner']])).toEqual([
			['Follow up Signal Works', '2026-10-06', owner.id]
		]);
		// another activity while an open follow-up exists creates no duplicate
		expect(
			(yield* admin.act({
				'activities.create': [
					{
						kind: 'note',
						subject: 'Follow-on notes',
						company: qualified,
						occurred_at: Instant.make('2026-10-02T03:00:00Z')
					}
				]
			})).kind
		).toBe('committed');
		yield* t.run_due();
		expect(
			pageOf(
				yield* admin.query({
					tasks: { where: { kind: { eq: 'follow_up' }, status: { eq: 'open' } } }
				}),
				'tasks'
			).rows
		).toHaveLength(1);
		// the initial due-today follow-up caught up on creation, and the activity-planned follow-up’s -1d reminder fires at 09:00 SGT on 2026-10-05
		t.clock.set('2026-10-05T01:00:30Z');
		yield* t.run_due();
		expect(
			t.fakes.links.sent
				.filter((s) => s.instance === mail)
				.map(
					(s) =>
						Schema.decodeUnknownSync(Schema.Struct({ subject: Schema.String }))(s.message).subject
				)
		).toEqual(['Due today: Follow up Signal Works', 'Due tomorrow: Follow up Signal Works']);
	}).pipe(Effect.scoped)
);

describe('leadFollowUps', () => {
	const company = Schema.decodeUnknownSync(idOf('companies'));
	const a = company('0b000000-0000-4000-8000-00000000000a'),
		b = company('0b000000-0000-4000-8000-00000000000b'),
		c = company('0b000000-0000-4000-8000-00000000000c');
	const leads = [
		{ id: a, name: 'Touched', owner: null, follow_up_days: 7 },
		{ id: b, name: 'Open', owner: null, follow_up_days: 7 },
		{ id: c, name: 'Stale', owner: null, follow_up_days: 3 }
	];
	it('plans the next follow-up on each cadence, never beside an open one, never in the past', () => {
		const planned = leadFollowUps(
			leads,
			new Map([
				[a, Instant.make('2026-09-30T20:00:00Z')], // 1 October in Singapore
				[c, Instant.make('2026-09-01T00:00:00Z')]
			]),
			new Set([b]),
			PlainDate.make('2026-10-02'),
			'Asia/Singapore'
		);
		expect(planned.map((f) => [f.subject, f.due_on, f.company])).toEqual([
			['Follow up Touched', '2026-10-08', a],
			['Follow up Stale', '2026-10-02', c]
		]);
	});
});
