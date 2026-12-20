import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { stockLocksReadSql } from '../src/integration/kingdee/stock-locks.js';
import { noticeLink, type Finding } from '../src/lib/daily-checks.js';
import { businessRows } from './business-source.js';
import {
	CUSTOMER,
	NET30,
	PRODUCT,
	SUPPLIER,
	committed,
	confirm,
	workspace,
	type T
} from './kit.js';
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

test.live(
	'each person hears once what concerns them, and every morning what was not fulfilled',
	() =>
		Effect.gen(function* () {
			// 18:00 on 9 October
			const t = yield* workspace({ now: '2026-10-09T10:00:00Z' });
			const people = staff(t);
			const { anna, ben } = people;
			const heard = listener(t, people);
			const morning = (day: string) => t.clock.set(`${day}T00:00:30Z`);

			// 50 in stock: Anna's 30 on the 12th leaves 20, and Ben's 40 on the 20th is 20 too many. Her 5 of the 5th are past
			// and count for nothing
			yield* stock(t, '50', '2026-07-01');
			yield* sell(t, anna, '30', '2026-10-12');
			yield* sell(t, anna, '5', '2026-10-05');
			const far = yield* sell(t, ben, '40', '2026-10-20');
			t.clock.advance('15s');
			const said = yield* heard;
			// its own salesperson hears of a short delivery, at once
			expect(said.who).toEqual(['ben: Deliveries with a shortage: 1']);
			expect(said.body('ben: Deliveries with a shortage: 1')).toMatch(/2026-10-20 · −20 MT/);

			morning('2026-10-10');
			const first = yield* heard;
			expect(first.who).toEqual([
				'anna: Deliveries coming up: 1',
				'anna: Deliveries not fulfilled by their date: 1',
				'ben: Deliveries coming up: 1',
				'leo: Deliveries coming up: 2',
				'mia: Not fulfilled by their date, by salesperson',
				'mia: Stock getting old: 1',
				'pat: Stock getting old: 1'
			]);
			expect(first.body('anna: Deliveries coming up: 1')).toMatch(/goods for them all/);
			expect(first.body('leo: Deliveries coming up: 2')).toMatch(/\n[^⚠\n]+30 MT\n⚠ [^\n]+40 MT$/);
			expect(first.body('pat: Stock getting old: 1')).toContain(
				'LOT-1 · 50 MT · 2026-07-01 (101d)'
			);

			// the next morning only what is still not fulfilled is said again
			morning('2026-10-11');
			expect((yield* heard).who).toEqual([
				'anna: Deliveries not fulfilled by their date: 1',
				'mia: Not fulfilled by their date, by salesperson'
			]);

			// it becomes short by more: told again at once, with what did it
			yield* stock(t, '40', '2026-07-01');
			t.clock.advance('15s');
			const deeper = yield* heard;
			expect(deeper.who).toEqual(['ben: Deliveries with a shortage: 1']);
			expect(deeper.body('ben: Deliveries with a shortage: 1')).toMatch(/−30 MT\n +← Kingdee$/);
			// short by less, or the same on another day: nobody needs to hear that
			yield* stock(t, '45', '2026-07-01');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);
			yield* move(t, far, '2026-10-15');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);
			morning('2026-10-12');
			expect((yield* heard).who).toEqual([
				'anna: Deliveries not fulfilled by their date: 1',
				'ben: Deliveries coming up: 1',
				'leo: Deliveries coming up: 1',
				'mia: Not fulfilled by their date, by salesperson'
			]);
		})
);

