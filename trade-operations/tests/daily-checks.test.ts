import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { noticeLink, type Finding } from '../src/lib/daily-checks.js';
import { businessRows } from './business-source.js';
import { CUSTOMER, NET30, PRODUCT, committed, workspace, type T } from './kit.js';
import { fixtureId } from './test-runtime.js';

const WEST = fixtureId('warehouses', '019b76dc-6d20-7000-9891-d6e4d7d9cd57');
const Notice = Schema.Struct({
	id: Schema.String,
	member: Schema.String,
	title: Schema.String,
	body: Schema.NullOr(Schema.String)
});
const staff = (t: T) => {
	const member = (policy: string, team: string, name: string) =>
		t.member([policy], { teams: [team], email: `${name}@test.example` });
	return {
		anna: member('sales', 'sales', 'anna'),
		ben: member('sales', 'sales', 'ben'),
		mia: member('manager', 'commercial_managers', 'mia'),
		leo: member('logistics', 'logistics', 'leo'),
		pat: member('procurement', 'procurement', 'pat'),
		fay: member('finance', 'finance', 'fay')
	};
};
/** What was said since it last looked: `<who>: <title>` in order, with each notice's text by the same name. */
const listener = (t: T, people: ReturnType<typeof staff>) => {
	const names = new Map(Object.entries(people).map(([name, { id }]) => [String(id), name]));
	const heard = new Set<string>();
	return Effect.gen(function* () {
		const { failed } = yield* t.run_due();
		// the ledger's own reads have nothing to read from here
		expect(failed.filter(({ automation }) => automation.endsWith('_checks'))).toEqual([]);
		const rows = (yield* t.db.rows(Notice, {
			text: 'SELECT id, member, title, body FROM sys_notification WHERE member IS NOT NULL ORDER BY at, member',
			params: []
		})).filter((row) => !heard.has(row.id));
		for (const row of rows) heard.add(row.id);
		const said = rows
			.filter(({ title }) => !/logistics|^Integration failed/i.test(title))
			.map((row) => ({ who: `${names.get(row.member) ?? 'admin'}: ${row.title}`, body: row.body }));
		return {
			who: said.map(({ who }) => who).sort(),
			body: (who: string) => said.find((one) => one.who === who)?.body ?? ''
		};
	});
};
const stock = (t: T, tonnes: string, received_on: string | null = null) =>
	Effect.gen(function* () {
		yield* businessRows(t, 'stock_snapshots', [
			{
				external_code: 'lot-1',
				product_code: 'RESIN-A',
				warehouse_code: 'WEST',
				lot_number: 'LOT-1',
				currency: 'SGD',
				unit: 'kg',
				on_hand: `${tonnes}000`,
				unit_cost: '2',
				received_on,
				as_of: t.clock.now()
			}
		]);
		yield* t.db.write({
			text: "UPDATE sys_integration SET status = status || jsonb_build_object('observed',$1::jsonb) WHERE integration = 'kingdee'",
			params: [JSON.stringify({ [feeds.stock]: t.clock.now(), [feeds.commitments]: t.clock.now() })]
		});
	});
const sell = (t: T, owner: { readonly id: string }, tonnes: string, due: string) =>
	Effect.gen(function* () {
		const admin = yield* t.as(t.admin);
		const on = PlainDate.unsafe(due);
		return committed(
			'orders',
			yield* admin.act({
				'orders.create': [
					{
						direction: 'sales',
						party: CUSTOMER,
						warehouse: WEST,
						owner: fixtureId('sys_user', owner.id),
						currency: 'SGD',
						payment_terms: NET30,
						estimated_delivery_date: on,
						groups: [{ sequence: 1, estimated_delivery_date: on }],
						lines: [
							{
								batch_sequence: 1,
								product: PRODUCT,
								quantity: `${tonnes}000`,
								unit_price: '4',
								tax_rate: '9'
							}
						]
					}
				]
			})
		);
	});
