import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it as test, layer } from '@effect/vitest';
import { held } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { staffOf } from '../src/lib/order-notices.js';
import { project } from '../src/lib/projection.js';
import { agedEntries } from '../src/lib/reports/accounts.js';
import { regionKeyOf } from '../src/lib/quantities.js';
import { stockProjection } from '../src/lib/stock-availability.js';
import {
	against,
	alertNotices,
	oldMoney,
	unprepaid,
	type Contract,
	type Finding
} from '../src/lib/warnings.js';
import { DEFAULT_CHECKS } from '../src/lib/workspace-defaults.js';
import { businessRows } from './business-source.js';
import { CUSTOMER, NET30, PRODUCT, type T } from './kit.js';
import { Office, WEST, buy, listener, move, numbers, office, open, sell, stock } from './office.js';
import { fromKingdee, inKingdee, sync } from './synced-kit.js';
import { stockOf } from './reads.js';
import { fixtureId, ledgerId } from './test-runtime.js';

/** The one title every alert has, for each of these people: `mia 2` hears of two orders. */
const affected = (...who: readonly string[]) =>
	who.map((one) => {
		const [name, count] = one.split(' ');
		return `${name}: Orders affected: ${count}. Please review.`;
	});
/** Data rows of one table section in an alert notice (`### Heading\n| ... |\n| --- |\n| row |`), empty array if none. */
const under = (body: string, heading: string) => {
	const lines = body.split('\n');
	const at = lines.findIndex((line) => line === `### ${heading}`);
	if (at < 0) return null;
	// skip header row and separator row
	const rest = lines.slice(at + 3);
	const rows: string[] = [];
	for (const line of rest) {
		if (!line.startsWith('| ')) break;
		rows.push(line);
	}
	return rows;
};
const SHORT = 'Can no longer be fulfilled';
const AGAIN = 'Can be fulfilled again';
const DUE = 'Due soon, short on stock';
const NO_DO = 'Due soon, no delivery order';
const LATE = 'Delivery overdue';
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
	'an order that can no longer be fulfilled is told at once, and every morning when it is due soon',
	() =>
		Effect.gen(function* () {
			// 18:00 on 9 October
			const { t, people } = yield* open('2026-10-09T10:00:00Z');
			const { anna, ben } = people;
			const heard = yield* listener(t, people);
			const morning = (day: string) => t.clock.set(`${day}T00:00:30Z`);

			// an invoice of the customer's is due today, and unpaid
			yield* invoice(t, '1200.50');
			// 50 in stock: Ben's 40 on the 20th fit. Anna's 5 of the 5th are past and count for nothing
			yield* stock(t, '50', '2026-07-01');
			const past = yield* sell(t, anna, '5', '2026-10-05');
			const far = yield* sell(t, ben, '40', '2026-10-20');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);

			// Anna's 30 on the 12th leave 20, and Ben's 40 are 20 too many: Ben, the managers and logistics hear at once
			const near = yield* sell(t, anna, '30', '2026-10-12');
			const number = yield* numbers(t, [past, far, near]);
			const rowOf = (order: Id<'orders'>, owner: string, detail: string) =>
				`| ${number(order)} | \`SO\` \`${owner}\` | Northline Manufacturing | ${detail} |`;
			t.clock.advance('15s');
			const said = yield* heard;
			expect(said.who).toEqual(affected('ben 1', 'leo 1', 'mia 1'));
			expect(said.said.every(({ email, order }) => email && order === far)).toBe(true);
			const [toBen = '', toLeo = '', toMia = ''] = said.who;
			for (const who of [toBen, toLeo, toMia])
				expect(under(said.body(who), SHORT)).toEqual([
					rowOf(far, 'ben', '2026-10-20 · Resin A · −20 MT')
				]);
			expect(under(said.body(toBen), AGAIN)).toEqual([]);

			morning('2026-10-10');
			const first = yield* heard;
			expect(first.who).toEqual([
				...affected('anna 2', 'ben 1', 'fay 1', 'leo 4'),
				'leo: Stock getting old: 1',
				...affected('mia 4'),
				'mia: Stock getting old: 1',
				'pat: Stock getting old: 1'
			]);
			const [all = ''] = affected('mia 4');
			expect(under(first.body(all), DUE)).toEqual([
				rowOf(far, 'ben', '2026-10-20 · Resin A · −20 MT')
			]);
			expect(under(first.body(all), NO_DO)).toEqual([
				rowOf(near, 'anna', '2026-10-12 · Resin A · 30 MT')
			]);
			expect(under(first.body(all), LATE)).toEqual([
				rowOf(past, 'anna', '2026-10-05 · Resin A · 5 MT')
			]);
			expect(under(first.body(all), 'Unpaid invoices')).toEqual([
				'| INV-1 | — | Northline Manufacturing | CNY 1,200.50 · 2026-10-09 (1d) |'
			]);
			// only what is someone's own is in theirs
			const [toAnna = ''] = affected('anna 2');
			expect(under(first.body(toAnna), DUE)).toEqual([]);
			expect(first.body('pat: Stock getting old: 1')).toContain(
				'| Resin A | LOT-1 | 50 MT | 2026-07-01 (101d) |'
			);
			// old stock is no order's: it stays in the app
			expect(first.said.filter(({ email }) => !email).map(({ who }) => who)).toEqual(
				expect.arrayContaining(['pat: Stock getting old: 1'])
			);

			// the next morning the same is told while it lasts; the invoice, one day later, is not
			morning('2026-10-11');
			expect((yield* heard).who).toEqual(affected('anna 2', 'ben 1', 'leo 3', 'mia 3'));
		})
);

