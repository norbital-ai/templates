import { Effect } from 'effect';
import { expect, it } from '@effect/vitest';
import { confirm, workspace } from './kit.js';
import { kingdeeDraft, kingdeeFixture } from './kingdee-fixture.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

it.live(
	'a draft remains local until it is confirmed, and archiving does not drop its queued submission',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const t = yield* workspace({ source: fixture.request });
			const as = yield* t.as(t.admin);
			const own = yield* kingdeeDraft(t, fixture);
			yield* t.deliver();
			expect(fixture.submissions.size).toBe(0);
			yield* confirm(t, own.order);
			expect(fixture.submissions.size).toBe(0);
			committed(
				yield* as.act({
					'orders.update': [
						{ target: yield* t.target('orders', own.order), set: { archived: true } }
					]
				})
			).of('orders');
			yield* t.deliver();
			expect(fixture.submissions.size).toBe(1);
		})
);
