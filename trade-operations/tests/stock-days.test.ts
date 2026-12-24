import { createHash } from 'node:crypto';
import { PlainDate, type Json } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal, Effect } from 'effect';
import { restatedDays } from '../src/integration/kingdee/stock-days.js';
import { knownThrough } from '../src/lib/past-orders.js';
import { firstOfMonth } from '../src/lib/period.js';
import { closingOn, leftBy } from '../src/lib/projection.js';
import { formatQty } from '../src/lib/quantities.js';
import {
	daysAheadRead,
	pastDaysRead,
	stockAvailabilityRead,
	stockProjection
} from '../src/lib/stock-availability.js';
import { businessRows } from './business-source.js';
import { workspace } from './kit.js';
import { fixtureId } from './test-runtime.js';

const BEGAN = PlainDate.make('2026-01-20');
const dates = new Map<number, PlainDate>();
/** The day `index` days after the books began; before it, a negative one. */
const dateOf = (index: number) => {
	const found = dates.get(index) ?? PlainDate.addDays(BEGAN, index);
	dates.set(index, found);
	return found;
};
const indexOf = (day: PlainDate) => PlainDate.diffDays(day, BEGAN);

/**
 * One pool in Kingdee over `days` days, read as the workspace reads it. Documents come dated back or ahead and some are
 * undone. Kingdee closes a month some time after it ended, at times very late, and at times opens one again; it never
 * takes a document, or the undoing of one, dated in a month that is closed. Each read takes only the rows from the
 * opening of the first month it works out, as the feed does, and each day is checked from the rows of its own month, as
 * a page reads it.
 */
function life(
	seed: number,
	days: number,
	{ readEvery, checkEvery }: { readEvery: number; checkEvery: number }
) {
	let state = seed;
	const whole = (least: number, most: number) => {
		state = (state * 48271) % 2147483647;
		return least + (state % (most - least + 1));
	};
	const start = whole(0, 300);
	/** What the standing documents dated on each day moved, and each of them. */
	const moved = new Map<number, number[]>();
	let now = start;
	/** The table: its rows by month, then by day. */
	const table = new Map<string, Map<string, string>>();
	let opens = firstOfMonth(BEGAN);
	/** How long after a month ended Kingdee closes it: in time, or one time in four very late. */
	const closesAfter = () => (whole(0, 3) === 0 ? whole(60, 170) : whole(1, 45));
	let lag = closesAfter();
	const tally = { reads: 0, checked: 0, rows: 0, taken: 0, reopened: 0, late: 0 };
	const wrong: string[] = [];
	const said = (day: PlainDate) => {
		const rows = [...(table.get(day.slice(0, 7)) ?? [])].map(([on, closing_on_hand]) => ({
			region_key: 'one',
			on_date: PlainDate.unsafe(on),
			closing_on_hand,
			unit: 'kg'
		}));
		const found = closingOn(rows, day, { unit: 'kg', known_through: day });
		return found && Number(BigDecimal.format(found));
	};
	/** What Kingdee's books say of the end of each day up to `last`. */
	const books = (last: number) => {
		const least = Math.min(0, ...moved.keys());
		let sum = start;
		const by = new Map<number, number>();
		for (let day = least; day <= last; day += 1) {
			for (const quantity of moved.get(day) ?? []) sum += quantity;
			by.set(day, sum);
		}
		return (day: number) => by.get(day) ?? start;
	};
	for (let today = 1; today <= days; today += 1) {
		const day = dateOf(today);
		// the month after the open one began `lag` days ago: Kingdee closes it; now and then it opens one again
		const next = firstOfMonth(opens, 1);
		if (indexOf(next) + lag <= today) {
			opens = next;
			lag = closesAfter();
		} else if (whole(0, 120) === 0 && opens > firstOfMonth(BEGAN)) {
			opens = firstOfMonth(opens, -1);
			tally.reopened += 1;
		}
		const open = Math.max(indexOf(opens), today - 45);
		for (let n = whole(0, 2); n > 0; n -= 1) {
			const dated = whole(open, today + 3);
			const quantity = whole(-60, 60);
			moved.set(dated, [...(moved.get(dated) ?? []), quantity]);
			now += quantity;
		}
		// a document of the open months is undone and deleted
		if (whole(0, 5) === 0) {
			const dated = whole(open, today);
			const quantity = moved.get(dated)?.pop();
			if (quantity !== undefined) now -= quantity;
		}
		// the link is down on some days, and on others it is read more than once; the last day is read
		const reads =
			today === days ? 1 : readEvery === 1 ? whole(0, 2) : whole(1, readEvery) === 1 ? 1 : 0;
		for (let read = 0; read < reads; read += 1) {
			const back = dateOf(today - 92);
			const first = opens < back ? opens : back;
			if (first < back) tally.late += 1;
			const from = firstOfMonth(first).slice(0, 7);
			const written = new Map(
				[...table].flatMap(([month, rows]) => (month >= from ? [...rows] : []))
			);
			tally.taken = Math.max(tally.taken, written.size);
			const moves: { on: PlainDate; quantity: BigDecimal.BigDecimal }[] = [];
			for (let dated = indexOf(first); dated <= today + 3; dated += 1)
				for (const quantity of moved.get(dated) ?? [])
					moves.push({ on: dateOf(dated), quantity: BigDecimal.fromNumberUnsafe(quantity) });
			for (const row of restatedDays(
				{ now: BigDecimal.fromNumberUnsafe(now), moves, written },
				first,
				day
			)) {
				const month = table.get(row.on_date.slice(0, 7)) ?? new Map<string, string>();
				// only what differs is written
				if (month.get(row.on_date) === row.closing_on_hand) wrong.push(`${row.on_date} again`);
				table.set(row.on_date.slice(0, 7), month.set(row.on_date, row.closing_on_hand));
				tally.rows += 1;
			}
			tally.reads += 1;
			if (tally.reads % checkEvery !== 0) continue;
			const truth = books(today);
			for (let past = indexOf(first); past < today; past += 1) {
				if (said(dateOf(past)) !== truth(past))
					wrong.push(
						`read on ${day}: ${dateOf(past)} says ${said(dateOf(past))}, not ${truth(past)}`
					);
				tally.checked += 1;
			}
		}
	}
	// every day there ever was, the closed ones too
	const truth = books(days);
	for (let past = indexOf(firstOfMonth(BEGAN)); past < days; past += 1) {
		if (said(dateOf(past)) !== truth(past))
			wrong.push(`at the end: ${dateOf(past)} says ${said(dateOf(past))}, not ${truth(past)}`);
		tally.checked += 1;
	}
	expect(wrong.slice(0, 5), `seed ${seed}`).toEqual([]);
	return { ...tally, kept: [...table.values()].reduce((sum, rows) => sum + rows.size, 0) };
}