test.live('an order due soon is off the list once a delivery order is made out for it', () =>
	Effect.gen(function* () {
		const { t, people } = yield* open('2026-10-11T02:00:00Z');
		const { anna, ben } = people;
		const heard = yield* listener(t, people);
		const admin = yield* t.as(t.admin);
		// Anna's 30 on the 12th leave 20 of the 50, and Ben's 40 are 20 too many; Anna's 5 of the 5th are late
		yield* stock(t, '50', '2026-10-01');
		yield* sell(t, anna, '5', '2026-10-05');
		yield* sell(t, ben, '40', '2026-10-20');
		const near = yield* sell(t, anna, '30', '2026-10-12');
		t.clock.advance('15s');
		expect((yield* heard).who).toEqual(affected('ben 1', 'leo 1', 'mia 1'));

		const order_lines = yield* admin.query.order_lines({
			name: 'row',
			where: { order: { eq: near } },
			limit: 1
		});
		yield* sync(t, 'transactions', [
			{
				erp_id: 'do-1',
				order: near,
				kind: 'delivery',
				reference: 'DO-1',
				currency: 'SGD',
				status: 'draft',
				issued_on: '2026-10-11',
				total: '120000',
				items: [
					{
						order_line_id: order_lines.rows[0]?.id ?? '',
						product_name: 'Resin A',
						unit: 'kg',
						quantity: '30000'
					}
				]
			}
		]);
		t.clock.set('2026-10-12T00:00:30Z');
		const made = yield* heard;
		// `near` is off NO_DO once DO-1 is drafted, while remaining in daily Unfulfilled sales orders until shipped
		expect(made.who).toEqual(affected('anna 2', 'ben 1', 'leo 3', 'mia 3'));
		expect(under(made.body(affected('mia 3')[0] ?? ''), NO_DO)).toEqual([]);
		expect(
			under(
				made.body(affected('mia 3')[0] ?? ''),
				'Unfulfilled sales orders & downstream impact'
			)?.join('\n')
		).toContain('DO drafted');
	})
);