test.live(
	'a shortage names the order that makes it, and never one that only happened to change',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace({ now: '2026-10-09T10:00:00Z' });
			const people = staff(t);
			const heard = listener(t, people);
			yield* stock(t, '50');
			const past = yield* sell(t, people.anna, '5', '2026-10-05');
			yield* sell(t, people.ben, '40', '2026-10-20');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);

			// Anna's new order leaves too little for Ben's
			const earlier = yield* sell(t, people.anna, '30', '2026-10-12');
			t.clock.advance('15s');
			const admin = yield* t.as(t.admin);
			const { orders } = yield* admin.query({
				orders: { where: { id: { in: [past, earlier] } }, fields: ['number', 'revision'] }
			});
			const of = (id: Id<'orders'>) => {
				const found = orders.rows.find((row) => row.id === id);
				if (!found) throw new Error('Expected the order');
				return found;
			};
			const told = yield* heard;
			expect(told.who).toEqual(['ben: Deliveries with a shortage: 1']);
			expect(told.body('ben: Deliveries with a shortage: 1')).toContain(`← ${of(earlier).number}`);

			// as on the first day of the checks, nothing has been told yet. An order that takes nothing from Ben's is archived:
			// his shortage is told, and that order is not blamed for it
			yield* t.db.write({ text: 'DELETE FROM check_alerts', params: [] });
			yield* admin.act({
				'orders.update': [
					{ target: { id: past, revision: of(past).revision }, set: { archived: true } }
				]
			});
			t.clock.advance('15s');
			const first = yield* heard;
			expect(first.who).toEqual(['ben: Deliveries with a shortage: 1']);
			expect(first.body('ben: Deliveries with a shortage: 1')).not.toContain('←');
		})
);

test.live(
	'reserved goods that go missing are told at once, every morning while it lasts, and again if it comes back',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace({ now: '2026-10-10T02:00:00Z' });
			const people = staff(t);
			const heard = listener(t, people);
			yield* stock(t, '50');
			const order = yield* sell(t, people.anna, '30', '2026-10-11');
			const admin = yield* t.as(t.admin);
			const { order_lines } = yield* admin.query({
				order_lines: { where: { order: { eq: order } }, fields: ['revision'] }
			});
			yield* admin.act({
				'order_lines.update': order_lines.rows.map(({ id, revision }) => ({
					target: { id, revision },
					set: { reserved: '30000' }
				}))
			});
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);

			// more is reserved than Kingdee now holds there: whoever reserved it and the managers hear
			const missing = ['anna: Reserved goods are missing: 1', 'mia: Reserved goods are missing: 1'];
			yield* stock(t, '10');
			t.clock.advance('15s');
			const said = yield* heard;
			expect(said.who).toEqual(missing);
			// where, how much against how much, and whose, and never a price
			expect(said.body(missing[1] ?? '')).toMatch(
				/WEST: 30 MT > 10 MT\n +\S+ B1 · [^\n]* · 30 MT · 2026-10-11$/
			);
			expect(said.body(missing[1] ?? '')).not.toMatch(/SGD|\b4\b/);

			// it deepens the same day: they know
			yield* stock(t, '9');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);
			t.clock.set('2026-10-11T00:00:30Z');
			expect((yield* heard).who).toEqual(expect.arrayContaining(missing));

			yield* stock(t, '50');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);
			yield* stock(t, '10');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual(missing);

			// its date passes: the next morning its goods are let go, and its salesperson is told
			t.clock.set('2026-10-12T00:00:30Z');
			expect((yield* heard).who).toEqual(
				expect.arrayContaining(['anna: Reservations that ran out: 1'])
			);
			const { order_lines: after } = yield* admin.query({
				order_lines: { where: { order: { eq: order } }, fields: ['reserved'] }
			});
			expect(after.rows.map(({ reserved }) => Number(reserved))).toEqual([0]);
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
		expect((yield* heard).who).toEqual(['anna: Deliveries with a shortage: 1']);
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

/** One line of an order as Kingdee's read writes it: the whole row, with what differs. */
const fromKingdee = (t: T, order: Id<'orders'>, over: Readonly<Record<string, string | boolean>>) =>
	Effect.gen(function* () {
		const { order_lines } = yield* (yield* t.as(t.admin)).query({
			order_lines: { where: { order: { eq: order } }, limit: 1 }
		});
		const [line] = order_lines.rows;
		if (!line) throw new Error('Expected one line');
		yield* t.syncs.write('order_lines.sync.kingdee', [
			{
				order,
				line_key: line.line_key,
				source_entry_id: '1',
				shipped_quantity: line.shipped_quantity,
				quantity: line.quantity,
				unit_price: line.unit_price,
				discount_pct: line.discount_pct,
				tax_rate: line.tax_rate,
				product_code: line.product_code,
				product_name: line.product_name,
				product_spec: line.product_spec,
				unit: line.unit,
				currency: line.currency,
				net: line.net,
				tax: line.tax,
				total: line.total,
				floor_net: line.floor_net,
				floor_on: line.floor_on,
				...over
			}
		]);
	});