test('every past day says what the books say of it, whatever was dated back, dated ahead, undone or opened again since', () => {
	const tally = { reads: 0, checked: 0, reopened: 0, late: 0 };
	for (let seed = 1; seed <= 6; seed += 1) {
		const lived = life(20261224 + seed, 240, { readEvery: 1, checkEvery: 1 });
		tally.reads += lived.reads;
		tally.checked += lived.checked;
		tally.reopened += lived.reopened;
		tally.late += lived.late;
	}
	expect(tally.reads).toBeGreaterThan(1_200);
	expect(tally.checked).toBeGreaterThan(120_000);
	// months were opened again, and months were left open past the days a read always works out
	expect(tally.reopened).toBeGreaterThan(4);
	expect(tally.late).toBeGreaterThan(150);
});

test('after twenty years every day still says what the books say, and a read takes the open months alone', () => {
	const lived = life(7, 20 * 365, { readEvery: 4, checkEvery: 25 });
	expect(lived.reads).toBeGreaterThan(1_500);
	expect(lived.checked).toBeGreaterThan(2 * 20 * 365);
	expect(lived.reopened).toBeGreaterThan(40);
	expect(lived.late).toBeGreaterThan(400);
	// the table grew with the years; what a read takes did not
	expect(lived.kept).toBeGreaterThan(4_000);
	expect(lived.taken).toBeLessThan(200);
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
			/** The day Kingdee's open stock month began. */
			let opens: string | null = '2026-10-01';
			const asked: { readonly prior: Json; readonly sent: boolean }[] = [];
			const t = yield* workspace({
				now: '2026-10-09T16:05:00Z',
				source: (op) => {
					if (op.op !== 'call') throw new Error('Expected a procedure call');
					const payload = JSON.stringify({
						...(opens ? { opens } : {}),
						entries: entries.map(({ product, warehouse, quantity, on, other }) => ({
							product_code: product,
							warehouse_code: warehouse,
							unit: 'kg',
							quantity: Number(quantity).toFixed(3),
							...(on ? { moved_on: on } : {}),
							...(other ? { other_type: other } : {})
						}))
					});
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
					unit: 'kg'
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
			// on the 9th. The first day worked out has a row, and so has the day each month opens, wherever goods are held:
			// the north held none until the 9th, and has neither
			const moved = [
				at('71', 40, '2026-10-05'),
				at('72', -30, '2026-10-08'),
				at('71', -10, '2026-10-09'),
				at('73', 10, '2026-10-09')
			];
			entries = [at('71', 50), at('72', 10), at('73', 10), ...moved];
			yield* closing;
			const north = ['NORTH 2026-10-09 10'];
			const opened = (held: number) =>
				['07-10', '08-01', '09-01', '10-01'].map((on) => `EAST 2026-${on} ${held}`);
			expect(yield* history).toEqual([
				...opened(60),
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
				...opened(60),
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
				[eleventh, PlainDate.addDays(eleventh, 1), PlainDate.addDays(eleventh, 30)].map((day) => {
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
				...opened(60),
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
					.map((row) => `${row.on_date} ${Number(row.closing_on_hand)}`)
					.sort();
			});
			expect(yield* of502).toEqual([]);
			yield* businessRows(t, 'products', [
				{
					...masters,
					external_code: '502',
					source_number: 'H-502',
					name: 'Resin I',
					unit: 'kg'
				}
			]);
			yield* closing;
			expect(asked.at(-1)).toEqual({ prior: '', sent: true });
			expect(yield* of502).toEqual([
				'2026-07-13 20',
				'2026-08-01 20',
				'2026-09-01 20',
				'2026-10-01 20'
			]);

			// Kingdee still has June open, and a delivery of 4 dated 20 June is audited now: further back than the days a
			// read always works out. Every day from the 1st of June on is worked out, and from the 20th each ends 4 lower
			opens = '2026-06-01';
			entries = [at('71', 46), ...both.slice(1), at('71', -4, '2026-06-20')];
			yield* closing;
			const { products } = yield* admin.query({
				products: { where: { external_code: { eq: '501' } }, fields: ['external_code'] }
			});
			const resinH = products.rows[0]?.id;
			if (!resinH) throw new Error('Expected the product');
			const { stock_balance_history: kept } = yield* admin.query({
				stock_balance_history: {
					where: { product: { eq: resinH }, region_key: { eq: 'group:EAST' } },
					fields: ['on_date', 'closing_on_hand'],
					order_by: [{ on_date: 'asc' }]
				}
			});
			expect(kept.rows.map((row) => `EAST ${row.on_date} ${Number(row.closing_on_hand)}`)).toEqual([
				'EAST 2026-06-01 60',
				'EAST 2026-06-20 56',
				'EAST 2026-07-01 56',
				...opened(56),
				'EAST 2026-10-05 96',
				'EAST 2026-10-06 96',
				'EAST 2026-10-08 66',
				'EAST 2026-10-09 56',
				'EAST 2026-10-11 56',
				'EAST 2026-10-12 49'
			]);
			// a page that shows September reads September's rows and no older one, and is told the same
			const september = yield* admin.query(
				pastDaysRead(PlainDate.make('2026-09-15'), PlainDate.make('2026-10-01'))
			);
			const read = september.stock_balance_history.rows;
			expect(read.map((row) => row.on_date).sort()).toEqual(['2026-09-01', '2026-09-01']);
			const held = closingOn(
				read.filter((row) => row.product === resinH),
				PlainDate.make('2026-09-20'),
				{ unit: 'kg', known_through: PlainDate.make('2026-10-12') }
			);
			expect(held && formatQty(held)).toBe('56');

			// Kingdee names no open month: nothing can be called final, so nothing is written
			const named = yield* history;
			opens = null;
			expect((yield* Effect.exit(closing))._tag).toBe('Failure');
			expect(yield* history).toEqual(named);
			opens = '2026-06-01';

			// nothing is said out of a document type whose direction nobody has verified
			const before = yield* history;
			entries = [at('71', 53), { ...at('71', 3, '2026-10-11'), other: 40 }];
			expect((yield* Effect.exit(closing))._tag).toBe('Failure');
			expect(yield* history).toEqual(before);
		})
);
