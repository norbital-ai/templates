import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it as test, layer } from '@effect/vitest';
import { Context, Effect, Layer, Schema } from 'effect';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { project } from '../src/lib/projection.js';
import { agedEntries } from '../src/lib/reports/accounts.js';
import { regionKeyOf } from '../src/lib/quantities.js';
import { stockAvailabilityRead, stockProjection } from '../src/lib/stock-availability.js';
import { noticeLink, oldMoney, staffOf, telling, type Finding } from '../src/lib/warnings.js';
import { DEFAULT_CHECKS } from '../src/lib/workspace-defaults.js';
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
import { fromKingdee, inKingdee } from './synced-kit.js';
import { fixtureId } from './test-runtime.js';

// The host binds no Kingdee link in these workspaces (`links: null`): what Kingdee says is written as its reads would
// write it, and no read of a ledger that is not there runs and fails each time the clock passes one.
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
type People = ReturnType<typeof staff>;
/**
 * What was said since it last looked, from when it starts listening: `<who>: <title>` in order, with each notice's text
 * by the same name.
 */
const listener = Effect.fnUntraced(function* (t: T, people: People) {
	const names = new Map(Object.entries(people).map(([name, { id }]) => [String(id), name]));
	const heard = new Set(
		(yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
			text: 'SELECT id FROM sys_notification',
			params: []
		})).map(({ id }) => id)
	);
	return Effect.gen(function* () {
		const { failed } = yield* t.run_due();
		// the ledger's own reads have nothing to read from here
		expect(failed.filter(({ automation }) => automation === 'warnings')).toEqual([]);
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
});
/** A workspace whose tests run one after another, the clock only forward, with the same people. */
class Office extends Context.Service<Office, { readonly t: T; readonly people: People }>()(
	'trade-operations/warnings/Office'
) {}
const office = (now: string) =>
	Layer.effect(
		Office,
		Effect.map(workspace({ now, links: null }), (t) => ({ t, people: staff(t) }))
	);
const stock = (t: T, tonnes: string, received_on: string | null = null) =>
	Effect.gen(function* () {
		yield* businessRows(t, 'stock_snapshots', [
			{
				external_code: 'lot-1',
				product_code: 'RESIN-A',
				warehouse_code: 'WEST',
				lot_number: 'LOT-1',
				unit: 'kg',
				on_hand: `${tonnes}000`,
				received_on,
				as_of: t.clock.now()
			}
		]);
		yield* t.db.write({
			text: "UPDATE sys_integration SET status = status || jsonb_build_object('observed',$1::jsonb) WHERE integration = 'kingdee'",
			params: [JSON.stringify({ [feeds.stock]: t.clock.now(), [feeds.commitments]: t.clock.now() })]
		});
	});
const sell = (
	t: T,
	owner: { readonly id: string },
	tonnes: string,
	due: string,
	reserved?: string
) =>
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
								tax_rate: '9',
								...(reserved === undefined ? {} : { reserved: `${reserved}000` })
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
/** The customer's one invoice, due on 9 October, as Kingdee's receivables read writes it. */
const invoice = (t: T, remaining: string) =>
	t.syncs.write('account_entries.sync.kingdee', [
		{
			source: 'kingdee',
			external_code: '501',
			direction: 'sales',
			kind: 'invoice',
			party: CUSTOMER,
			reference: 'INV-1',
			dated_on: '2026-09-01',
			due_on: '2026-10-09',
			currency: 'CNY',
			remaining,
			settlements: []
		}
	]);

