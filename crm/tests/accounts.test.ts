import { sharedWorkspace, member, wireAct, instance_id, connectedAccount } from './workspace.js';
import { Effect, Predicate } from 'effect';
import { committed, TestWorkspace, JobResult } from '@norbital-ai/fuselage-cli/test';
import { expect, layer } from '@effect/vitest';
import type { Json, Provider } from '@norbital-ai/fuselage/engine';
import { personalAccount } from './personal-fixture.js';

const provider = (driver: 'email' | 'whatsapp', history: Json): Provider => ({
	driver,
	personal: true,
	id: `fake-${driver}`,
	label: `Fake ${driver}`,
	setup: { kind: 'form', steps: [], fields: [{ name: 'account', label: 'Account' }] },
	async open(ctx) {
		return {
			async pair(input) {
				const account = Predicate.isObject(input) ? input['account'] : undefined;
				if (typeof account !== 'string') throw new Error('an account is required');
				await ctx.credentials.write(new Map([['credential', { account }]]));
				await ctx.status({ state: 'connected', account });
				await ctx.emit({ kind: 'messages', messages: [history], history: true });
			},
			async close() {}
		};
	}
});

const providers = [
	provider('whatsapp', {
		id: 'w1',
		thread: '6581234506@s.whatsapp.net',
		sent_at: '2026-10-01T01:00:00Z',
		from: { handle: '6581234506@s.whatsapp.net', name: 'Aaron' },
		text: 'Call at 3?',
		attachments: []
	}),
	provider('email', {
		id: '<m1@example.test>',
		sent_at: '2026-10-01T01:00:00Z',
		from: { address: 'aaron@example.test', name: 'Aaron' },
		to: [{ address: 'alice@norbital.test', name: null }],
		subject: 'Pilot timetable',
		text: 'Here is the timetable.',
		headers: {}
	})
];

layer(sharedWorkspace({ now: '2026-10-01T02:00:00Z', providers }), { excludeTestServices: true })(
	'accounts',
	(it) => {
		it.effect(
			'a sales member connects and pairs their own WhatsApp and mailbox; a colleague neither sees nor manages them',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const alice = yield* member(t, ['sales', 'crm'], { email: 'alice@norbital.test' });
					const bob = yield* member(t, ['sales', 'crm'], { email: 'bob@norbital.test' });
					const phone = yield* personalAccount(t, alice, 'personal_whatsapp');
					const mailbox = yield* personalAccount(t, alice, 'personal_email');
					for (const [instance, account] of [
						[phone, '+6591110000'],
						[mailbox, 'alice@norbital.test']
					] as const) {
						expect(yield* t.integrations.may(alice, instance)).toBe(true);
						expect(yield* t.integrations.may(bob, instance)).toBe(false);
						yield* t.integrations.pair(instance, { account });
						expect(
							(yield* (yield* t.as(alice)).query.sys_integration({
								name: 'default',
								where: { id: { eq: instance } },
								limit: 1
							})).rows[0] ?? null
						).toMatchObject({ owner: alice.id, status: { state: 'connected', account } });
					}
					expect(
						yield* t.integrations.may(alice, yield* connectedAccount(t, 'email', 'Client mailbox'))
					).toBe(false);

					yield* t.run_due();
					yield* (yield* t.as(t.admin)).run('sync_messages', {}, JobResult);
					yield* t.run_due();
					const filed = yield* (yield* t.as(t.admin)).query.activities({
						name: 'row',
						where: { source_user: { eq: alice.id } }
					});
					expect(filed.rows.map((r) => [r.source_key, r.transport, r.source_user]).sort()).toEqual(
						[
							[phone, 'whatsapp', alice.id],
							[mailbox, 'email', alice.id]
						].sort()
					);
					expect(
						(yield* (yield* t.as(bob)).query.sys_integration({ name: 'default' })).rows
					).toEqual([]);
					expect(
						(yield* (yield* t.as(bob)).query.sys_integration({
							name: 'default',
							where: { id: { eq: phone } },
							limit: 1
						})).rows[0] ?? null
					).toBeNull();
					expect(
						(yield* (yield* t.as(alice)).query.sys_integration({ name: 'default' })).rows
							.map((r) => r.id)
							.sort()
					).toEqual([phone, mailbox].sort());
				})
		);

		it.effect(
			'a sales member manages only their own accounts: no colleague’s, no workspace connection, no envoy',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const alice = yield* member(t, ['sales', 'crm']);
					const bob = yield* member(t, ['sales', 'crm']);
					const as = yield* t.as(alice);
					const phone = yield* personalAccount(t, alice, 'personal_whatsapp');
					expect(
						yield* Effect.flip(
							as.create.sys_integration([
								{ integration: 'personal_whatsapp', name: 'Bob', owner: bob.id }
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(
							as.create.sys_integration([{ integration: 'whatsapp', name: 'Workspace' }])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					const shared = yield* connectedAccount(t, 'email', 'Client mailbox 2');
					expect(
						yield* Effect.flip(
							wireAct(t, alice, 'sys_integration.update', [
								{ target: yield* t.target('sys_integration', shared), set: { name: 'Mine now' } }
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(
							wireAct(t, alice, 'sys_integration.update', [
								{ target: yield* t.target('sys_integration', phone), set: { owner: null } }
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(
							(yield* t.as(bob)).update.sys_integration([
								{ target: yield* t.target('sys_integration', phone), set: { active: false } }
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						(yield* as.update.sys_integration([
							{ target: yield* t.target('sys_integration', phone), set: { name: 'Work phone' } }
						])).kind
					).toBe('committed');
				})
		);

		it.effect(
			'a member owns one Google Calendar account, and only a member’s own account imports',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const alice = yield* member(t, ['sales', 'crm']);
					const created = yield* (yield* t.as(alice)).create.sys_integration([
						{ integration: 'google_calendar', name: 'Google Calendar', owner: alice.id }
					]);
					if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
					const first = yield* instance_id(
						yield* t.as(alice),
						'google_calendar',
						committed(created).of('sys_integration').id
					);
					expect(yield* Effect.flip(instance_id(yield* t.as(alice), 'email', first))).toMatchObject(
						{ _tag: 'SchemaError' }
					);
					expect(
						yield* Effect.flip(
							(yield* t.as(alice)).create.sys_integration([
								{ integration: 'google_calendar', name: 'Another calendar', owner: alice.id }
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						(yield* (yield* t.as(alice)).query.sys_integration({
							name: 'default',
							where: { id: { eq: first } },
							limit: 1
						})).rows[0] ?? null
					).toMatchObject({
						configuration: { calendars: ['primary'] }
					});
					expect(
						yield* Effect.flip(
							(yield* t.as(t.admin)).create.sys_integration([
								{ integration: 'google_calendar', name: 'Shared' }
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });

					t.fakes.links.page = Effect.fnUntraced(function* () {
						return {
							items: [
								{
									id: 'event-1',
									summary: 'Visit',
									description: null,
									location: null,
									url: null,
									status: 'confirmed',
									start: { date: '2026-10-13' },
									end: { date: '2026-10-14' },
									source: { id: 'event-1' }
								}
							],
							cursor: 'c1',
							more: false
						};
					});
					yield* t.syncs.read('calendar_entries.sync.google_calendar');
					const entries = yield* (yield* t.as(t.admin)).query.calendar_entries({
						name: 'default',
						where: { account: { eq: first } }
					});
					expect(entries.rows.map((r) => [r.account, r.source_user])).toEqual([[first, alice.id]]);
				})
		);
	}
);
