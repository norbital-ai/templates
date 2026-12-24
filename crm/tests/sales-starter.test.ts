/**
 * Filing a message is sales' work, and the run asks who started it: a member who sells, an administrator, or an envoy's
 * direct message from a member who sells. An envoy in a group speaks for nobody. A run nobody started is not asked: the
 * notes the transcription queues are written without it (`meetings.test.ts`).
 */
import { expect, it } from '@effect/vitest';
import { committed, TestWorkspace, type Caller } from '@norbital-ai/fuselage-cli/test';
import { Context, Effect, Layer, Schema } from 'effect';
import { member, nativeId } from './workspace.js';

// `seed/test`: a customer and its open job
const single = nativeId('companies', '019b76da-afd0-7000-8a8f-a44b6ff1a5be');
const portal = nativeId('projects', '019b76da-dac8-7000-a069-14bd3781606e');

it.effect('activities_file files only for a start whose member sells', () =>
	Effect.gen(function* () {
		const t = Context.get(
			yield* Layer.build(TestWorkspace.layer({ root: `${process.cwd()}/` })),
			TestWorkspace
		);
		const admin = yield* t.as(t.admin);
		const seller = yield* member(t, ['sales', 'crm']);
		const other = yield* member(t, []);
		if (seller.actor.kind !== 'member' || other.actor.kind !== 'member')
			throw new Error('The fixture members are members.');
		// the desk's own policies let it start the run; whom it speaks for is the sender's member, on a direct message alone
		const desk = { kind: 'envoy' as const, envoy: 'desk', instance: 'wa', sender: '+6590000001' };
		const envoy = (speaksFor: typeof seller.actor, how: 'direct' | 'group') =>
			t.as({
				actor: {
					...desk,
					member: speaksFor.id,
					...(how === 'direct' ? { linked: speaksFor } : {})
				},
				policies: ['sales', 'crm'],
				admin: false
			});
		let seq = 950;
		/** Whether `who` files a fresh unfiled message under the customer. An envoy hears no reason, so the row tells. */
		const files = Effect.fnUntraced(function* (who: Caller) {
			const message = committed(
				yield* admin.act({
					'activities.create': [
						{
							kind: 'message',
							classification: 'review',
							subject: 'Unfiled note',
							handle: '6599990001@s.whatsapp.net',
							detail: 'Which job is this for?',
							source_seq: ++seq
						}
					]
				})
			).of('activities').id;
			yield* Effect.ignore(
				who.run(
					'activities_file',
					{ activities: [message], company: single, project: portal },
					Schema.Unknown
				)
			);
			const { activities } = yield* admin.query({
				activities: { where: { id: { eq: message } }, fields: ['company'] }
			});
			return activities.rows[0]?.company === single;
		});
		expect(yield* files(yield* t.as(seller))).toBe(true);
		expect(yield* files(admin)).toBe(true);
		expect(yield* files(yield* envoy(seller.actor, 'direct'))).toBe(true);
		expect(yield* files(yield* envoy(other.actor, 'direct'))).toBe(false);
		expect(yield* files(yield* envoy(seller.actor, 'group'))).toBe(false);
	}).pipe(Effect.scoped)
);
