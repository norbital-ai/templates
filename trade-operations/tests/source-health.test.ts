import { Effect, Schema } from 'effect';
import { expect, it } from '@effect/vitest';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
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
			const t = yield* workspace();
			const admin = t.admin.actor;
			if (admin.kind !== 'member') throw new Error('A workspace administrator is required');
			t.member([], { teams: ['configurators'], email: 'configuration@test.example' });
			const ledger = fixtureId('sys_integration', 'kingdee');
			/** The ledger's status as Fuselage writes it after a read, and the update that carries it. */
			const reports = Effect.fnUntraced(function* (status: string, name: string, morning: string) {
				yield* t.db.write({
					text: 'UPDATE sys_integration SET status = $1::jsonb WHERE id = $2',
					params: [status, ledger]
				});
				yield* (yield* t.as(t.admin)).act({
					'sys_integration.update': [{ target: { id: ledger }, set: { name } }]
				});
				t.clock.set(`2026-10-${morning}T00:00:30Z`);
				yield* t.run_due();
			});
			yield* reports(
				'{"state":"connected","health":{"state":"attention","code":"windowLag"},"failing":{}}',
				'Head office',
				'11'
			);
			const told = [
				{
					member: admin.id,
					title: 'Head office needs attention',
					body: 'An accounting source window is taking longer than the configured limit.'
				}
			];
			expect(yield* notices(t)).toEqual(told);

			// Fuselage tells administrators of a failed read and a failed connection itself
			const failing = '"failing":{"products.sync.kingdee":"2026-10-10T00:00:00Z"}';
			yield* reports(
				`{"state":"connected","health":{"state":"attention","message":"Login failed."},${failing}}`,
				'Branch A',
				'12'
			);
			yield* reports('{"state":"error","error":"SQL TCP refused"}', 'Branch B', '13');
			expect(yield* notices(t)).toEqual(told);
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
