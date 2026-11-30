import { expect, layer } from '@effect/vitest';
import { input_schema, type PlainTime } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';

const PortalOpenings = Schema.Struct({
	openings: Schema.Struct({
		rows: Schema.Array(Schema.Struct({ day: Schema.String, starts: Schema.Array(Schema.String) }))
	})
});
const TimeInput = input_schema({ kind: 'time' });
const time = (value: string) =>
	Schema.decodeUnknownSync(
		Schema.declare<PlainTime>((decoded): decoded is PlainTime =>
			Schema.is(Schema.toType(TimeInput))(decoded)
		)
	)(Schema.decodeUnknownSync(TimeInput)(value));

layer(
	TestWorkspace.layer({ root: `${process.cwd()}/`, seed: 'none', now: '2026-09-29T08:00:00.000Z' }),
	{ excludeTestServices: true }
)('portal opening deadlines', (it) => {
	it.effect('publishes after writes, expires elapsed starts and advances the booking horizon', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const result = yield* admin.act({
				'providers.create': [
					{
						name: 'Morning Provider',
						phone: '+15550100255',
						status: 'active',
						skills: ['maintenance'],
						work_days: ['tue', 'wed'],
						day_start: time('08:15'),
						day_end: time('09:15')
					}
				],
				'services.create': [
					{ name: 'Inspection', skill: 'maintenance', duration_minutes: 15, price: '20.00' }
				]
			});
			expect(result.kind).toBe('committed');
			expect((yield* t.run_due()).failed).toEqual([]);
			const visitor = yield* t.visitor('portal');
			const openings = () =>
				visitor
					.query({ openings: { output: 'portal', order_by: { day: 'asc' }, limit: 20 } })
					.pipe(Effect.flatMap(Schema.decodeUnknownEffect(PortalOpenings)));
			const { openings: initial } = yield* openings();
			expect(initial.rows.at(0)).toEqual({
				day: '2026-09-29',
				starts: ['2026-09-29T08:15:00.000Z', '2026-09-29T08:45:00.000Z']
			});
			expect(initial.rows.at(-1)?.day).toBe('2026-10-12');

			t.clock.advance('15min');
			expect((yield* t.run_due()).failed).toEqual([]);
			const { openings: expired } = yield* openings();
			expect(expired.rows.at(0)).toEqual({
				day: '2026-09-29',
				starts: ['2026-09-29T08:45:00.000Z']
			});
			expect(expired.rows.slice(1)).toEqual(initial.rows.slice(1));

			t.clock.set('2026-09-30T00:00:00.000Z');
			expect((yield* t.run_due()).failed).toEqual([]);
			const { openings: rolled } = yield* openings();
			expect(rolled.rows.at(0)?.day).toBe('2026-09-30');
			expect(rolled.rows.at(-1)?.day).toBe('2026-10-13');
		})
	);
});