/** The order as Kingdee's read finds it there. */
const inKingdee = (t: T, order: Id<'orders'>, over: Parameters<typeof kingdeeOrder>[2] = {}) =>
	Effect.gen(function* () {
		const { orders } = yield* (yield* t.as(t.admin)).query({
			orders: { where: { id: { eq: order } }, fields: ['linked', 'source_order_key'], limit: 1 }
		});
		if (!orders.rows[0]?.linked) yield* confirm(t, order);
		const { orders: linked } = yield* (yield* t.as(t.admin)).query({
			orders: { where: { id: { eq: order } }, fields: ['source_order_key'], limit: 1 }
		});
		yield* kingdeeOrder(t, linked.rows[0]?.source_order_key ?? '', over);
	});
const kingdeeOrder = (
	t: T,
	source_order_key: string,
	over: {
		readonly fid?: string;
		readonly status?: 'draft' | 'issued' | 'void';
		readonly closed?: boolean;
		readonly owner?: string;
	}
) => {
	const { fid = '9001', status = 'issued', closed = false, owner } = over;
	return t.syncs.write('orders.sync.kingdee', [
		{
			source_order_key,
			...(owner === undefined ? {} : { owner }),
			kingdee: {
				fid,
				reference: `SO-${fid}`,
				version: '000',
				status,
				closed,
				owner_verified: true,
				exchange_rate: '1'
			}
		}
	]);
};
const buy = (t: T, owner: { readonly id: string }, tonnes: string, due: string) =>
	Effect.gen(function* () {
		const on = PlainDate.unsafe(due);
		const order = committed(
			'orders',
			yield* (yield* t.as(t.admin)).act({
				'orders.create': [
					{
						direction: 'purchasing',
						party: SUPPLIER,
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
								unit_price: '3',
								tax_rate: '9'
							}
						]
					}
				]
			})
		);
		yield* confirm(t, order);
		return order;
	});

test.live('a row that needs putting right is told every morning to whoever can, until it is', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-09T02:00:00Z' });
		const people = staff(t);
		const { anna, ben, pat } = people;
		const heard = listener(t, people);
		const admin = yield* t.as(t.admin);
		yield* stock(t, '50');
		// Pat's purchase did not come by its date, so nobody leans on it
		const late = yield* buy(t, pat, '60', '2026-10-06');
		yield* sell(t, ben, '45', '2026-11-20');
		yield* sell(t, ben, '2', '2026-11-21');
		// Anna has an order with no warehouse, one Kingdee has not audited, and one Kingdee holds with no quantity
		const unplaced = yield* sell(t, anna, '1', '2026-11-22');
		yield* admin.act({
			'orders.update': [{ target: yield* t.at('orders', unplaced), set: { warehouse: null } }]
		});
		const draft = yield* sell(t, anna, '2', '2026-11-23');
		yield* inKingdee(t, draft, { status: 'draft' });
		const empty = yield* sell(t, anna, '3', '2026-11-24');
		yield* inKingdee(t, empty, { fid: '9002' });
		yield* fromKingdee(t, empty, { quantity: '0', net: '0', tax: '0', total: '0' });
		yield* heard;

		const numbers = (yield* admin.query({ orders: { fields: ['number'], limit: 20 } })).orders;
		const number = (order: Id<'orders'>) =>
			numbers.rows.find(({ id }) => id === order)?.number ?? 'none';
		const wrong = [
			'anna: Orders not audited in Kingdee: 1',
			'anna: Orders with no warehouse: 1',
			'anna: Rows with no quantity: 1',
			'pat: Purchases not received by their date: 1'
		];
		t.clock.set('2026-10-10T00:00:30Z');
		const first = yield* heard;
		expect(first.who).toEqual(wrong);
		expect(first.body('pat: Purchases not received by their date: 1').split('\n').slice(1)).toEqual(
			[expect.stringMatching(new RegExp(`^${number(late)} .* · 60 MT · 2026-10-06$`))]
		);
		expect(first.body('anna: Orders with no warehouse: 1')).toContain(number(unplaced));
		expect(first.body('anna: Rows with no quantity: 1')).toContain(number(empty));
		t.clock.set('2026-10-11T00:00:30Z');
		expect((yield* heard).who).toEqual(wrong);

		// put right: nothing more is said of it
		yield* admin.act({
			'orders.update': [{ target: yield* t.at('orders', unplaced), set: { warehouse: WEST } }]
		});
		yield* move(t, late, '2026-10-20');
		t.clock.set('2026-10-12T00:00:30Z');
		expect((yield* heard).who).toEqual([
			'anna: Orders not audited in Kingdee: 1',
			'anna: Rows with no quantity: 1'
		]);
	})
);

