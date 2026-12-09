// The report pages show a failed read where the report would stand. That holds only while every read a report makes
// fails it: a read swallowed would show its records as absent, a customer as owing nothing.
import { Effect, Schema } from 'effect';
import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { workspace } from './kit.js';
import {
	readAgingAt,
	readCreditSnapshots,
	readPayablesAgingAt,
	readPurchaseListingAt,
	readSalesAnalysis,
	type ReportReader
} from '../src/lib/reports.js';

class ReadRefused extends Schema.TaggedError<ReadRefused>()('ReadRefused', {
	root: Schema.String
}) {}

const on = PlainDate.make('2026-10-31');
const range = { from: PlainDate.make('2026-10-01'), to: on };
/** Each report as its page reads it. */
const reports: readonly {
	readonly name: string;
	readonly read: <E>(reader: ReportReader<E>) => Effect.Effect<unknown, unknown>;
}[] = [
	{ name: 'credit', read: (reader) => readCreditSnapshots(reader) },
	{ name: 'receivables aging', read: (reader) => readAgingAt(reader, on, true) },
	{ name: 'payables aging', read: (reader) => readPayablesAgingAt(reader, on, true) },
	{
		name: 'sales analysis',
		read: (reader) =>
			readSalesAnalysis(reader, { ...range, basis: 'delivery' }, false, {
				collection: true,
				purchases: false
			})
	},
	{
		name: 'purchase listing',
		read: (reader) =>
			readPurchaseListingAt(reader, range, { sourcePurchaseOrders: true, localOrders: true })
	}
];
const watched = <E>(base: ReportReader<E>, roots: Set<string>): ReportReader<E> => ({
	query: (request) => {
		for (const root of Object.keys(request)) roots.add(root);
		return base.query(request);
	}
});
const refusing = <E>(base: ReportReader<E>, root: string): ReportReader<E | ReadRefused> => ({
	query: (request) =>
		Object.hasOwn(request, root) ? Effect.fail(new ReadRefused({ root })) : base.query(request)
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