test.live(
	'an order told as short is told once when there are goods for it again, and not when it is archived',
	() =>
		Effect.gen(function* () {
			const { t, people } = yield* open('2026-10-09T02:00:00Z');
			const { anna, ben } = people;
			const heard = yield* listener(t, people);
			const admin = yield* t.as(t.admin);
			yield* stock(t, '50');
			const far = yield* sell(t, ben, '40', '2026-10-20');
			yield* sell(t, anna, '30', '2026-10-12');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual(affected('ben 1', 'leo 1', 'mia 1'));

			// short by more, by less, or the same on another day: it still cannot be fulfilled, which they know
			yield* stock(t, '40');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);
			yield* move(t, far, '2026-10-16');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);

			// there is enough after all: they hear that too, and once
			yield* stock(t, '80');
			t.clock.advance('15s');
			const again = yield* heard;
			expect(again.who).toEqual(affected('ben 1', 'leo 1', 'mia 1'));
			expect(under(again.body(again.who[0] ?? ''), AGAIN)).toEqual([
				`| ${(yield* numbers(t, [far]))(far)} | \`SO\` \`ben\` | Northline Manufacturing | 2026-10-16 · Resin A · 40 MT |`
			]);
			expect(under(again.body(again.who[0] ?? ''), SHORT)).toEqual([]);
			yield* stock(t, '81');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);

			// short once more, then the order is archived: it is not told as if there were goods for it
			yield* stock(t, '40');
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual(affected('ben 1', 'leo 1', 'mia 1'));
			yield* admin.update.orders([
				{ target: yield* t.target('orders', far), set: { archived: true } }
			]);
			t.clock.advance('15s');
			expect((yield* heard).who).toEqual([]);
		})
);

test.live('one change that affects several orders is one notice for each person', () =>
	Effect.gen(function* () {
		const { t, people } = yield* open('2026-10-10T02:00:00Z');
		const { anna, ben } = people;
		const heard = yield* listener(t, people);
		yield* stock(t, '100');
		const orders = [
			yield* sell(t, anna, '30', '2026-10-20'),
			yield* sell(t, ben, '30', '2026-10-21'),
			yield* sell(t, ben, '30', '2026-10-22')
		];
		t.clock.advance('15s');
		expect((yield* heard).who).toEqual([]);

		yield* stock(t, '10');
		t.clock.advance('15s');
		const said = yield* heard;
		expect(said.who).toEqual(affected('anna 1', 'ben 2', 'leo 3', 'mia 3'));
		const number = yield* numbers(t, orders);
		const all = said.body(affected('mia 3')[0] ?? '');
		for (const order of orders) expect(all).toContain(`| ${number(order)} |`);
		const own = said.body(affected('ben 2')[0] ?? '');
		expect(own).not.toContain('`anna`');
	})
);

