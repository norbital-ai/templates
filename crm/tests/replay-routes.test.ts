import { expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import { personalAccount } from './personal-fixture.js';
import {
	member,
	nativeId,
	pageOf,
	recordOf,
	required,
	targetOf,
	wireAct,
	workspace
} from './workspace.js';

it.live(
	'a new PIC re-queues the ignored messages from its handles, and an unrelated connection edit re-queues none',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const admin = yield* t.as(t.admin);
			const sales = yield* member(t, ['sales', 'crm']);
			const phone = yield* personalAccount(t, sales, 'personal_whatsapp');
			for (const [id, digits] of [
				['from-new-pic', '6581234577'],
				['from-stranger', '6589999977']
			] as const)
				yield* t.receive(phone, {
					id,
					thread: id,
					sent_at: t.clock.now(),
					from: { handle: `${digits}@s.whatsapp.net`, name: 'Sender' },
					text: 'Hello there',
					attachments: []
				});
			// intake files the burst once it settles
			t.clock.advance('2s');
			yield* t.run_due();
			const captured = pageOf(
				yield* admin.query({
					activities: { where: { source_key: { eq: phone } }, order_by: { source_seq: 'asc' } }
				}),
				'activities'
			).rows;
			expect(captured).toHaveLength(2);
			const pic = nativeId('activities', required(captured[0]).id);
			const stranger = nativeId('activities', required(captured[1]).id);
			// System 1 judged both unrelated while neither sender was a contact
			const ignored = {
				classification: 'ignored' as const,
				classified_by: 'model' as const,
				reason: 'System 1 classified unrelated or personal content.'
			};
			yield* admin.act({
				'activities.update': [
					{ target: yield* targetOf(t, 'activities', pic), set: ignored },
					{ target: yield* targetOf(t, 'activities', stranger), set: ignored }
				]
			});
			const row = (id: typeof pic) =>
				admin
					.query({ activities: { where: { id: { eq: id } }, limit: 1 } })
					.pipe(Effect.map((answer) => pageOf(answer, 'activities').rows[0] ?? null));

			// the sender becomes a PIC: its message is routed again, the stranger's stays ignored
			const customer = yield* admin.act({ 'companies.create': [{ name: 'Replay example' }] });
			if (customer.kind !== 'committed') throw new Error(JSON.stringify(customer));
			yield* admin.act({
				'contacts.create': [
					{
						full_name: 'New PIC',
						phone: '+65 8123 4577',
						company_id: recordOf(customer.records, 'companies', 0).id
					}
				]
			});
			yield* t.run_due();
			expect(yield* row(pic)).not.toMatchObject(ignored);
			expect(yield* row(stranger)).toMatchObject(ignored);

			// renaming the connection leaves its classifier as it was: nothing is reconsidered
			yield* wireAct(t, sales, 'sys_integration.update', [
				{ target: yield* targetOf(t, 'sys_integration', phone), set: { name: 'Renamed number' } }
			]);
			yield* t.run_due();
			expect(yield* row(stranger)).toMatchObject(ignored);
		}).pipe(Effect.scoped)
);
