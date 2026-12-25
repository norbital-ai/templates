// The report pages show a failed read where the report would stand. That holds only while every read a report makes
// fails it: a read swallowed would show its records as absent, a customer as owing nothing.
import { Effect, Schema } from 'effect';
import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { workspace } from './kit.js';
import type { Reader } from '../src/lib/reads.js';
import { readOrderLines } from '../src/lib/reports/orders.js';
import { readPurchaseOrderLines } from '../src/lib/reports/purchases.js';
import { tradeBases, tradeGroups } from '../src/lib/reports/trade.js';

class ReadRefused extends Schema.TaggedError<ReadRefused>()('ReadRefused', {
	root: Schema.String
}) {}

const on = PlainDate.make('2026-10-31');
const range = { from: PlainDate.make('2026-10-01'), to: on };
/** Each report as its page reads it. */
const reports: readonly {
	readonly name: string;
	readonly read: <E>(reader: Reader<E>) => Effect.Effect<unknown, unknown>;
}[] = [
	{ name: 'sales order listing', read: (reader) => readOrderLines(reader, 'sales', range) },
	{
		name: 'purchase order listing',
		read: (reader) => readPurchaseOrderLines(reader, range, { orders: true })
	},
	...(['sales', 'purchasing'] as const).flatMap((direction) =>
		tradeBases.map((basis) => ({
			name: `${direction} by ${basis}`,
			read: <E>(reader: Reader<E>) =>
				tradeGroups(reader, { ...range, direction, basis, parties: null }, 'party').once
		}))
	)
];
const watched = <E>({ query }: Reader<E>, roots: Set<string>): Reader<E> => ({
	query: new Proxy(query, {
		get: (reads, model) => {
			roots.add(String(model));
			return Reflect.get(reads, model);
		}
	})
});
const refusing = <E>({ query }: Reader<E>, root: string): Reader<E> => ({
	query: new Proxy(query, {
		get: (reads, model) =>
			model === root ? () => Effect.fail(new ReadRefused({ root })) : Reflect.get(reads, model)
	})
});

test.live('a report fails with any read it makes, so its page shows why', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const admin = yield* t.as(t.admin);
		for (const { name, read } of reports) {
			const roots = new Set<string>();
			yield* read(watched(admin, roots));
			expect(roots.size, name).toBeGreaterThan(0);
			for (const root of roots)
				expect(yield* Effect.flip(read(refusing(admin, root))), `${name}: ${root}`).toMatchObject({
					_tag: 'ReadRefused',
					root
				});
		}
	})
);