test('an unpaid invoice is told once past its date and once past each limit', () => {
	const fay = fixtureId('sys_user', '019b76dc-0000-7000-8000-000000000003');
	const finance = fixtureId('sys_team', '019b76dc-0000-7000-8000-0000000000f1');
	const staff = staffOf([{ id: fay, team: finance }], [{ id: finance, policies: ['finance'] }]);
	const entry = (remaining: string): Parameters<typeof agedEntries>[0][number] => ({
		id: fixtureId('account_entries', '019b76dc-0000-7000-8000-000000000501'),
		revision: 1,
		direction: 'sales',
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
		settled_on: null,
		settlements: [],
		reverses: null,
		offsets: null,
		standalone: false,
		source: { id: ledgerId('kingdee'), revision: 1, name: 'Kingdee' },
		party: { id: CUSTOMER, revision: 1, name: 'Northline Manufacturing', related_party: false },
		order: null
	});
	// what the runs remember they told, kept as each run leaves it
	let alerts: Parameters<typeof against>[2] = [];
	const morning = (day: string, remaining = '1200.50') => {
		const today = PlainDate.unsafe(day);
		const { news, added, moved, gone } = against(
			'old_money',
			oldMoney({
				today,
				limits: DEFAULT_CHECKS.overdue_days,
				entries: agedEntries([entry(remaining)], today),
				staff
			}),
			alerts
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
		return news.map(({ line, people }) => ({ line, people }));
	};
	expect(morning('2026-10-10')).toEqual([
		{
			line: 'INV-1 · Northline Manufacturing · CNY 1,200.50 · 2026-10-09 (1d)',
			people: [fay]
		}
	]);
	expect(morning('2026-10-11')).toEqual([]);
	// 30 days late is not past 30, 31 is
	expect(morning('2026-11-08')).toEqual([]);
	expect(morning('2026-11-09')).toEqual([
		{
			line: 'INV-1 · Northline Manufacturing · CNY 1,200.50 · 2026-10-09 (31d)',
			people: [fay]
		}
	]);
	// paid: nothing is said of it again, and it is forgotten
	expect(morning('2027-01-20', '0')).toEqual([]);
	expect(alerts).toEqual([]);
});

test('a signed order is told when the money its terms ask for before the goods has not come in', () => {
	const fay = fixtureId('sys_user', '019b76dc-0000-7000-8000-000000000003');
	const sam = fixtureId('sys_user', '019b76dc-0000-7000-8000-000000000001');
	const finance = fixtureId('sys_team', '019b76dc-0000-7000-8000-0000000000f1');
	const staff = staffOf([{ id: fay, team: finance }], [{ id: finance, policies: ['finance'] }]);
	const order = (last: string) => fixtureId('orders', `019b76dc-0000-7000-9000-00000000000${last}`);
	const contract = (last: string, terms: string, more: Partial<Contract> = {}): Contract => ({
		order: order(last),
		party: CUSTOMER,
		related_party: false,
		owner: sam,
		currency: 'CNY',
		ordered_on: PlainDate.make('2026-10-01'),
		terms,
		total: '100000.00',
		open: '100000.00',
		due: PlainDate.make('2026-10-20'),
		shipped: false,
		...more
	});
	const told = (day: string, contracts: readonly Contract[], paid = '0') =>
		unprepaid({
			today: PlainDate.unsafe(day),
			depositDays: DEFAULT_CHECKS.prepayment_days,
			aheadDays: DEFAULT_CHECKS.delivery_order_days,
			limits: DEFAULT_CHECKS.overdue_days,
			contracts,
			paid: new Map(paid === '0' ? [] : [[`${CUSTOMER}:CNY`, paid]]),
			staff
		}).map(({ order: own, line, stage, people }) => ({ order: own, line, stage, people }));
	const deposit = contract('1', '预付30%订金，余款发货前付清');
	// three days from the order's date are the customer's; the fourth is late
	expect(told('2026-10-04', [deposit])).toEqual([]);
	expect(told('2026-10-05', [deposit])).toEqual([
		{
			order: order('1'),
			line: '预付30%订金，余款发货前付清 · CNY 30,000.00 · 2026-10-04 (1d)',
			stage: 0,
			people: [sam, fay]
		}
	]);
	// part of it has come in: what is missing is said
	expect(told('2026-10-05', [deposit], '12000.50').map(({ line }) => line)).toEqual([
		'预付30%订金，余款发货前付清 · CNY 17,999.50 · 2026-10-04 (1d)'
	]);
	expect(told('2026-10-05', [deposit], '30000')).toEqual([]);
	// past a further limit it is told again
	expect(told('2026-11-04', [deposit]).map(({ stage }) => stage)).toEqual([30]);
	// once goods have gone out the invoices carry what is owed
	expect(
		told('2026-10-05', [contract('1', '预付30%订金，余款发货前付清', { shipped: true })])
	).toEqual([]);
	// the terms' own days: three after signing, and all of it
	expect(told('2026-10-05', [contract('2', '合同签订3天内付款')]).map(({ line }) => line)).toEqual([
		'合同签订3天内付款 · CNY 100,000.00 · 2026-10-04 (1d)'
	]);
	// a deposit nobody put a figure on is paid by any money at all
	const part = contract('3', '预付部分货款，提货前付清');
	expect(told('2026-10-05', [part]).map(({ line }) => line)).toEqual([
		'预付部分货款，提货前付清 · 2026-10-04 (1d)'
	]);
	expect(told('2026-10-05', [part], '1')).toEqual([]);
	// all before the goods: looked for as far ahead of them as a delivery order, on what has still to go out
	const first = contract('4', '款到发货', { open: '40000.00', shipped: true });
	expect(told('2026-10-16', [first])).toEqual([]);
	expect(told('2026-10-17', [first]).map(({ line }) => line)).toEqual([
		'款到发货 · CNY 40,000.00 · 2026-10-20'
	]);
	expect(told('2026-10-22', [first]).map(({ line }) => line)).toEqual([
		'款到发货 · CNY 40,000.00 · 2026-10-20 (2d)'
	]);
	// what the customer has paid goes to their oldest order first
	const later = contract('5', '款到发货', { ordered_on: PlainDate.make('2026-10-02') });
	expect(
		told('2026-10-22', [later, deposit], '50000').map(({ order: own, line }) => [own, line])
	).toEqual([[order('5'), '款到发货 · CNY 80,000.00 · 2026-10-20 (2d)']]);
	// terms that ask for nothing first, and related parties, are left alone
	expect(
		told('2026-12-01', [
			contract('6', '月结30天'),
			contract('7', '款到发货', { related_party: true })
		])
	).toEqual([]);
});

test('an alert opens the one order it is about, else the delivery plan, and invoices of no order the dashboard', () => {
	const member = (last: string) =>
		fixtureId('sys_user', `019b76dc-0000-7000-8000-00000000000${last}`);
	const [seller, manager] = [member('1'), member('2')];
	const order = (last: string) => fixtureId('orders', `019b76dc-0000-7000-9000-00000000000${last}`);
	const found = (last: string, own: Id<'orders'> | null, people = [seller, manager]): Finding => ({
		subject: last,
		order: own,
		line: last,
		people
	});
	const told = (...args: Parameters<typeof alertNotices>) =>
		alertNotices(...args).map(({ user, link }) => ({ user, link }));
	// two lines of one order are one order
	expect(
		told('changed', { short: [found('1', order('1')), found('2', order('1'))] }, new Map())
	).toEqual([seller, manager].map((user) => ({ user, link: { model: 'orders', id: order('1') } })));
	expect(
		told(
			'changed',
			{ short: [found('1', order('1'))], again: [found('2', order('2'), [manager])] },
			new Map()
		)
	).toEqual([
		{ user: seller, link: { model: 'orders', id: order('1') } },
		{ user: manager, link: { path: '/app/operations/trade/orders?tab=plan' } }
	]);
	expect(told('morning', { unpaid: [found('1', null)] }, new Map())[0]?.link).toEqual({
		path: '/app/operations/dashboard'
	});
	expect(alertNotices('morning', {}, new Map())).toEqual([]);
});

// From ten in the morning of 10 October, one test after the other, each listening from its start: what one leaves has
// passed its date by the next one's, and the last one never lets a check run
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
				// Disable 08:00 no-DO auto-release for this test so missing reserved goods stay held across 2026-10-11 until the date passes
				const settings = yield* admin.query.commercial_settings({ name: 'default', limit: 1 });
				if (settings.rows[0]) {
					yield* admin.update.commercial_settings([
						{
							target: { id: settings.rows[0].id, revision: settings.rows[0].revision },
							set: { reservation_release_days: null }
						}
					]);
				}
				const order_lines = yield* admin.query.order_lines({
					name: 'row',
					where: { order: { eq: order } }
				});
				yield* admin.update.order_lines(
					order_lines.rows.map(({ id, revision }) => ({
						target: { id, revision },
						set: { reserved: '30000' }
					}))
				);
				t.clock.advance('15s');
				expect((yield* heard).who).toEqual([]);

				// more is reserved than Kingdee now holds there, and the order is short: one order, one notice
				const missing = affected('anna 1', 'leo 1', 'mia 1');
				const GONE = 'Reserved goods missing';
				yield* stock(t, '10');
				t.clock.advance('15s');
				const said = yield* heard;
				expect(said.who).toEqual(missing);
				// where, how much against how much, and never a price
				const body = said.body(missing[2] ?? '');
				expect(under(body, GONE)).toEqual([
					expect.stringMatching(
						/^\| .+ \| `SO` `anna` \| Northline Manufacturing \| Resin A · .*30 MT \(30 MT > 10 MT\) \|$/
					)
				]);
				expect(body).not.toMatch(/SGD|\b4\b/);

				// it deepens the same day: they know
				yield* stock(t, '9');
				t.clock.advance('15s');
				expect((yield* heard).who).toEqual([]);
				t.clock.set('2026-10-11T00:00:30Z');
				const lasting = yield* heard;
				expect(lasting.who).toEqual(missing);
				expect(under(lasting.body(missing[0] ?? ''), GONE)).toHaveLength(1);

				yield* stock(t, '50');
				t.clock.advance('15s');
				const back = yield* heard;
				expect(back.who).toEqual(missing);
				expect(under(back.body(missing[0] ?? ''), AGAIN)).toHaveLength(1);
				yield* stock(t, '10');
				t.clock.advance('15s');
				expect((yield* heard).who).toEqual(missing);

				// its date passes: the next morning it is late, and its goods are let go
				t.clock.set('2026-10-12T00:00:30Z');
				const passed = yield* heard;
				expect(passed.who).toEqual(missing);
				expect(under(passed.body(missing[0] ?? ''), LATE)).toHaveLength(1);
				const after = yield* admin.query.order_lines({
					name: 'row',
					where: { order: { eq: order } }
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
			expect((yield* heard).who).toEqual(affected('anna 1', 'leo 1', 'mia 1'));
			// past its lease it runs again from the start
			t.clock.advance('31min');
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
				const { orders, warehouses } = yield* Effect.all(
					{
						orders: (yield* t.as(t.admin)).query.orders({
							name: 'row',
							where: { id: { in: [order, wanting] } },
							limit: 2
						}),
						warehouses: (yield* t.as(t.admin)).query.warehouses({
							name: 'row',
							where: { id: { eq: WEST } },
							limit: 1
						})
					},
					{ concurrency: 'unbounded' }
				);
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
			const { t, people } = yield* open('2026-10-10T02:00:00Z');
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
			const pendingCreate = yield* annaAs.create.orders([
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
			]);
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

			// Once Mia approves Anna's order for today, the one it leaves short is told
			yield* miaAs.approvals.decide(pendingCreate.request_id, { decision: 'approve' });
			t.clock.advance('15s');
			const onCreateApprove = yield* heard;
			// so is Anna's own later one: 20 of today and Ben's 40 leave nothing of the 50 for it
			expect(shortages(onCreateApprove.who)).toEqual(affected('anna 1', 'ben 1', 'leo 2', 'mia 2'));
			expect(under(onCreateApprove.body(affected('ben 1')[0] ?? ''), SHORT)?.[0]).toContain(
				'2026-10-17 · Resin A · −9.999 MT'
			);

			// Anna now requests reserving 10 MT on her later (+14d) order -> pending approval
			const order_lines = yield* admin.query.order_lines({
				name: 'row',
				where: { order: { eq: later } }
			});
			const [laterLine] = order_lines.rows;
			if (!laterLine) throw new Error('Expected Anna later line');
			const pendingReserve = yield* annaAs.update.order_lines([
				{ target: { id: laterLine.id, revision: laterLine.revision }, set: { reserved: '10000' } }
			]);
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

			// Once Mia approves the reservation, Anna's later order has its goods; Ben is short by more, which is no news
			yield* miaAs.approvals.decide(pendingReserve.request_id, { decision: 'approve' });
			t.clock.advance('15s');
			const onReserveApprove = yield* heard;
			expect(shortages(onReserveApprove.who)).toEqual(affected('anna 1', 'leo 1', 'mia 1'));
			expect(under(onReserveApprove.body(affected('mia 1')[0] ?? ''), AGAIN)?.[0]).toContain(
				'2026-10-24 · Resin A · 10 MT'
			);
		})
);