test.live(
	'what Kingdee holds and nobody can place, or read, is told to the administrators once',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace({ now: '2026-10-09T02:00:00Z' });
			const people = staff(t);
			const heard = listener(t, people);
			yield* stock(t, '50');
			yield* heard;
			const open = (product_code: string, unit: string, reference: string) => ({
				product_code,
				warehouse: null,
				direction: 'out',
				unit,
				quantity: '5',
				orders: [{ reference, order_id: null, delivery_on: '2026-11-22', quantity: '5' }]
			});
			const holds = (...entries: ReturnType<typeof open>[]) =>
				t.syncs.write('source_stock_commitments.sync.kingdee', [
					{ $id: 'commitments', source: 'kingdee', observed_at: t.clock.now(), entries }
				]);
			yield* holds(open('NOT-HERE', 'kg', 'SO-1'), open('RESIN-A', 'box', 'SO-2'));
			yield* stock(t, '49');
			t.clock.advance('15s');
			const said = yield* heard;
			expect(said.who).toEqual([
				'admin: Kingdee rows that cannot be placed: 1',
				'admin: Products the projection cannot tell: 1'
			]);
			expect(said.body('admin: Kingdee rows that cannot be placed: 1')).toContain(
				'SO-1 · NOT-HERE'
			);
			yield* stock(t, '48');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);
		})
);

test.live('what Kingdee does to an order is told at once to the one it was done to', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-09T02:00:00Z' });
		const people = staff(t);
		const { anna, ben } = people;
		const heard = listener(t, people);
		yield* stock(t, '500');
		const voided = yield* sell(t, anna, '10', '2026-11-20');
		const closed = yield* sell(t, anna, '10', '2026-11-20');
		const taken = yield* sell(t, anna, '10', '2026-11-20');
		const over = yield* sell(t, anna, '10', '2026-11-20');
		for (const [index, order] of [voided, closed, taken, over].entries())
			yield* inKingdee(t, order, { fid: String(9001 + index) });
		yield* heard;
		const { orders } = yield* (yield* t.as(t.admin)).query({
			orders: { fields: ['number'], limit: 20 }
		});
		const number = (order: Id<'orders'>) =>
			orders.rows.find(({ id }) => id === order)?.number ?? 'none';

		yield* inKingdee(t, voided, { fid: '9001', status: 'void' });
		expect((yield* heard).who).toEqual([`anna: Order ${number(voided)} was voided or closed`]);
		yield* inKingdee(t, closed, { fid: '9002', closed: true });
		expect((yield* heard).who).toEqual([`anna: Order ${number(closed)} was voided or closed`]);
		// the one it was taken from hears who has it now
		yield* inKingdee(t, taken, { fid: '9003', owner: ben.id });
		expect((yield* heard).who).toEqual([`anna: Order ${number(taken)} has another salesperson`]);
		// a DO of 12 against 10: its salesperson and the managers
		yield* fromKingdee(t, over, { shipped_quantity: '12000' });
		expect((yield* heard).who).toEqual([
			`anna: More shipped than ordered on ${number(over)}`,
			`mia: More shipped than ordered on ${number(over)}`
		]);
		// read again unchanged: nothing is said twice
		yield* inKingdee(t, voided, { fid: '9001', status: 'void' });
		yield* fromKingdee(t, over, { shipped_quantity: '12000' });
		expect((yield* heard).who).toEqual([]);
	})
);