test.live(
	'each person hears once what concerns them, and every morning what was not fulfilled',
	() =>
		Effect.gen(function* () {
			// 18:00 on 9 October
			const t = yield* workspace({ now: '2026-10-09T10:00:00Z', links: null });
			const people = staff(t);
			const { anna, ben } = people;
			const heard = yield* listener(t, people);
			const admin = yield* t.as(t.admin);
			const morning = (day: string) => t.clock.set(`${day}T00:00:30Z`);

			// an invoice of the customer's is due today, and unpaid
			yield* invoice(t, '1200.50');
			// 50 in stock: Ben's 40 on the 20th fit. Anna's 5 of the 5th are past and count for nothing
			yield* stock(t, '50', '2026-07-01');
			const past = yield* sell(t, anna, '5', '2026-10-05');
			const far = yield* sell(t, ben, '40', '2026-10-20');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);

			// Anna's 30 on the 12th leave 20, and Ben's 40 are 20 too many: its own salesperson hears of a short delivery at once
			yield* sell(t, anna, '30', '2026-10-12');
			t.clock.advance('15s');
			const said = yield* heard;
			expect(said.who).toEqual(['ben: Deliveries with a shortage: 1']);
			expect(said.body('ben: Deliveries with a shortage: 1')).toMatch(/2026-10-20 · −20 MT$/);
			expect(said.body('ben: Deliveries with a shortage: 1')).not.toContain('←');

			morning('2026-10-10');
			const first = yield* heard;
			expect(first.who).toEqual([
				'anna: Deliveries coming up: 1',
				'anna: Deliveries not fulfilled by their date: 1',
				'ben: Deliveries coming up: 1',
				'fay: Unpaid invoices: 1',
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
			expect(first.body('fay: Unpaid invoices: 1')).toContain(
				'INV-1 · Northline Manufacturing · CNY 1,200.50 · 2026-10-09 (1d)'
			);

			// the next morning only what is still not fulfilled is said again: the invoice, one day later, is not
			morning('2026-10-11');
			expect((yield* heard).who).toEqual([
				'anna: Deliveries not fulfilled by their date: 1',
				'mia: Not fulfilled by their date, by salesperson'
			]);

			// it becomes short by more: told again at once
			yield* stock(t, '40', '2026-07-01');
			t.clock.advance('15s');
			const deeper = yield* heard;
			expect(deeper.who).toEqual(['ben: Deliveries with a shortage: 1']);
			expect(deeper.body('ben: Deliveries with a shortage: 1')).toMatch(/−30 MT$/);
			expect(deeper.body('ben: Deliveries with a shortage: 1')).not.toContain('←');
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

			// as on the first day of the checks, nothing has been told yet. An order that takes nothing from Ben's is
			// archived: his shortage is told, and that order is not blamed for it
			yield* t.db.write({ text: 'DELETE FROM check_alerts', params: [] });
			yield* admin.act({
				'orders.update': [{ target: yield* t.at('orders', past), set: { archived: true } }]
			});
			t.clock.advance('15s');
			const again = yield* heard;
			expect(again.who).toEqual(['ben: Deliveries with a shortage: 1']);
			expect(again.body('ben: Deliveries with a shortage: 1')).not.toContain('←');
		})
);

test('an unpaid invoice is told once past its date and once past each limit', () => {
	const fay = fixtureId('sys_user', '019b76dc-0000-7000-8000-000000000003');
	const finance = fixtureId('sys_team', '019b76dc-0000-7000-8000-0000000000f1');
	const staff = staffOf([{ id: fay, team: finance }], [{ id: finance, policies: ['finance'] }]);
	const entry = (remaining: string): Parameters<typeof agedEntries>[0][number] => ({
		id: fixtureId('account_entries', '019b76dc-0000-7000-8000-000000000501'),
		external_code: '501',
		kind: 'invoice',
		reference: 'INV-1',
		dated_on: PlainDate.make('2026-09-01'),
		due_on: PlainDate.make('2026-10-09'),
		settlement: null,
		delivered_on: null,
		staff_name: null,
		currency: 'CNY',
		remaining,
		settlements: [],
		reverses: null,
		offsets: null,
		standalone: false,
		source: { id: fixtureId('sys_integration', 'kingdee'), name: 'Kingdee' },
		party: { id: CUSTOMER, name: 'Northline Manufacturing', related_party: false },
		order: null
	});
	// what the runs remember they told, kept as each run leaves it
	let alerts: Parameters<typeof telling>[1] = [];
	const morning = (day: string, remaining = '1200.50') => {
		const today = PlainDate.unsafe(day);
		const { news, added, moved, gone } = telling(
			{
				old_money: oldMoney({
					today,
					limits: DEFAULT_CHECKS.overdue_days,
					entries: agedEntries([entry(remaining)], today),
					staff
				})
			},
			alerts,
			true
		);
		alerts = [
			...alerts.flatMap((row) =>
				gone.includes(row)
					? []
					: [
							{
								...row,
								stage: moved.find(({ target }) => target.id === row.id)?.set.stage ?? row.stage
							}
						]
			),
			...added.map((row) => ({
				...row,
				id: fixtureId('check_alerts', `019b76dc-0000-7000-8000-${day.replaceAll('-', '')}0000`),
				revision: 1
			}))
		];
		return news.map(({ kind, user, found }) => ({
			kind,
			user,
			lines: found.map(({ line }) => line)
		}));
	};
	expect(morning('2026-10-10')).toEqual([
		{
			kind: 'old_money',
			user: fay,
			lines: ['INV-1 · Northline Manufacturing · CNY 1,200.50 · 2026-10-09 (1d)']
		}
	]);
	expect(morning('2026-10-11')).toEqual([]);
	// 30 days late is not past 30, 31 is
	expect(morning('2026-11-08')).toEqual([]);
	expect(morning('2026-11-09')).toEqual([
		{
			kind: 'old_money',
			user: fay,
			lines: ['INV-1 · Northline Manufacturing · CNY 1,200.50 · 2026-10-09 (31d)']
		}
	]);
	// paid: nothing is said of it again, and it is forgotten
	expect(morning('2027-01-20', '0')).toEqual([]);
	expect(alerts).toEqual([]);
});

test('a list of unpaid invoices opens its first order, for whoever owns them and for finance alike', () => {
	const member = (last: string) =>
		fixtureId('sys_user', `019b76dc-0000-7000-8000-00000000000${last}`);
	const [seller, other, finance] = [member('1'), member('2'), member('3')];
	const unpaid = (last: string, owner: Id<'sys_user'>): Finding => ({
		subject: last,
		stage: '0',
		line: '',
		people: [owner, finance],
		order: fixtureId('orders', `019b76dc-0000-7000-9000-00000000000${last}`),
		owner
	});
	const theirs = [unpaid('1', seller), unpaid('2', seller)];
	const first = { model: 'orders', id: theirs[0]?.order };
	// Analysis is the managers' app: everyone told is taken to an order, which they can open
	expect(noticeLink('old_money', seller, theirs)).toEqual(first);
	expect(noticeLink('old_money', finance, theirs)).toEqual(first);
	expect(noticeLink('old_money', seller, [...theirs, unpaid('3', other)])).toEqual(first);
	// an invoice of no order of ours has nothing to open but the dashboard, which counts it
	const { order: _none, ...bare } = unpaid('4', seller);
	expect(noticeLink('old_money', finance, [bare])).toEqual({
		path: '/app/operations/dashboard'
	});
});

// From ten in the morning of 10 October, one test after the other, each listening from its start: what one leaves has
// passed its date by the next one's, and the last two never let a check run
layer(office('2026-10-10T02:00:00Z'), { excludeTestServices: true })('told at once', (test) => {
	test.effect(
		'reserved goods that go missing are told at once, every morning while it lasts, and again if it comes back',
		() =>
			Effect.gen(function* () {
				const { t, people } = yield* Office;
				const heard = yield* listener(t, people);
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
				const missing = [
					'anna: Reserved goods are missing: 1',
					'mia: Reserved goods are missing: 1'
				];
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

				// its date passes: the next morning its goods are let go, and its salesperson is told with the delay
				t.clock.set('2026-10-12T00:00:30Z');
				const passed = yield* heard;
				expect(passed.who).toContain('anna: Deliveries not fulfilled by their date: 1');
				expect(passed.body('anna: Deliveries not fulfilled by their date: 1')).toMatch(
					/is free again/
				);
				const { order_lines: after } = yield* admin.query({
					order_lines: { where: { order: { eq: order } }, fields: ['reserved'] }
				});
				expect(after.rows.map(({ reserved }) => Number(reserved))).toEqual([0]);
			})
	);

	test.effect('a run that dies after telling people, before it remembers, tells nobody twice', () =>
		Effect.gen(function* () {
			const { t, people } = yield* Office;
			const heard = yield* listener(t, people);
			yield* stock(t, '50');
			yield* sell(t, people.anna, '30', '2026-10-13');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);

			yield* stock(t, '10');
			const [queued] = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
				text: "SELECT id::text AS id FROM sys_run WHERE state = 'queued' AND automation = 'warnings'",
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

	test.effect('what Kingdee does to an order is told at once to the one it was done to', () =>
		Effect.gen(function* () {
			const { t, people } = yield* Office;
			const { anna, ben } = people;
			const heard = yield* listener(t, people);
			yield* stock(t, '500');
			const voided = yield* sell(t, anna, '10', '2026-11-20');
			const closed = yield* sell(t, anna, '10', '2026-11-20');
			const taken = yield* sell(t, anna, '10', '2026-11-20');
			const over = yield* sell(t, anna, '10', '2026-11-20');
			for (const [index, order] of [voided, closed, taken, over].entries())
				yield* inKingdee(t, order, { fid: String(9001 + index) });
			yield* heard;
			const { orders } = yield* (yield* t.as(t.admin)).query({
				orders: {
					where: { id: { in: [voided, closed, taken, over] } },
					fields: ['number'],
					limit: 4
				}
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

	test.effect(
		'Ask reaches whoever reserved in the region, says what for, and opens the product',
		() =>
			Effect.gen(function* () {
				const { t, people } = yield* Office;
				const heard = yield* listener(t, people);
				yield* stock(t, '50');
				const order = yield* sell(t, people.anna, '30', '2026-11-20', '20');
				const wanting = yield* sell(t, people.ben, '40', '2026-11-10');
				yield* heard;
				const { orders, warehouses } = yield* (yield* t.as(t.admin)).query({
					orders: { where: { id: { in: [order, wanting] } }, fields: ['number'], limit: 2 },
					warehouses: { where: { id: { eq: WEST } }, fields: ['group_code'], limit: 1 }
				});
				const number = (id: Id<'orders'>) => orders.rows.find((row) => row.id === id)?.number ?? '';
				const west = regionKeyOf(warehouses.rows[0]) ?? '';
				const ben = yield* t.as(people.ben);
				// whoever asks names their own order, and only the region of the goods: they may not read whose they are
				const ask = (quantity = '5 MT', region = west) =>
					ben.run(
						'ask_for_goods',
						{ region, for_order: number(wanting), product: PRODUCT, quantity },
						Schema.Struct({ notified: Schema.Boolean })
					);
				expect(yield* ask()).toEqual({ notified: true });
				const said = yield* heard;
				expect(said.who).toEqual([expect.stringMatching(/^anna: .+ asks for 5 MT of your /)]);
				const [who = ''] = said.who;
				expect(said.body(who)).toContain(number(wanting));
				const [notice] = yield* t.db.rows(Schema.Struct({ path: Schema.String }), {
					text: "SELECT link ->> 'path' AS path FROM sys_notification WHERE title LIKE '% asks for %'",
					params: []
				});
				expect(notice?.path).toBe(`/app/operations/warehouse/stock?tab=stock&product=${PRODUCT}`);

				// the same request is told once within the hour; another quantity is another request
				yield* ask();
				expect((yield* heard).who).toEqual([]);
				yield* ask('6 MT');
				expect((yield* heard).who).toHaveLength(1);
				// where nobody else has goods reserved, there is nobody to ask
				expect((yield* Effect.exit(ask('5 MT', 'group:NOWHERE')))._tag).toBe('Failure');
			})
	);
});

test.live(
	'a pending order or reservation never notifies before approval, even when Kingdee stock updates meanwhile',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace({ now: '2026-10-10T02:00:00Z', links: null });
			const people = staff(t);
			const { anna, ben, mia } = people;
			const heard = yield* listener(t, people);
			const annaAs = yield* t.as(anna);
			const miaAs = yield* t.as(mia);
			const admin = yield* t.as(t.admin);

			// 50 MT in stock; Ben has 40 MT due in 7 days (OK) and Anna has 10 MT due in 14 days (OK)
			yield* stock(t, '50');
			yield* sell(t, ben, '40', '2026-10-17');
			const later = yield* sell(t, anna, '10', '2026-10-24');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);

			// Anna submits a 20 MT order for today -> pending approval
			const pendingCreate = yield* annaAs.act({
				'orders.create': [
					{
						direction: 'sales',
						party: CUSTOMER,
						warehouse: WEST,
						owner: fixtureId('sys_user', anna.id),
						currency: 'SGD',
						payment_terms: NET30,
						estimated_delivery_date: PlainDate.unsafe('2026-10-10'),
						groups: [{ sequence: 1, estimated_delivery_date: PlainDate.unsafe('2026-10-10') }],
						lines: [
							{
								batch_sequence: 1,
								product: PRODUCT,
								quantity: '20000',
								unit_price: '4',
								tax_rate: '9'
							}
						]
					}
				]
			});
			if (pendingCreate.kind !== 'pending_approval') throw new Error(JSON.stringify(pendingCreate));

			const shortages = (who: readonly string[]) =>
				who.filter((line) => !/: (Approval needed|Approved) · /.test(line));

			// Stock sync ticks while Anna's order is still pending: Ben must NOT hear early
			yield* businessRows(t, 'stock_snapshots', [
				{
					external_code: 'lot-1',
					product_code: 'RESIN-A',
					warehouse_code: 'WEST',
					lot_number: 'LOT-1',
					unit: 'kg',
					on_hand: '50001',
					received_on: null,
					as_of: t.clock.now()
				}
			]);
			t.clock.advance('15s');
			expect(shortages((yield* heard).who)).toEqual([]);

			// Once Mia approves Anna's today order, Ben hears immediately (without blaming any specific order)
			yield* miaAs.approvals.decide(pendingCreate.request_id, { decision: 'approve' });
			t.clock.advance('15s');
			const onCreateApprove = yield* heard;
			expect(shortages(onCreateApprove.who)).toContain('ben: Deliveries with a shortage: 1');
			expect(onCreateApprove.body('ben: Deliveries with a shortage: 1')).toMatch(
				/2026-10-17 · −9\.999 MT$/
			);
			expect(onCreateApprove.body('ben: Deliveries with a shortage: 1')).not.toContain('←');

			// Anna now requests reserving 10 MT on her later (+14d) order -> pending approval
			const { order_lines } = yield* admin.query({
				order_lines: { where: { order: { eq: later } }, fields: ['revision'] }
			});
			const [laterLine] = order_lines.rows;
			if (!laterLine) throw new Error('Expected Anna later line');
			const pendingReserve = yield* annaAs.act({
				'order_lines.update': [
					{ target: { id: laterLine.id, revision: laterLine.revision }, set: { reserved: '10000' } }
				]
			});
			if (pendingReserve.kind !== 'pending_approval')
				throw new Error(JSON.stringify(pendingReserve));

			// Another stock tick while reservation is pending: still no premature alert
			yield* businessRows(t, 'stock_snapshots', [
				{
					external_code: 'lot-1',
					product_code: 'RESIN-A',
					warehouse_code: 'WEST',
					lot_number: 'LOT-1',
					unit: 'kg',
					on_hand: '50002',
					received_on: null,
					as_of: t.clock.now()
				}
			]);
			t.clock.advance('15s');
			expect(shortages((yield* heard).who)).toEqual([]);

			// Once Mia approves the reservation, Ben immediately hears of the deeper shortage
			yield* miaAs.approvals.decide(pendingReserve.request_id, { decision: 'approve' });
			t.clock.advance('15s');
			const onReserveApprove = yield* heard;
			expect(shortages(onReserveApprove.who)).toContain('ben: Deliveries with a shortage: 1');
			expect(onReserveApprove.body('ben: Deliveries with a shortage: 1')).toMatch(
				/2026-10-17 · −19\.998 MT$/
			);
			expect(onReserveApprove.body('ben: Deliveries with a shortage: 1')).not.toContain('←');
		})
);

test.live(
	'posting a Kingdee DO against a late order removes it from uncounted, drops stock, and notifies newly short future orders',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace({ now: '2026-10-10T02:00:00Z', links: null });
			const people = staff(t);
			const { anna, ben } = people;
			const heard = yield* listener(t, people);
			const admin = yield* t.as(t.admin);
			const today = PlainDate.unsafe('2026-10-10');

			const readProjection = () =>
				Effect.gen(function* () {
					const answer = yield* admin.query(stockAvailabilityRead);
					const product = stockProjection(answer, { today }).products.find(
						({ $id }) => $id === PRODUCT
					);
					if (!product) throw new Error('Expected RESIN-A in stock projection');
					return project({
						today,
						stock: product.parts.stock,
						unit: product.parts.unit,
						lines: product.parts.lines
					});
				});

			// 50 MT on hand; Anna has a late 25 MT order (dated < today) and Ben has a 30 MT future order
			yield* stock(t, '50');
			const late = yield* sell(t, anna, '25', '2026-10-08');
			yield* inKingdee(t, late, { fid: '9101' });
			yield* sell(t, ben, '30', '2026-10-15');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);

			const before = yield* readProjection();
			expect(
				before.uncounted.some(
					({ why, line }) => why === 'passed' && line.kind === 'order' && line.orderId === late
				)
			).toBe(true);
			expect(before.deliveries.every(({ answer }) => answer.kind !== 'short')).toBe(true);

			// Kingdee posts the DO for Anna's late order: shipped_quantity fills to 25 MT and physical stock drops to 25 MT
			yield* fromKingdee(t, late, { shipped_quantity: '25000' });
			yield* stock(t, '25');

			const after = yield* readProjection();
			expect(
				after.uncounted.some(({ line }) => line.kind === 'order' && line.orderId === late)
			).toBe(false);
			expect(after.deliveries.some(({ answer }) => answer.kind === 'short')).toBe(true);

			t.clock.advance('15s');
			const notified = yield* heard;
			expect(notified.who).toEqual(['ben: Deliveries with a shortage: 1']);
			expect(notified.body('ben: Deliveries with a shortage: 1')).toMatch(/2026-10-15 · −5 MT$/);
			expect(notified.body('ben: Deliveries with a shortage: 1')).not.toContain('←');
		})
);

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

// From ten in the morning of 9 October: the first test needs the morning of the 10th, the second each morning after it
layer(office('2026-10-09T02:00:00Z'), { excludeTestServices: true })(
	'told every morning',
	(test) => {
		test.effect(
			'what Kingdee holds and nobody can place, or read, is told to the administrators every morning',
			() =>
				Effect.gen(function* () {
					const { t, people } = yield* Office;
					const heard = yield* listener(t, people);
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
					t.clock.set('2026-10-10T00:00:30Z');
					const said = yield* heard;
					expect(said.who).toEqual(['admin: Rows with details missing: 2']);
					const body = said.body('admin: Rows with details missing: 2');
					expect(body).toContain('SO-1 · NOT-HERE');
					expect(body).toContain('Resin A');
					// Kingdee holds nothing open any more
					yield* holds();
				})
		);

		test.effect(
			'a row that needs putting right is told every morning to whoever can, until it is',
			() =>
				Effect.gen(function* () {
					const { t, people } = yield* Office;
					const { anna, ben, pat } = people;
					const heard = yield* listener(t, people);
					const admin = yield* t.as(t.admin);
					yield* stock(t, '50');
					// Pat's purchase did not come by its date, so nobody leans on it
					const late = yield* buy(t, pat, '60', '2026-10-06');
					yield* sell(t, ben, '45', '2026-11-20');
					yield* sell(t, ben, '2', '2026-11-21');
					// Anna has an order with no warehouse, one Kingdee has not audited, and one cut to nothing there, which wants
					// nothing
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

					const numbers = (yield* admin.query({ orders: { fields: ['number'], limit: 20 } }))
						.orders;
					const number = (order: Id<'orders'>) =>
						numbers.rows.find(({ id }) => id === order)?.number ?? 'none';
					const wrong = [
						'anna: Rows with details missing: 2',
						'pat: Purchases not received by their date: 1'
					];
					t.clock.set('2026-10-11T00:00:30Z');
					const first = yield* heard;
					expect(first.who).toEqual(wrong);
					expect(
						first.body('pat: Purchases not received by their date: 1').split('\n').slice(1)
					).toEqual([
						expect.stringMatching(new RegExp(`^${number(late)} .* · 60 MT · 2026-10-06$`))
					]);
					const missing = first.body('anna: Rows with details missing: 2');
					for (const order of [unplaced, draft]) expect(missing).toContain(number(order));
					expect(missing).not.toContain(number(empty));
					t.clock.set('2026-10-12T00:00:30Z');
					expect((yield* heard).who).toEqual(wrong);

					// put right: nothing more is said of it
					yield* admin.act({
						'orders.update': [{ target: yield* t.at('orders', unplaced), set: { warehouse: WEST } }]
					});
					yield* move(t, late, '2026-10-20');
					t.clock.set('2026-10-13T00:00:30Z');
					expect((yield* heard).who).toEqual(['anna: Rows with details missing: 1']);
				})
		);
	}
);