test.live(
	'an order waiting for approval keeps a reservation whose date passed until it is decided; the others let go',
	() =>
		Effect.gen(function* () {
			const { t, people } = yield* open('2026-10-10T02:00:00Z');
			yield* stock(t, '100');
			const waiting = yield* sell(t, people.anna, '30', '2026-10-11', '30');
			const free = yield* sell(t, people.anna, '20', '2026-10-11', '20');
			const reserved = Effect.map(
				Effect.flatMap(t.as(t.admin), (admin) =>
					admin.query.order_lines({
						name: 'row',
						where: { order: { in: [waiting, free] } }
					})
				),
				(order_lines) =>
					[waiting, free].map((order) =>
						Number(order_lines.rows.find((line) => line.order === order)?.reserved)
					)
			);
			// the order is held, not its line: only the request writes under it
			const request = held(
				yield* (yield* t.as(people.anna)).update.orders([
					{ target: yield* t.target('orders', waiting), set: { contract_remarks: 'Hold it' } }
				])
			);
			t.clock.set('2026-10-12T00:00:30Z');
			yield* t.run_due();
			expect(yield* reserved).toEqual([30000, 0]);
			yield* (yield* t.as(people.mia)).approvals.decide(request, { decision: 'approve' });
			t.clock.set('2026-10-13T00:00:30Z');
			yield* t.run_due();
			expect(yield* reserved).toEqual([0, 0]);
		})
);