const move = (t: T, order: Id<'orders'>, due: string) =>
	Effect.gen(function* () {
		const admin = yield* t.as(t.admin);
		const { order_groups } = yield* admin.query({
			order_groups: { where: { order: { eq: order } }, fields: ['revision'] }
		});
		yield* admin.act({
			'order_groups.update': order_groups.rows.map(({ id, revision }) => ({
				target: { id, revision },
				set: { estimated_delivery_date: PlainDate.unsafe(due) }
			}))
		});
	});

test.live('each person hears once what concerns them, and every morning what is still late', () =>
	Effect.gen(function* () {
		// 18:00 on 9 October
		const t = yield* workspace({ now: '2026-10-09T10:00:00Z' });
		const people = staff(t);
		const { anna, ben } = people;
		const heard = listener(t, people);
		const morning = (day: string) => t.clock.set(`${day}T00:00:30Z`);

		// 50 in stock: 30 for Anna on the 12th leaves 20, and Ben's 40 on the 20th is 20 too many
		yield* stock(t, '50', '2026-07-01');
		yield* sell(t, anna, '30', '2026-10-12');
		yield* sell(t, anna, '5', '2026-10-05');
		const far = yield* sell(t, ben, '40', '2026-10-20');
		t.clock.advance('15s');
		const said = yield* heard;
		expect(said.who).toEqual([
			'ben: Stock will run short: 1',
			'mia: Stock will run short: 1',
			'pat: Stock will run short: 1'
		]);
		expect(said.body('pat: Stock will run short: 1')).toMatch(/−20 MT · 2026-10-20[\s\S]*40 MT/);

		morning('2026-10-10');
		const first = yield* heard;
		expect(first.who).toEqual([
			'anna: Deliveries coming up: 1',
			'anna: Late deliveries to clear: 1',
			'ben: Deliveries coming up: 1',
			'leo: Deliveries coming up: 2',
			'mia: Late deliveries, by salesperson',
			'mia: Stock getting old: 1',
			'pat: Stock getting old: 1'
		]);
		expect(first.body('anna: Deliveries coming up: 1')).toMatch(/cover them all/);
		expect(first.body('leo: Deliveries coming up: 2')).toMatch(/\n[^⚠\n]+30 MT\n⚠ [^\n]+40 MT$/);
		expect(first.body('pat: Stock getting old: 1')).toContain('LOT-1 · 50 MT · 2026-07-01 (101d)');

		// the next morning only what is still late is said again
		morning('2026-10-11');
		expect((yield* heard).who).toEqual([
			'anna: Late deliveries to clear: 1',
			'mia: Late deliveries, by salesperson'
		]);

		// the shortage moves closer: told again at once, and the new date is reminded the next morning
		yield* move(t, far, '2026-10-15');
		t.clock.advance('15s');
		expect((yield* heard).who).toEqual([
			'ben: Stock will run short: 1',
			'mia: Stock will run short: 1',
			'pat: Stock will run short: 1'
		]);
		// and further away again: nobody needs to hear that
		yield* move(t, far, '2026-10-18');
		t.clock.advance('15s');
		expect((yield* heard).who).toEqual([]);
		morning('2026-10-12');
		expect((yield* heard).who).toEqual([
			'anna: Late deliveries to clear: 1',
			'ben: Deliveries coming up: 1',
			'leo: Deliveries coming up: 1',
			'mia: Late deliveries, by salesperson'
		]);
	})
);

test.live('a clash is told at once, every morning while it lasts, and again if it comes back', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-10T02:00:00Z' });
		const people = staff(t);
		const heard = listener(t, people);
		yield* stock(t, '50');
		yield* sell(t, people.anna, '30', '2026-10-11');
		t.clock.advance('15s');
		expect((yield* heard).who).toEqual([]);

		const clash = [
			'anna: Not enough stock for today and tomorrow: 1',
			'leo: Not enough stock for today and tomorrow: 1',
			'mia: Not enough stock for today and tomorrow: 1'
		];
		yield* stock(t, '10');
		t.clock.advance('15s');
		const said = yield* heard;
		expect(said.who).toEqual(clash);
		// who, how much and when, and never a price
		expect(said.body(clash[1] ?? '')).toMatch(/−20 MT\n +\S+ B1 · [^\n]* · 30 MT · 2026-10-11$/);
		expect(said.body(clash[1] ?? '')).not.toMatch(/SGD|\b4\b/);

		// it deepens the same day: they know
		yield* stock(t, '9');
		t.clock.advance('15s');
		expect((yield* heard).who).toEqual([]);
		t.clock.set('2026-10-11T00:00:30Z');
		expect((yield* heard).who).toEqual(expect.arrayContaining(clash));

		yield* stock(t, '50');
		t.clock.advance('15s');
		expect((yield* heard).who).toEqual([]);
		yield* stock(t, '10');
		t.clock.advance('15s');
		expect((yield* heard).who).toEqual(clash);
	})
);

