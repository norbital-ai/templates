/**
 * Reminders: time triggers on `tasks.due_on` (`-1d`, `0d`, `1d`, `3d` at 09:00 in `owner.time_zone` with workspace
 * fallback), disarming on close with zero wakes (`t.quiet`), and write-triggered lead follow-up planning on activities,
 * qualification, and closing open follow-ups.
 */
import { describe, expect, it, layer } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { committed, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { leadFollowUps, reminderFor } from '../src/lib/follow-ups.js';
import {
	connectedAccount,
	idOf,
	member,
	nativeId,
	sharedWorkspace,
	recordAt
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
				[a, Instant.make('2026-09-30T20:00:00Z')],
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

layer(sharedWorkspace({ now: '2026-10-01T00:30:00Z' }), { excludeTestServices: true })(
	'follow-up reminders',
	(it) => {
		it.effect('closing a standalone follow-up disarms its timers immediately with zero wakes', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const owner = yield* member(t, [], { email: 'close@norbital.test', admin: true });
				const mail = yield* connectedAccount(t, 'email', 'Client mailbox');
				const admin = yield* t.as(owner);
				const sentBefore = t.fakes.links.sent.filter((s) => s.instance === mail).length;
				const created = yield* admin.create.tasks([
					{
						kind: 'follow_up',
						subject: 'Close me early',
						due_on: PlainDate.make('2026-10-10'),
						owner: owner.id
					}
				]);
				const task = committed(created).of('tasks');
				expect(yield* t.quiet('remind_follow_ups')).toBe(false);
				const closed = yield* admin.update.tasks([
					{ target: { id: task.id, revision: task.revision }, set: { status: 'done' } }
				]);
				expect(closed.kind).toBe('committed');
				expect(yield* t.quiet('remind_follow_ups')).toBe(true);
				t.clock.set('2026-10-15T01:00:30Z');
				yield* t.run_due();
				expect(t.fakes.links.sent.filter((s) => s.instance === mail).length - sentBefore).toBe(0);
			})
		);

		it.effect('fires at 09:00 in the owner’s own time zone', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				t.clock.set('2026-11-01T00:30:00Z');
				const owner = yield* member(t, [], { email: 'ny@norbital.test', admin: true });
				const asOwner = yield* t.as(owner);
				const sentBefore = t.fakes.links.sent.length;
				const setZone = yield* asOwner.update.sys_user([
					{
						target: yield* t.target('sys_user', owner.id),
						set: { time_zone: 'America/New_York' }
					}
				]);
				expect(setZone.kind).toBe('committed');
				const created = yield* asOwner.create.tasks([
					{
						kind: 'follow_up',
						subject: 'New York call',
						due_on: PlainDate.make('2026-11-02'),
						owner: owner.id
					}
				]);
				const taskId = committed(created).of('tasks').id;
				// 09:00 Singapore (20:00 Oct 31 New York): too early for the New York owner
				t.clock.set('2026-11-01T01:00:30Z');
				yield* t.run_due();
				expect(t.fakes.links.sent.length - sentBefore).toBe(0);
				// 09:00 EST (14:00 UTC on Nov 1 after DST change): fires in the owner's zone
				t.clock.set('2026-11-01T14:00:30Z');
				yield* t.run_due();
				expect(t.fakes.links.sent.length - sentBefore).toBe(1);
				// Clean up task so later tests stay isolated.
				yield* asOwner.update.tasks([
					{ target: yield* t.target('tasks', taskId), set: { status: 'done' } }
				]);
			})
		);

		it.effect(
			'time triggers notify the owner once per rung through the workspace channel, and escalate to whoever raised it',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					t.clock.set('2026-12-01T00:30:00Z');
					const lead = yield* member(t, [], { email: 'lead@norbital.test', admin: true });
					const owner = yield* member(t, [], { email: 'owner@norbital.test', admin: true });
					const as = yield* t.as(lead);
					const baseSent = t.fakes.links.sent.length;
					const created = yield* as.create.tasks([
						{
							kind: 'follow_up',
							subject: 'Chase the signed NDA',
							due_on: PlainDate.make('2026-12-02'),
							owner: owner.id
						},
						{
							kind: 'follow_up',
							subject: 'Send the UAT plan',
							due_on: PlainDate.make('2026-11-27'),
							owner: owner.id
						},
						{
							kind: 'follow_up',
							subject: 'Nothing yet',
							due_on: PlainDate.make('2026-12-20'),
							owner: owner.id
						}
					]);
					if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
					const taskIds = created.records
						.filter((r) => r.model === 'tasks')
						.map((r) => nativeId('tasks', r.id));
					const mailed = () =>
						t.fakes.links.sent.slice(baseSent).map((s) => {
							const m = Schema.decodeUnknownSync(
								Schema.Struct({ to: Schema.Array(Schema.String), subject: Schema.String })
							)(s.message);
							return [m.subject, [...m.to].sort()];
						});
					t.clock.set('2026-12-01T01:00:30Z');
					yield* t.run_due();
					expect(mailed()).toEqual(
						expect.arrayContaining([
							['Due tomorrow: Chase the signed NDA', ['owner@norbital.test']],
							['Overdue — escalated: Send the UAT plan', ['owner@norbital.test']],
							['Overdue — escalated: Send the UAT plan', ['lead@norbital.test']]
						])
					);
					expect(mailed()).toHaveLength(3);
					const { rows } = yield* as.query.tasks({
						name: 'due',
						where: { id: { in: taskIds } },
						order_by: { due_on: 'asc' }
					});
					expect(rows.map((r) => [r['subject'], r['reminder']])).toEqual([
						['Send the UAT plan', 'escalated'],
						['Chase the signed NDA', 'before'],
						['Nothing yet', 'none']
					]);
					const notices = yield* (yield* t.as(owner)).query.sys_notification({ name: 'default' });
					expect(notices.rows.length).toBeGreaterThanOrEqual(2);
					t.clock.set('2026-12-02T01:00:30Z');
					yield* t.run_due();
					expect(mailed().slice(3)).toEqual([
						['Due today: Chase the signed NDA', ['owner@norbital.test']]
					]);
					t.clock.set('2026-12-03T01:00:30Z');
					yield* t.run_due();
					expect(mailed().slice(4)).toEqual([
						['Overdue: Chase the signed NDA', ['owner@norbital.test']]
					]);
					t.clock.set('2026-12-05T01:00:30Z');
					yield* t.run_due();
					expect(mailed().slice(5)).toEqual(
						expect.arrayContaining([
							['Overdue — escalated: Chase the signed NDA', ['owner@norbital.test']],
							['Overdue — escalated: Chase the signed NDA', ['lead@norbital.test']]
						])
					);
					expect(mailed()).toHaveLength(7);
					for (const id of taskIds) {
						yield* as.update.tasks([
							{ target: yield* t.target('tasks', id), set: { status: 'done' } }
						]);
					}
				})
		);

		it.effect(
			'plans a qualified lead’s next follow-up on qualification, activities, and closing an open follow-up',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					t.clock.set('2027-01-01T02:00:00Z');
					const owner = yield* member(t, [], { email: 'rep@norbital.test', admin: true });
					const admin = yield* t.as(owner);
					const baseSent = t.fakes.links.sent.length;
					const companies = yield* admin.create.companies([
						{ name: 'Signal Works', follow_up_days: 5, owner: owner.id },
						{ name: 'Cold Lead', follow_up_days: 3, owner: owner.id }
					]);
					if (companies.kind !== 'committed') throw new Error(JSON.stringify(companies));
					const qualified = recordAt(
						companies.records.filter((record) => record.model === 'companies'),
						0
					).id;
					const cold = recordAt(
						companies.records.filter((record) => record.model === 'companies'),
						1
					).id;
					expect(
						(yield* admin.update.companies([
							{ target: yield* t.target('companies', qualified), set: { stage: 'qualified' } }
						])).kind
					).toBe('committed');
					yield* t.run_due();
					const initialTasks = (yield* admin.query.tasks({
						name: 'due',
						where: { company: { eq: qualified }, kind: { eq: 'follow_up' } }
					})).rows;
					expect(initialTasks.map((r) => [r['subject'], r['due_on']])).toEqual([
						['Follow up Signal Works', '2027-01-01']
					]);

					// Closing an open follow-up on a qualified lead immediately schedules the next cadence follow-up
					// without waiting for a separate activity write.
					const first = initialTasks[0];
					if (first === undefined) throw new Error('Expected initial follow-up');
					yield* admin.update.tasks([
						{
							target: yield* t.target('tasks', nativeId('tasks', first.id)),
							set: { status: 'done' }
						}
					]);
					yield* t.run_due();
					const scheduledOnClose = (yield* admin.query.tasks({
						name: 'due',
						where: {
							company: { in: [qualified, cold] },
							kind: { eq: 'follow_up' },
							status: { eq: 'open' }
						}
					})).rows;
					expect(scheduledOnClose.map((r) => [r['subject'], r['due_on'], r['owner']])).toEqual([
						['Follow up Signal Works', '2027-01-06', owner.id]
					]);

					// Logging activities on qualified (with open follow-up) and cold creates no duplicate or cold task.
					yield* admin.create.activities([
						{
							kind: 'call',
							subject: 'Discovery call',
							company: qualified,
							occurred_at: Instant.make('2027-01-02T03:00:00Z')
						},
						{
							kind: 'call',
							subject: 'Intro call',
							company: cold,
							occurred_at: Instant.make('2027-01-02T03:00:00Z')
						}
					]);
					yield* t.run_due();
					expect(
						(yield* admin.query.tasks({
							name: 'due',
							where: {
								company: { in: [qualified, cold] },
								kind: { eq: 'follow_up' },
								status: { eq: 'open' }
							}
						})).rows
					).toHaveLength(1);

					// The initial due-today follow-up caught up on creation, and the cadence follow-up's -1d reminder fires at 09:00 SGT on 2027-01-05.
					t.clock.set('2027-01-05T01:00:30Z');
					yield* t.run_due();
					expect(
						t.fakes.links.sent
							.slice(baseSent)
							.map(
								(s) =>
									Schema.decodeUnknownSync(Schema.Struct({ subject: Schema.String }))(s.message)
										.subject
							)
					).toEqual(['Due today: Follow up Signal Works', 'Due tomorrow: Follow up Signal Works']);
				})
		);
	}
);