test.live(
	'posting a Kingdee DO against a late order removes it from uncounted, drops stock, and notifies newly short future orders',
	() =>
		Effect.gen(function* () {
			const { t, people } = yield* open('2026-10-10T02:00:00Z');
			const { anna, ben } = people;
			const heard = yield* listener(t, people);
			const admin = yield* t.as(t.admin);
			const today = PlainDate.unsafe('2026-10-10');

			const readProjection = () =>
				Effect.gen(function* () {
					const answer = yield* stockOf(admin);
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
			expect(notified.who).toEqual(affected('ben 1', 'leo 1', 'mia 1'));
			expect(under(notified.body(notified.who[0] ?? ''), SHORT)?.[0]).toContain(
				'2026-10-15 · Resin A · −5 MT'
			);
		})
);

test.live(
	'zero-cron midnight rollover immediately notifies when a missed PO causes a shortage or a missed SO frees stock and clears lapsed reservations',
	() =>
		Effect.gen(function* () {
			// Part 1: missed PO due 2026-10-11 drops out of projection at 2026-10-12 00:00 Asia/Shanghai (16:00Z) — 8 hours before 08:00 cron
			{
				const { t, people } = yield* open('2026-10-11T02:00:00Z');
				const { ben, pat } = people;
				const heard = yield* listener(t, people);
				yield* stock(t, '20');
				yield* buy(t, pat, '40', '2026-10-11');
				const so = yield* sell(t, ben, '50', '2026-10-15');
				t.clock.advance('15s');
				expect((yield* heard).who).toEqual([]);

				// 00:00:30 local on 2026-10-12 (16:00:30Z on 2026-10-11): zero cron has fired, only the declarative time trigger
				t.clock.set('2026-10-11T16:00:30Z');
				const midnight = yield* heard;
				expect(midnight.who).toEqual(affected('ben 1', 'leo 1', 'mia 1'));
				expect(under(midnight.body(midnight.who[0] ?? ''), SHORT)).toEqual([
					`| ${(yield* numbers(t, [so]))(so)} | \`SO\` \`ben\` | Northline Manufacturing | 2026-10-15 · Resin A · −30 MT |`
				]);
			}

			// Part 2: missed reserved SO due 2026-10-11 drops out at midnight, clearing its reservation and notifying downstream SO that it can be fulfilled again
			{
				const { t, people } = yield* open('2026-10-11T02:00:00Z');
				const { anna, ben } = people;
				const heard = yield* listener(t, people);
				const admin = yield* t.as(t.admin);
				yield* stock(t, '50');
				const slipping = yield* sell(t, anna, '30', '2026-10-11', '30');
				const waiting = yield* sell(t, ben, '40', '2026-10-15');
				t.clock.advance('15s');
				expect((yield* heard).who).toEqual(affected('ben 1', 'leo 1', 'mia 1'));

				t.clock.set('2026-10-11T16:00:30Z');
				const midnight = yield* heard;
				expect(midnight.who).toEqual(affected('ben 1', 'leo 1', 'mia 1'));
				expect(under(midnight.body(midnight.who[0] ?? ''), AGAIN)).toEqual([
					`| ${(yield* numbers(t, [waiting]))(waiting)} | \`SO\` \`ben\` | Northline Manufacturing | 2026-10-15 · Resin A · 40 MT |`
				]);
				const after = yield* admin.query.order_lines({
					name: 'row',
					where: { order: { eq: slipping } }
				});
				expect(after.rows.map(({ reserved }) => Number(reserved))).toEqual([0]);

				// Part 3: an administrator manually triggering `warnings` runs the full morning digest immediately
				yield* admin.run('warnings', {});
				const manual = yield* heard;
				expect(manual.who).toEqual(affected('anna 1', 'ben 1', 'leo 2', 'mia 2'));
				expect(under(manual.body(manual.who[0] ?? ''), LATE)).toHaveLength(1);
				expect(under(manual.body(manual.who[1] ?? ''), NO_DO)).toHaveLength(1);
			}
		})
);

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
					const held = (product_code: string, unit: string, reference: string) => ({
						product_code,
						warehouse: null,
						direction: 'out',
						unit,
						quantity: '5',
						orders: [{ reference, order_id: null, delivery_on: '2026-11-22', quantity: '5' }]
					});
					const holds = (...entries: ReturnType<typeof held>[]) =>
						t.syncs.write('source_stock_commitments.sync.kingdee', [
							{ $id: 'commitments', source: 'kingdee', observed_at: t.clock.now(), entries }
						]);
					yield* holds(held('NOT-HERE', 'kg', 'SO-1'), held('RESIN-A', 'box', 'SO-2'));
					t.clock.set('2026-10-10T00:00:30Z');
					const said = yield* heard;
					expect(said.who).toEqual(affected('admin 2'));
					const body = said.body(affected('admin 2')[0] ?? '');
					expect(body).toContain('| SO-1 | — | NOT-HERE |');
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
					yield* admin.update.orders([
						{ target: yield* t.target('orders', unplaced), set: { warehouse: null } }
					]);
					const draft = yield* sell(t, anna, '2', '2026-11-23');
					yield* inKingdee(t, draft, { status: 'draft' });
					const empty = yield* sell(t, anna, '3', '2026-11-24');
					yield* inKingdee(t, empty, { fid: '9002' });
					yield* fromKingdee(t, empty, { quantity: '0', net: '0', tax: '0', total: '0' });
					yield* heard;

					const number = yield* numbers(t, [late, unplaced, draft, empty]);
					const wrong = affected('anna 2', 'leo 3', 'mia 3', 'pat 1');
					t.clock.set('2026-10-11T00:00:30Z');
					const first = yield* heard;
					expect(first.who).toEqual(wrong);
					expect(under(first.body(wrong[3] ?? ''), 'Purchase overdue')).toEqual([
						`| ${number(late)} | \`PO\` \`pat\` | Meridian Materials | 2026-10-06 · Resin A · 60 MT |`
					]);
					const missing = under(first.body(wrong[0] ?? ''), 'Details missing')?.join('\n');
					for (const order of [unplaced, draft]) expect(missing).toContain(number(order));
					expect(missing).not.toContain(number(empty));
					t.clock.set('2026-10-12T00:00:30Z');
					expect((yield* heard).who).toEqual(wrong);

					// put right: nothing more is said of it
					yield* admin.update.orders([
						{ target: yield* t.target('orders', unplaced), set: { warehouse: WEST } }
					]);
					yield* move(t, late, '2026-10-20');
					t.clock.set('2026-10-13T00:00:30Z');
					expect((yield* heard).who).toEqual(affected('anna 1', 'leo 1', 'mia 1'));
				})
		);
	}
);
