import { Effect, Schema } from 'effect';
import { PlainDate, id_of } from '@norbital-ai/fuselage';
import { TestWorkspace, expect, it, type Kit } from '@norbital-ai/fuselage-cli/test';

/**
 * The official rates feed through the real engine: each day is asked for until its final rate is read, a keyed rate
 * gives way only to a day the feed publishes, and a correction afterwards stays.
 */
const Asked = Schema.Struct({
	path: Schema.String,
	query: Schema.Struct({ end_of_day: Schema.String })
});
const Rates = Schema.Struct({
	fx_rate: Schema.Struct({
		rows: Schema.Array(
			Schema.Struct({
				id: Schema.String,
				revision: Schema.Number,
				currency: Schema.String,
				rate_date: Schema.String,
				usd_per_unit: Schema.String,
				preliminary: Schema.Boolean
			})
		)
	})
});
const rates = Effect.fnUntraced(function* (t: Kit) {
	const admin = yield* t.as(t.admin);
	const page = yield* admin.query({
		fx_rate: {
			fields: ['revision', 'currency', 'rate_date', 'usd_per_unit', 'preliminary'],
			order_by: [{ currency: 'asc' }, { rate_date: 'asc' }]
		}
	});
	return Schema.decodeUnknownSync(Rates)(page).fx_rate.rows;
});
const shown = (rows: Effect.Success<ReturnType<typeof rates>>) =>
	rows.map((row) => [
		row.currency,
		row.rate_date,
		Number(row.usd_per_unit).toFixed(6),
		row.preliminary
	]);
const created = (records: readonly { readonly id: string }[]) => {
	const row = records[0];
	if (row === undefined) throw new Error('Expected a created row.');
	return row.id;
};

it.layer(
	TestWorkspace.layer({
		root: new URL('..', import.meta.url).pathname,
		// Tuesday, 16:00 in Singapore: today's rates are out
		now: '2026-03-10T08:00:00.000Z'
	})
)('official rates', (it) => {
	it.effect('reads each day until it is final, over keyed rates only where it publishes', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const treasury = yield* t.as(t.member(['treasury'], { teams: ['treasury'] }));
			const mas = Schema.decodeUnknownSync(id_of('sys_integration'))(
				created(
					(yield* admin.act({
						'sys_integration.create': [{ integration: 'mas_rates', name: 'MAS' }]
					})).records
				)
			);
			const keyed = created(
				(yield* treasury.act({
					'fx_rate.create': [
						{
							currency: 'EUR',
							rate_date: PlainDate.unsafe('2026-03-09'),
							usd_per_unit: '1.2'
						}
					]
				})).records
			);
			yield* treasury.act({
				'fx_rate.create': [
					{ currency: 'GBP', rate_date: PlainDate.unsafe('2026-03-03'), usd_per_unit: '1.3' }
				]
			});
			let todayFinal = false;
			let asked: string[] = [];
			const paths = new Set<string>();
			t.fakes.links.answer = (_instance, raw) => {
				const { path, query } = Schema.decodeUnknownSync(Asked)(raw);
				paths.add(path);
				asked.push(query.end_of_day);
				const element =
					query.end_of_day === '2026-03-09'
						? { usd_sgd: '1.30', eur_sgd: '1.43', preliminary: '0' }
						: query.end_of_day === '2026-03-10'
							? {
									usd_sgd: '1.30',
									eur_sgd: '1.45',
									jpy_sgd_100: '0.91',
									preliminary: todayFinal ? '0' : '1'
								}
							: undefined;
				return Effect.succeed({
					status: 200,
					body: { elements: element === undefined ? [] : [element] }
				});
			};
			const read = () => {
				asked = [];
				return t.syncs.read('fx_rate.sync.mas_rates', { instance: mas });
			};

			yield* read();
			expect(asked).toContain('2026-03-09');
			expect(asked).toContain('2026-03-10');
			const first = yield* rates(t);
			expect(shown(first)).toEqual([
				['EUR', '2026-03-09', '1.100000', false],
				['EUR', '2026-03-10', '1.115385', true],
				['GBP', '2026-03-03', '1.300000', false],
				['JPY', '2026-03-10', '0.007000', true],
				['SGD', '2026-03-09', '0.769231', false],
				['SGD', '2026-03-10', '0.769231', true]
			]);
			// the keyed rate for a published day became the official one in place
			expect(first[0]?.id).toBe(keyed);

			// final days are never asked for again; the preliminary one is, and becomes final
			todayFinal = true;
			yield* read();
			expect(asked).not.toContain('2026-03-09');
			expect(asked).toContain('2026-03-10');
			const second = yield* rates(t);
			expect(second.every((row) => !row.preliminary)).toBe(true);

			// Treasury may correct a rate the feed brought; nothing leaves for the feed, and the next read keeps it
			const target = second.find((row) => row.currency === 'EUR' && row.rate_date === '2026-03-10');
			if (target === undefined) throw new Error('Expected the read EUR rate.');
			const corrected = yield* treasury.act({
				'fx_rate.update': [
					{
						target: {
							id: Schema.decodeUnknownSync(id_of('fx_rate'))(target.id),
							revision: target.revision
						},
						set: { usd_per_unit: '1.05' }
					}
				]
			});
			expect(corrected.kind).toBe('committed');
			yield* t.syncs.deliver();
			yield* t.run_due();
			yield* read();
			expect(asked).not.toContain('2026-03-10');
			expect(
				shown(yield* rates(t)).find(([currency, day]) => currency === 'EUR' && day === '2026-03-10')
			).toEqual(['EUR', '2026-03-10', '1.050000', false]);
			// every request was the feed's own: a correction sends none
			expect(paths.size).toBe(1);
		})
	);
});
