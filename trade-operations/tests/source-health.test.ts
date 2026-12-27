import { Effect, Schema } from 'effect';
import { expect, it } from '@effect/vitest';
import { msg, PlainDate, type ConnectionState, type Row } from '@norbital-ai/fuselage';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { attentionNotices } from '../src/lib/warnings.js';
import { workspace, type T } from './kit.js';
import { fixtureId } from './test-runtime.js';

const Notice = Schema.Struct({
	member: Schema.String,
	title: Schema.String,
	body: Schema.NullOr(Schema.String)
});
const notices = (t: T) =>
	t.db.rows(Notice, {
		text: "SELECT member, title, body FROM sys_notification WHERE title LIKE '%needs attention' ORDER BY at",
		params: []
	});

it.live(
	'a read that succeeds but reports attention tells the workspace administrator only, once a day',
	() =>
		Effect.gen(function* () {
			// no Kingdee answers here: the read the clock passes would fail
			const t = yield* workspace({ links: null });
			const admin = t.admin.actor;
			if (admin.kind !== 'member') throw new Error('A workspace administrator is required');
			t.member([], { teams: ['configurators'], email: 'configuration@test.example' });
			const ledger = fixtureId('sys_integration', 'kingdee');
			// the ledger's status as Fuselage writes it after a read, and the update that carries it
			yield* t.db.write({
				text: 'UPDATE sys_integration SET status = $1::jsonb WHERE id = $2',
				params: [
					'{"state":"connected","health":{"state":"attention","code":"windowLag"},"failing":{}}',
					ledger
				]
			});
			yield* (yield* t.as(t.admin)).update.sys_integration([
				{ target: { id: ledger }, set: { name: 'Head office' } }
			]);
			t.clock.set('2026-10-11T00:00:30Z');
			yield* t.run_due();
			expect(yield* notices(t)).toEqual([
				{
					member: admin.id,
					title: 'Head office needs attention',
					body: 'An accounting source window is taking longer than the configured limit.'
				}
			]);

			// what a morning's run tells of each ledger: once that day, to the administrators
			const admins = [fixtureId('sys_user', admin.id)];
			const today = PlainDate.make('2026-10-12');
			const tells = (
				state: ConnectionState,
				status: Row<'sys_integration'>['status'],
				name: string
			) => attentionNotices([{ id: ledger, name, state, status }], admins, today);
			expect(
				tells(
					'connected',
					{ health: { state: 'attention', code: 'windowLag' }, failing: {} },
					'Head office'
				)
			).toEqual([
				{
					to: [{ user: admins[0] }],
					title: msg('notifications.source_health.attention_title', { name: 'Head office' }),
					description: 'notifications.source_health.window_lag',
					once: `${ledger}:attention:2026-10-12:windowLag`
				}
			]);
			// Fuselage tells administrators of a failed read and a failed connection itself
			const failing = { 'products.sync.kingdee': '2026-10-10T00:00:00Z' };
			expect(
				tells(
					'connected',
					{ health: { state: 'attention', message: 'Login failed.' }, failing },
					'Branch A'
				)
			).toEqual([]);
			expect(tells('error', { error: 'SQL TCP refused' }, 'Branch B')).toEqual([]);
		})
);

it.live('a failed read is left to Fuselage', () =>
	Effect.gen(function* () {
		const t = yield* workspace({
			source: () => Effect.fail(new FacilityFailure({ kind: 'invalid', message: 'Login failed.' }))
		});
		yield* Effect.ignore(t.pull('products'));
		yield* t.run_due();
		expect(yield* notices(t)).toEqual([]);
	})
);
