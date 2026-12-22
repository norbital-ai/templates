import { createHash } from 'node:crypto';
import { PlainDate, type Json } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal, Effect } from 'effect';
import { restatedDays } from '../src/integration/kingdee/stock-days.js';
import { knownThrough } from '../src/lib/past-orders.js';
import { closingOn, leftBy } from '../src/lib/projection.js';
import { addDays, formatQty } from '../src/lib/quantities.js';
import {
	daysAheadRead,
	stockAvailabilityRead,
	stockProjection
} from '../src/lib/stock-availability.js';
import { businessRows } from './business-source.js';
import { workspace } from './kit.js';
import { fixtureId } from './test-runtime.js';

const START = PlainDate.make('2026-10-01');
/** A stock document as Kingdee lives it: audited on one day, dated any other, and perhaps undone or deleted later. */
type Document = {
	readonly audited: number;
	readonly dated: number;
	readonly quantity: number;
	readonly undone: number | null;
};
/** What Kingdee's books say on `today` of the end of a day: its audited documents, by the date written on them. */
const books = (start: number, documents: readonly Document[], today: number, day: number) =>
	documents.reduce(
		(sum, { audited, dated, quantity, undone }) =>
			audited <= today && (undone === null || undone > today) && dated <= day
				? sum + quantity
				: sum,
		start
	);

test('every past day says what the books say of it, whatever was dated back, dated ahead or undone since', () => {
	let state = 20261220;
	const whole = (least: number, most: number) => {
		state = (state * 48271) % 2147483647;
		return least + (state % (most - least + 1));
	};
	const tally = { right: 0, changed: 0 };
	for (let round = 0; round < 400; round += 1) {
		const start = whole(0, 200);
		const written = new Map<string, string>();
		const documents: Document[] = [];
		for (let today = 1; today <= 14; today += 1) {
			for (let n = whole(0, 2); n > 0; n -= 1)
				documents.push({
					audited: today,
					dated: Math.max(0, today + whole(-6, 2)),
					quantity: whole(-60, 60),
					undone: whole(0, 5) === 0 ? today + whole(0, 4) : null
				});
			// the link is down on some days, and on others it is read more than once
			for (let reads = whole(0, 2); reads > 0; reads -= 1) {
				const there = documents.filter(({ undone }) => undone === null || undone > today);
				const rows = restatedDays(
					{
						now: BigDecimal.fromNumberUnsafe(books(start, documents, today, Infinity)),
						moves: there.map(({ dated, quantity }) => ({
							on: addDays(START, dated),
							quantity: BigDecimal.fromNumberUnsafe(quantity)
						})),
						written
					},
					START,
					addDays(START, today)
				);
				for (const row of rows) {
					expect(written.get(row.on_date)).not.toBe(row.closing_on_hand);
					if (written.has(row.on_date)) tally.changed += 1;
					written.set(row.on_date, row.closing_on_hand);
				}
				// as a page reads it
				const history = [...written].map(([on, closing_on_hand]) => ({
					region_key: 'one',
					on_date: PlainDate.unsafe(on),
					closing_on_hand,
					unit: 'kg'
				}));
				const known = { unit: 'kg', known_through: addDays(START, today - 1) };
				for (let day = 0; day < today; day += 1) {
					const said = closingOn(history, addDays(START, day), known);
					expect(said && Number(BigDecimal.format(said)), `round ${round}, day ${day}`).toBe(
						books(start, documents, today, day)
					);
					tally.right += 1;
				}
				expect(closingOn(history, addDays(START, today), known)).toBeNull();
			}
		}
	}
	expect(tally.right).toBeGreaterThan(30_000);
	expect(tally.changed).toBeGreaterThan(2_000);
});

test('a read knows the day before the one it began on', () => {
	const known = (at: string) => knownThrough(at, 'Asia/Shanghai');
	expect(known('2026-10-09T17:00:00Z')).toBe('2026-10-09');
	expect(known('2026-10-10T15:59:00Z')).toBe('2026-10-09');
	// it ended just after midnight, and may have begun before it
	expect(known('2026-10-10T16:04:00Z')).toBe('2026-10-09');
	expect(knownThrough(null, 'Asia/Shanghai')).toBeNull();
});

const ACCOUNT = '11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222';
const LEDGER = fixtureId('sys_integration', 'kingdee');
type Entry = { product: string; warehouse: string; quantity: string; on?: string; other?: number };