test.live('Ask reaches the one who reserved, says what for, and opens the product', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-09T02:00:00Z' });
		const people = staff(t);
		const heard = listener(t, people);
		yield* stock(t, '50');
		const order = yield* sell(t, people.anna, '30', '2026-11-20');
		const wanting = yield* sell(t, people.ben, '40', '2026-11-10');
		yield* heard;
		const { orders } = yield* (yield* t.as(t.admin)).query({
			orders: { fields: ['number'], limit: 5 }
		});
		const number = (id: Id<'orders'>) => orders.rows.find((row) => row.id === id)?.number ?? '';
		const ben = yield* t.as(people.ben);
		const ask = (order_number: string, quantity = '5 MT') =>
			ben.run(
				'ask_for_goods',
				{ order_number, for_order: number(wanting), product: PRODUCT, quantity },
				Schema.Struct({ notified: Schema.Boolean })
			);
		expect(yield* ask(number(order))).toEqual({ notified: true });
		const said = yield* heard;
		expect(said.who).toEqual([expect.stringMatching(/^anna: .+ asks for 5 MT of your /)]);
		const [who = ''] = said.who;
		expect(said.body(who)).toContain(number(order));
		expect(said.body(who)).toContain(number(wanting));
		const [notice] = yield* t.db.rows(Schema.Struct({ path: Schema.String }), {
			text: "SELECT link ->> 'path' AS path FROM sys_notification WHERE title LIKE '% asks for %'",
			params: []
		});
		expect(notice?.path).toBe(`/app/operations/warehouse/stock?tab=stock&product=${PRODUCT}`);

		// the same request is told once within the hour; another quantity is another request
		yield* ask(number(order));
		expect((yield* heard).who).toEqual([]);
		yield* ask(number(order), '6 MT');
		expect((yield* heard).who).toHaveLength(1);
		expect((yield* Effect.exit(ask('TR-0000-0000')))._tag).toBe('Failure');
	})
);

test.live(
	'the lock job leaves Kingdee alone until it is switched on, and says when Kingdee checks no lock',
	() =>
		Effect.gen(function* () {
			const asked: string[] = [];
			const account = 'ff2a8178-85a3-4c98-9c14-8fd70b371181';
			const t = yield* workspace({
				now: '2026-10-09T02:00:00Z',
				source: (op) =>
					Effect.sync(() => {
						const statement = op.op === 'call' ? String(op.arguments?.['stmt']) : '';
						if (!statement.startsWith('/* kingdee-stock-locks')) return { rows: [] };
						asked.push(statement);
						const row = { order_id: null, entry_id: null, item_id: null, warehouse_id: null };
						return {
							// the setting is off there
							rows: [
								{ kind: 'setting', ...row, place_id: null, lot: null, quantity: '0' },
								{
									kind: 'entry',
									...row,
									order_id: '9001',
									entry_id: '1',
									item_id: '7',
									place_id: null,
									lot: null,
									quantity: '1'
								}
							]
						};
					})
			});
			const people = staff(t);
			const heard = listener(t, people);
			const admin = yield* t.as(t.admin);
			const configure = (stockLocks: boolean) =>
				admin.act({
					'sys_integration.update': [
						{
							target: { id: fixtureId('sys_integration', 'kingdee') },
							set: {
								configuration: {
									baseCurrency: 'SGD',
									branchNo: '0',
									writeAccount: `${account}/${account}`,
									stockLocks
								}
							}
						}
					]
				});
			const reserve = (order: Id<'orders'>, reserved: string) =>
				Effect.gen(function* () {
					const { order_lines } = yield* admin.query({
						order_lines: { where: { order: { eq: order } }, fields: ['revision'], limit: 1 }
					});
					yield* admin.act({
						'order_lines.update': order_lines.rows.map(({ id, revision }) => ({
							target: { id, revision },
							set: { reserved }
						}))
					});
					t.clock.advance('15s');
				});
			yield* stock(t, '50');
			const order = yield* sell(t, people.anna, '30', '2026-11-20');
			yield* inKingdee(t, order);
			yield* fromKingdee(t, order, {});
			yield* configure(false);
			yield* reserve(order, '10000');
			expect((yield* heard).who).toEqual([]);
			expect(asked).toEqual([]);

			yield* configure(true);
			yield* reserve(order, '12000');
			expect((yield* heard).who).toEqual(["admin: Kingdee's stock lock is switched off"]);
			expect(asked).toEqual([stockLocksReadSql]);
			// said once a day, not at every run
			yield* reserve(order, '13000');
			expect((yield* heard).who).toEqual([]);
		})
);