test.live('an unpaid invoice is told once past its date and once past each limit', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-09T10:00:00Z' });
		const people = staff(t);
		const heard = listener(t, people);
		const invoices = (remaining: string) =>
			t.syncs.write('source_receivables.sync.kingdee', [
				{
					source: 'kingdee',
					shard: 0,
					currency: 'CNY',
					observed_at: t.clock.now(),
					entries: [
						{
							contact_id: '501',
							kind: 'invoice',
							customer_id: 'C-1',
							customer: 'Customer One',
							reference: 'INV-1',
							business_on: '2026-09-01',
							due_on: '2026-10-09',
							remaining,
							settlements: []
						}
					]
				}
			]);
		yield* invoices('1200.50');
		const on = (day: string) =>
			Effect.gen(function* () {
				t.clock.set(`${day}T00:00:30Z`);
				return yield* heard;
			});
		const first = yield* on('2026-10-10');
		expect(first.who).toEqual(['fay: Unpaid invoices: 1']);
		expect(first.body('fay: Unpaid invoices: 1')).toContain(
			'INV-1 · Customer One · CNY 1,200.50 · 2026-10-09 (1d)'
		);
		expect((yield* on('2026-10-11')).who).toEqual([]);
		// 30 days late is not past 30, 31 is
		expect((yield* on('2026-11-08')).who).toEqual([]);
		expect((yield* on('2026-11-09')).who).toEqual(['fay: Unpaid invoices: 1']);
		yield* invoices('0');
		expect((yield* on('2027-01-20')).who).toEqual([]);
	})
);

test.live('a run that dies after telling people, before it remembers, tells nobody twice', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-10T02:00:00Z' });
		const people = staff(t);
		const heard = listener(t, people);
		yield* stock(t, '50');
		yield* sell(t, people.anna, '30', '2026-10-11');
		t.clock.advance('15s');
		expect((yield* heard).who).toEqual([]);

		yield* stock(t, '10');
		const [queued] = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
			text: "SELECT id::text AS id FROM sys_run WHERE state = 'queued' AND automation = 'stock_checks'",
			params: []
		});
		if (!queued) throw new Error('Expected the check to be queued');
		t.clock.advance('15s');
		yield* t.crash(queued.id);
		yield* t.db.write({ text: 'DELETE FROM check_alerts', params: [] });
		expect((yield* heard).who).toHaveLength(3);
		// past its lease it runs again from the start
		t.clock.advance('31min');
		expect((yield* heard).who).toEqual([]);
	})
);

test('a list of unpaid invoices opens the report for finance and their first order for whoever owns them', () => {
	const member = (last: string) =>
		fixtureId('sys_user', `019b76dc-0000-7000-8000-00000000000${last}`);
	const [seller, other, finance] = [member('1'), member('2'), member('3')];
	const unpaid = (last: string, owner: Id<'sys_user'>): Finding => ({
		subject: last,
		stage: '0',
		lines: [],
		people: [owner, finance],
		order: fixtureId('orders', `019b76dc-0000-7000-9000-00000000000${last}`),
		owner
	});
	const theirs = [unpaid('1', seller), unpaid('2', seller)];
	const report = { path: '/app/operations/analysis/reports?tab=aging' };
	// Analysis is a manager's: a salesperson is taken to an order, which they can open
	expect(noticeLink('old_money', seller, theirs)).toEqual({
		model: 'orders',
		id: theirs[0]?.order
	});
	expect(noticeLink('old_money', finance, theirs)).toEqual(report);
	expect(noticeLink('old_money', seller, [...theirs, unpaid('3', other)])).toEqual(report);
});