test.live(
	'a past day is corrected when a document dated back arrives, and nothing else is written',
	() =>
		Effect.gen(function* () {
			let entries: readonly Entry[] = [];
			const asked: { readonly prior: Json; readonly sent: boolean }[] = [];
			const t = yield* workspace({
				now: '2026-10-09T16:05:00Z',
				source: (op) => {
					if (op.op !== 'call') throw new Error('Expected a procedure call');
					const payload = JSON.stringify(
						entries.map(({ product, warehouse, quantity, on, other }) => ({
							product_code: product,
							warehouse_code: warehouse,
							unit: 'kg',
							quantity: Number(quantity).toFixed(3),
							...(on ? { moved_on: on } : {}),
							...(other ? { other_type: other } : {})
						}))
					);
					const fingerprint = createHash('sha256').update(payload).digest('hex').toUpperCase();
					const prior = op.arguments['prior'] ?? null;
					asked.push({ prior, sent: prior !== fingerprint });
					return Effect.succeed({
						rows: [
							{
								fingerprint,
								oversized: false,
								entries: prior === fingerprint ? null : payload,
								observed_at: '2026-10-09T16:05:00.0000000Z'
							}
						]
					});
				}
			});
			const closing = t.syncs.read('stock_balance_history.sync.days', { instance: 'kingdee' });
			const admin = yield* t.as(t.admin);
			yield* t.db.write({
				text: `UPDATE sys_integration SET configuration = configuration || jsonb_build_object('stockAvailabilityAccount', $1::text) WHERE id = $2`,
				params: [ACCOUNT, LEDGER]
			});
			const masters = { active: true, source_updated_at: '2026-10-01T00:00:00Z' };
			yield* businessRows(t, 'warehouses', [
				{
					...masters,
					external_code: '71',
					source_number: 'E1',
					name: 'East 1',
					group_code: 'EAST'
				},
				{
					...masters,
					external_code: '72',
					source_number: 'E2',
					name: 'East 2',
					group_code: 'EAST'
				},
				{
					...masters,
					external_code: '73',
					source_number: 'N1',
					name: 'North 1',
					group_code: 'NORTH'
				}
			]);
			yield* businessRows(t, 'products', [
				{
					...masters,
					external_code: '501',
					source_number: 'H-501',
					name: 'Resin H',
					unit: 'kg',
					currency: 'SGD'
				}
			]);
			const history = Effect.gen(function* () {
				const { stock_balance_history } = yield* admin.query({
					stock_balance_history: {
						fields: ['region_key', 'on_date', 'closing_on_hand'],
						order_by: [{ region_key: 'asc' }, { on_date: 'asc' }]
					}
				});
				return stock_balance_history.rows.map(
					(row) =>
						`${row.region_key.replace('group:', '')} ${row.on_date} ${Number(row.closing_on_hand)}`
				);
			});
			const at = (warehouse: string, quantity: number, on?: string): Entry => ({
				product: '501',
				warehouse,
				quantity: String(quantity),
				...(on ? { on } : {})
			});

			const east = Effect.map(history, (rows) => rows.filter((row) => row.startsWith('EAST')));

			// five past midnight on the 10th: 60 in the east, after 40 came in on the 5th, 30 left on the 8th and 10 moved north
			// on the 9th
			const moved = [
				at('71', 40, '2026-10-05'),
				at('72', -30, '2026-10-08'),
				at('71', -10, '2026-10-09'),
				at('73', 10, '2026-10-09')
			];
			entries = [at('71', 50), at('72', 10), at('73', 10), ...moved];
			yield* closing;
			const north = ['NORTH 2026-07-10 0', 'NORTH 2026-10-09 10'];
			expect(yield* history).toEqual([
				'EAST 2026-07-10 60',
				'EAST 2026-10-05 100',
				'EAST 2026-10-08 70',
				'EAST 2026-10-09 60',
				...north
			]);

			// nothing changed in Kingdee: nothing is sent
			yield* closing;
			expect(asked.map(({ sent }) => sent)).toEqual([true, false]);

			// that afternoon a delivery of 5 is audited, dated the 6th: every day from the 6th on ends 5 lower, none before it
			t.clock.set('2026-10-10T06:00:00Z');
			const back = at('71', -5, '2026-10-06');
			entries = [at('71', 45), at('72', 10), at('73', 10), ...moved, back];
			yield* closing;
			const corrected = [
				'EAST 2026-07-10 60',
				'EAST 2026-10-05 100',
				'EAST 2026-10-06 95',
				'EAST 2026-10-08 65',
				'EAST 2026-10-09 55'
			];
			expect(yield* history).toEqual([...corrected, ...north]);

			// one dated the 12th is audited on the 11th: the stock is lower at once, and the 11th and the days before it are not
			t.clock.set('2026-10-10T16:05:00Z');
			const ahead = at('72', -7, '2026-10-12');
			entries = [at('71', 45), at('72', 3), at('73', 10), ...moved, back, ahead];
			yield* closing;
			const until = [...corrected, 'EAST 2026-10-11 55', 'EAST 2026-10-12 48'];
			expect(yield* history).toEqual([...until, ...north]);

			// a page that day: 65 on the 11th, and 58 from the 12th on, though Kingdee holds 58 already
			yield* businessRows(
				t,
				'stock_snapshots',
				(
					[
						['71', '45'],
						['72', '3'],
						['73', '10']
					] as const
				).map(([warehouse_code, on_hand]) => ({
					external_code: `lot-${warehouse_code}`,
					product_code: '501',
					warehouse_code,
					lot_number: 'LOT-1',
					unit: 'kg',
					on_hand,
					as_of: t.clock.now()
				}))
			);
			const eleventh = PlainDate.make('2026-10-11');
			const answer = yield* admin.query({
				...stockAvailabilityRead,
				...daysAheadRead(eleventh)
			});
			const resin = stockProjection(answer, { today: eleventh }).products.find(
				({ code }) => code === 'H-501'
			);
			expect(resin?.stock).toBe('58');
			expect(
				[eleventh, addDays(eleventh, 1), addDays(eleventh, 30)].map((day) => {
					const left = resin && leftBy(resin.projection, day);
					return left && formatQty(left);
				})
			).toEqual(['65', '58', '58']);

			// the 12th has passed, and Kingdee holds just what it held: the day is read in full all the same
			t.clock.set('2026-10-12T16:05:00Z');
			yield* closing;
			expect(asked.at(-1)).toEqual({ prior: '', sent: true });
			expect(yield* east).toEqual(until);

			// the audit of the delivery of the 6th is undone, and it is deleted: the days go back to what they were
			entries = [at('71', 50), at('72', 3), at('73', 10), ...moved, ahead];
			yield* closing;
			expect(yield* east).toEqual([
				'EAST 2026-07-10 60',
				'EAST 2026-10-05 100',
				'EAST 2026-10-06 100',
				'EAST 2026-10-08 70',
				'EAST 2026-10-09 60',
				'EAST 2026-10-11 60',
				'EAST 2026-10-12 53'
			]);

			// goods of a product that is not here yet show on no day; once it comes they do, though Kingdee holds just what it held
			const both = [...entries, { ...at('71', 20), product: '502' }];
			entries = both;
			yield* closing;
			yield* closing;
			expect(asked.at(-1)?.sent).toBe(false);
			const of502 = Effect.gen(function* () {
				const { products, stock_balance_history } = yield* admin.query({
					products: { where: { external_code: { eq: '502' } }, fields: ['external_code'] },
					stock_balance_history: { fields: ['product', 'on_date', 'closing_on_hand'] }
				});
				return stock_balance_history.rows
					.filter((row) => products.rows.some(({ id }) => id === row.product))
					.map((row) => `${row.on_date} ${Number(row.closing_on_hand)}`);
			});
			expect(yield* of502).toEqual([]);
			yield* businessRows(t, 'products', [
				{
					...masters,
					external_code: '502',
					source_number: 'H-502',
					name: 'Resin I',
					unit: 'kg',
					currency: 'SGD'
				}
			]);
			yield* closing;
			expect(asked.at(-1)).toEqual({ prior: '', sent: true });
			expect(yield* of502).toEqual(['2026-07-13 20']);

			// nothing is said out of a document type whose direction nobody has verified
			const before = yield* history;
			entries = [at('71', 53), { ...at('71', 3, '2026-10-11'), other: 40 }];
			expect((yield* Effect.exit(closing))._tag).toBe('Failure');
			expect(yield* history).toEqual(before);
		})
);
