import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { committed, held, type Caller } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import catalogue from '../src/i18n/+messages.js';
import { businessRows } from './business-source.js';
import { commissionRule, commissionSale, WEST } from './commission-kit.js';
import { bindKingdeeOwner, workspace, type T } from './kit.js';
import { setKingdeeOrder, sourceOrder, sourcePayment, sourceTransaction } from './synced-kit.js';
import { fixtureId } from './test-runtime.js';

type Reader = Pick<Caller, 'query'>;
const runsOf = (as: Reader) =>
	Effect.map(
		as.query({
			commission_runs: {
				fields: ['revision', 'number', 'kind', 'period', 'status'],
				order_by: [{ prepared_at: 'asc' }]
			}
		}),
		({ commission_runs }) => commission_runs.rows
	);
const money = (amount: string) => (Number(amount) === 0 ? '0' : amount);
/** What the last run says, a salesperson at a time, each line with its month and what it came to. */
const lastRun = Effect.fnUntraced(function* (as: Reader) {
	const { commission_runs } = yield* as.query({
		commission_runs: {
			fields: ['kind', 'period', 'status'],
			order_by: [{ prepared_at: 'desc' }],
			limit: 1,
			statements: {
				fields: [
					'owner',
					'currency',
					'invoices',
					'earned',
					'adjustments',
					'carried_in',
					'amount',
					'carried_out',
					'to_recover',
					'unresolved'
				]
			}
		}
	});
	const run = commission_runs.rows[0];
	if (!run) throw new Error('Expected a run');
	const { commission_lines } = yield* as.query({
		commission_lines: {
			where: { statement: { is: { run: { eq: run.id } } } },
			fields: ['statement', 'period', 'reference', 'reason', 'paid_before', 'amount'],
			order_by: [{ period: 'asc' }, { reference: 'asc' }, { amount: 'desc' }]
		}
	});
	return {
		kind: run.kind,
		period: run.period,
		status: run.status,
		statements: run.statements.map(({ id, ...figures }) => ({
			...figures,
			amount: money(figures.amount),
			carried_out: money(figures.carried_out),
			to_recover: money(figures.to_recover),
			lines: commission_lines.rows
				.filter(({ statement }) => statement === id)
				.map(({ period, reference, reason, paid_before, amount }) =>
					[period.slice(0, 7), reference, reason, paid_before, amount].filter((v) => v !== null)
				)
		}))
	};
});
type Start = { kind?: 'monthly' | 'off_cycle'; month?: PlainDate };
/** Lets everything that is due finish: what a change starts, a minute after it, and every step that follows. */
const quiet = Effect.fnUntraced(function* (t: T) {
	for (let step = 0; step < 60; step++) {
		// a run of commission may refuse to go on; any other run that fails still fails the test
		const stopped = yield* Effect.catchTag(Effect.as(t.run_due(), null), 'RunsFailed', (failed) =>
			failed.runs.every(({ automation }) => automation === 'commission_run')
				? Effect.succeed(failed.runs[0] ?? null)
				: Effect.fail(failed)
		);
		if (stopped) return stopped.error;
		if (yield* t.quiet('commission_run')) return 'prepared';
		t.clock.advance('20s');
	}
	throw new Error('The run never finished');
});
/** Starts a run and lets every step of it finish. */
const prepare = Effect.fnUntraced(function* (t: T, as: Caller, input: Start) {
	yield* quiet(t);
	yield* as.run('commission_run', input, Schema.Json);
	return yield* quiet(t);
});
/** One salesperson's order with an invoice of 15 October for each of `refs`: 500 kg, SGD 1,000, worth 105 of commission. */
const october = Effect.fnUntraced(function* () {
	// no Kingdee answers here: a batch's write to it would fail each time it is tried
	const t = yield* workspace({ links: null });
	yield* commissionRule(t);
	const { sales, own } = yield* commissionSale(t);
	yield* bindKingdeeOwner(t, fixtureId('sys_user', sales.id));
	const parent = yield* sourceOrder(t, own.order);
	const invoice = Effect.fnUntraced(function* (
		n: number,
		{ employee = '701', due_on = '2026-11-15' }: { employee?: string; due_on?: string } = {}
	) {
		const { id } = yield* sourceTransaction(t, own, parent, 'invoice', '500', {
			erp_id: `invoice:${n}`,
			reference: `INV-${n}`,
			employee,
			issued_on: '2026-10-15',
			due_on,
			total: '1000.00'
		});
		return id;
	});
	const lines = (n: number | readonly number[], over: Record<string, string> = {}) =>
		businessRows(
			t,
			'trade_lines',
			[n].flat().map((n) => ({
				external_code: `invoice:${n}:${n}`,
				direction: 'sales',
				kind: 'invoice',
				order: own.order,
				order_line: own.line,
				reference: `INV-${n}`,
				dated_on: '2026-10-15',
				unit: 'kg',
				quantity: '500',
				currency: 'SGD',
				net: '1000',
				tax: '0',
				...over
			}))
		);
	const bills = { 1: yield* invoice(1), 2: yield* invoice(2) };
	/** Kingdee names another employee on an invoice. */
	const sell = (n: 1 | 2, employee: string) => invoice(n, { employee });
	/** Kingdee gives an invoice another due date. */
	const due = (n: 1 | 2, due_on: string) => invoice(n, { due_on });
	/** Money for an invoice, the day it came; matched the same day unless said. */
	const pay = (n: 1 | 2, amount: string, on: string, over: Record<string, string | boolean> = {}) =>
		sourcePayment(t, parent, bills[n], amount, `R-${n}-${on}`, {
			allocations: [{ line: `invoice:${n}:${n}`, gross: '1000', amount }],
			received_on: on,
			settled_on: on,
			...over
		});
	const finance = yield* t.as(t.member(['finance'], { teams: ['finance'] }));
	const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
	const seller = yield* t.as(sales);
	/** The last run, closed by the commercial manager. */
	const close = Effect.fnUntraced(function* () {
		const run = (yield* runsOf(manager)).at(-1);
		if (!run) throw new Error('Expected a run');
		const target = yield* t.target('commission_runs', run.id);
		committed(
			yield* manager.act({ 'commission_runs.update': [{ target, set: { status: 'closed' } }] })
		).of('commission_runs');
		// a run after it is later than it
		t.clock.advance('1min');
	});
	return {
		t,
		own,
		parent,
		owner: fixtureId('sys_user', sales.id),
		lines,
		pay,
		sell,
		due,
		finance,
		manager,
		seller,
		close
	};
});
/** `count` months closed one after another from `first`, as a workspace that has run for years holds them. */
const closedMonths = Effect.fnUntraced(function* (t: T, first: string, count: number) {
	yield* t.db.write({
		text: `INSERT INTO commission_runs (id, number, kind, period, prepared_at)
			SELECT gen_random_uuid(), 'CLOSED-' || month::date, 'monthly', month::date, month + interval '1 month'
			FROM generate_series($1::timestamp, $1::timestamp + ($2::int - 1) * interval '1 month', interval '1 month') month`,
		params: [first, count]
	});
	for (const status of ['draft', 'closed'])
		yield* t.db.write({ text: 'UPDATE commission_runs SET status = $1', params: [status] });
});
const nothing = {
	currency: 'SGD',
	invoices: 0,
	earned: '0',
	adjustments: '0',
	carried_in: '0',
	amount: '0',
	carried_out: '0',
	to_recover: '0',
	unresolved: 0
};

it.live('a month is prepared by Finance, closed by a manager, and only then seen by sales', () =>
	Effect.gen(function* () {
		const s = yield* october();
		yield* s.lines(1);
		yield* s.pay(1, '600.00', '2026-10-20');
		// the second invoice's lines have not arrived
		yield* s.pay(2, '500.00', '2026-10-25');
		s.t.clock.set('2026-11-05T02:00:00Z');

		expect(yield* prepare(s.t, s.finance, {})).toBe(catalogue['errors.commission_first_month']);
		const month = PlainDate.make('2026-11-01');
		expect(yield* prepare(s.t, s.finance, { month })).toBe(
			catalogue['errors.commission_month_open']
		);
		expect(yield* prepare(s.t, s.finance, { kind: 'off_cycle' })).toBe(
			catalogue['errors.commission_none_closed']
		);
		yield* Effect.flip(s.seller.run('commission_run', {}, Schema.Json));

		// any day of the month names it
		expect(yield* prepare(s.t, s.finance, { month: PlainDate.make('2026-10-09') })).toBe(
			'prepared'
		);
		const drafted = {
			kind: 'monthly',
			period: '2026-10-01',
			status: 'draft',
			statements: [
				{
					...nothing,
					owner: s.owner,
					invoices: 1,
					earned: '63.00',
					amount: '63.00',
					unresolved: 1,
					lines: [
						['2026-10', 'INV-1', '63.00'],
						['2026-10', 'INV-2', 'receipt_unmatched']
					]
				}
			]
		};
		expect(yield* lastRun(s.finance)).toMatchObject(drafted);
		expect(yield* prepare(s.t, s.finance, {})).toBe(catalogue['errors.commission_draft_open']);
		expect(yield* runsOf(s.seller)).toEqual([]);

		// a change that makes no difference leaves it as it was looked over: gone through again, and not written
		const [draft] = yield* runsOf(s.finance);
		if (!draft) throw new Error('Expected a run');
		yield* bindKingdeeOwner(s.t, fixtureId('sys_user', s.t.member(['sales']).id), '702');
		expect(yield* quiet(s.t)).toBe('prepared');
		expect(yield* runsOf(s.finance)).toEqual([draft]);
		expect(yield* lastRun(s.finance)).toMatchObject(drafted);

		// Finance asks; the manager agrees; nothing shows to sales before that
		const request = held(
			yield* s.finance.act({
				'commission_runs.update': [
					{ target: yield* s.t.target('commission_runs', draft.id), set: { status: 'closed' } }
				]
			})
		);
		expect(yield* runsOf(s.seller)).toEqual([]);
		yield* s.manager.approvals.decide(request, { decision: 'approve' });
		expect(yield* runsOf(s.seller)).toMatchObject([{ status: 'closed', period: '2026-10-01' }]);
		expect(yield* lastRun(s.seller)).toMatchObject({ ...drafted, status: 'closed' });
		// every manager sees everyone's, whatever team they are in
		const apart = yield* s.t.as(s.t.member(['manager'], { teams: ['procurement'] }));
		expect(yield* lastRun(apart)).toMatchObject({ ...drafted, status: 'closed' });
		// a run that pays another salesperson nothing is not theirs to see
		expect(yield* runsOf(yield* s.t.as(s.t.member(['sales'], { teams: ['sales'] })))).toEqual([]);

		// closed is closed
		const target = yield* s.t.target('commission_runs', draft.id);
		for (const act of [
			{ 'commission_runs.update': [{ target, set: { note: 'later' } }] },
			{ 'commission_runs.delete': [{ target }] }
		] as const)
			yield* Effect.flip(s.finance.act(act));
		yield* s.pay(1, '100.00', '2026-10-21');
		expect(yield* quiet(s.t)).toBe('prepared');
		expect(yield* lastRun(s.seller)).toMatchObject({ ...drafted, status: 'closed' });
		// the next month has not ended
		expect(yield* prepare(s.t, s.finance, {})).toBe(catalogue['errors.commission_month_open']);
	})
);

it.live('what changes in a closed month is paid, or taken back, by the next run, once', () =>
	Effect.gen(function* () {
		const s = yield* october();
		yield* s.lines(1);
		yield* s.pay(1, '600.00', '2026-10-20');
		yield* s.pay(2, '500.00', '2026-10-25');
		s.t.clock.set('2026-11-05T02:00:00Z');
		yield* prepare(s.t, s.finance, { month: PlainDate.make('2026-10-01') });
		yield* s.close();

		// nothing has changed: a correction run finds only what still cannot be worked out
		expect(yield* prepare(s.t, s.finance, { kind: 'off_cycle' })).toBe('prepared');
		expect(yield* lastRun(s.finance)).toMatchObject({
			kind: 'off_cycle',
			statements: [
				{
					...nothing,
					unresolved: 1,
					lines: [['2026-10', 'INV-2', 'receipt_unmatched']]
				}
			]
		});
		const [, idle] = yield* runsOf(s.finance);
		if (!idle) throw new Error('Expected a run');
		committed(
			yield* s.finance.act({
				'commission_runs.delete': [{ target: yield* s.t.target('commission_runs', idle.id) }]
			})
		).of('commission_runs');

		// the late invoice lines arrive, more money and a refund come in November, and a manager agrees to an exception
		yield* s.lines(2);
		yield* s.pay(1, '400.00', '2026-11-14');
		yield* s.pay(1, '-200.00', '2026-11-25');
		yield* s.pay(2, '500.00', '2026-11-20');
		const exception = held(
			yield* s.finance.act({
				'commission_overrides.create': [
					{
						owner: s.owner,
						period: PlainDate.make('2026-10-31'),
						currency: 'SGD',
						amount: '25',
						reason: 'Trade fair bonus'
					}
				]
			})
		);
		yield* Effect.flip(
			s.finance.act({
				'commission_overrides.create': [
					{
						owner: s.owner,
						period: PlainDate.make('2026-09-30'),
						currency: 'SGD',
						amount: '25',
						reason: 'Before commission began'
					}
				]
			})
		);
		s.t.clock.set('2026-12-03T02:00:00Z');
		const november = {
			...nothing,
			owner: s.owner,
			invoices: 1,
			earned: '21.00',
			lines: [
				['2026-10', 'INV-2', '0.00', '52.50'],
				['2026-11', 'INV-1', '42.00'],
				['2026-11', 'INV-1', '-21.00'],
				// after 15 November, the day it was due
				['2026-11', 'INV-2', 'paid_late', '0.00']
			]
		};
		expect(yield* prepare(s.t, s.finance, {})).toBe('prepared');
		// an exception nobody agreed to yet pays nothing
		expect(yield* lastRun(s.finance)).toMatchObject({
			kind: 'monthly',
			period: '2026-11-01',
			status: 'draft',
			statements: [{ ...november, adjustments: '52.50', amount: '73.50' }]
		});
		yield* s.manager.approvals.decide(exception, { decision: 'approve' });
		// agreed to, it joins the draft by itself
		yield* quiet(s.t);
		expect((yield* lastRun(s.finance)).statements).toMatchObject([
			{
				...november,
				adjustments: '77.50',
				amount: '98.50',
				lines: [
					...november.lines.slice(0, 1),
					['2026-10', 'Trade fair bonus', '0.00', '25.00'],
					...november.lines.slice(1)
				]
			}
		]);
		yield* s.close();

		// October's first receipt was matched by mistake, and corrected twice: one line takes back the difference
		yield* s.pay(1, '500.00', '2026-10-20');
		yield* s.pay(1, '600.00', '2026-10-20', { active: false });
		expect(yield* prepare(s.t, s.finance, { kind: 'off_cycle' })).toBe('prepared');
		expect(yield* lastRun(s.finance)).toMatchObject({
			kind: 'off_cycle',
			period: '2026-11-01',
			status: 'draft',
			statements: [
				{
					...nothing,
					owner: s.owner,
					adjustments: '-63.00',
					// a statement never pays less than nothing
					carried_out: '-63.00',
					lines: [['2026-10', 'INV-1', '63.00', '-63.00']]
				}
			]
		});
		yield* s.close();

		// nothing was earned in December: what is owed waits, until the salesperson leaves
		s.t.clock.set('2027-01-04T02:00:00Z');
		expect(yield* prepare(s.t, s.finance, {})).toBe('prepared');
		const owing = { ...nothing, owner: s.owner, carried_in: '-63.00', lines: [] };
		expect((yield* lastRun(s.finance)).statements).toMatchObject([
			{ ...owing, carried_out: '-63.00' }
		]);
		const admin = yield* s.t.as(s.t.admin);
		committed(
			yield* admin.act({
				'sys_user.update': [
					{ target: yield* s.t.target('sys_user', s.owner), set: { active: false } }
				]
			})
		).of('sys_user');
		yield* quiet(s.t);
		expect((yield* lastRun(s.finance)).statements).toMatchObject([
			{ ...owing, to_recover: '63.00' }
		]);
	})
);

it.live('an open run follows every change; closed runs are put right by the next one', () =>
	Effect.gen(function* () {
		const s = yield* october();
		yield* s.lines([1, 2]);
		yield* s.pay(1, '1000.00', '2026-10-20');
		yield* s.pay(2, '1000.00', '2026-10-20');
		s.t.clock.set('2026-11-05T02:00:00Z');
		yield* prepare(s.t, s.finance, { month: PlainDate.make('2026-10-01') });
		const paid = Effect.map(lastRun(s.finance), ({ status, statements }) => [
			status,
			...statements.map(({ owner, amount, to_recover, carried_out }) => [
				owner,
				amount,
				carried_out,
				to_recover
			])
		]);
		expect(yield* paid).toEqual(['draft', [s.owner, '210.00', '0', '0']]);

		// invoice 2 was sold by a colleague: its commission is theirs, though the order is not
		const colleague = s.t.member(['sales'], { teams: ['sales'] });
		const other = fixtureId('sys_user', colleague.id);
		yield* bindKingdeeOwner(s.t, other, '702');
		yield* s.sell(2, '702');
		yield* quiet(s.t);
		const [status, ...both] = yield* paid;
		expect(status).toBe('draft');
		expect(new Set(both)).toEqual(
			new Set([
				[s.owner, '105.00', '0', '0'],
				[other, '105.00', '0', '0']
			])
		);

		// waiting for the manager, it is what was asked for; sent back, it catches up
		const [open] = yield* runsOf(s.finance);
		if (!open) throw new Error('Expected a run');
		const target = yield* s.t.target('commission_runs', open.id);
		const request = held(
			yield* s.finance.act({ 'commission_runs.update': [{ target, set: { status: 'closed' } }] })
		);
		yield* s.pay(1, '1000.00', '2026-10-20', { active: false });
		s.t.clock.advance('2min');
		yield* s.t.run_due();
		expect(yield* paid).toHaveLength(3);
		yield* s.manager.approvals.decide(request, { decision: 'reject', reason: 'One is wrong' });
		yield* quiet(s.t);
		expect(yield* paid).toEqual(['draft', [other, '105.00', '0', '0']]);
		yield* s.close();

		// the invoice goes back to the first salesperson, and October's rate turns out to have been twice as high
		yield* s.sell(2, '701');
		const admin = yield* s.t.as(s.t.admin);
		const { commission_rules } = yield* admin.query({ commission_rules: { fields: ['revision'] } });
		committed(
			yield* admin.act({
				'commission_rules.update': commission_rules.rows.map((rule) => ({
					target: rule,
					set: { amount_expression: 'net * decimal("0.2")' }
				}))
			})
		).of('commission_rules');
		yield* prepare(s.t, s.finance, { kind: 'off_cycle' });
		const [, ...moved] = yield* paid;
		expect(new Set(moved)).toEqual(
			new Set([
				[s.owner, '200.00', '0', '0'],
				[other, '0', '-105.00', '0']
			])
		);
		yield* s.close();
		// and that is all of it: nothing is paid twice
		yield* prepare(s.t, s.finance, { kind: 'off_cycle' });
		expect(yield* paid).toEqual(['draft', [other, '0', '-105.00', '0']]);
	})
);

it.live('whatever commission is counted from, a change to it reaches the open run by itself', () =>
	Effect.gen(function* () {
		const s = yield* october();
		const admin = yield* s.t.as(s.t.admin);
		yield* s.lines([1, 2]);
		yield* s.pay(1, '1000.00', '2026-10-20');
		yield* s.pay(2, '1000.00', '2026-10-20');
		s.t.clock.set('2026-11-05T02:00:00Z');
		yield* prepare(s.t, s.finance, { month: PlainDate.make('2026-10-01') });
		const says = Effect.map(lastRun(s.finance), ({ status, statements }) => [
			status,
			...statements.map(({ amount, unresolved }) => [amount, unresolved])
		]);
		const { pricing_floors, user_profiles, warehouses, orders } = yield* admin.query({
			pricing_floors: { fields: ['id'] },
			user_profiles: { where: { user_id: { eq: s.owner } }, fields: ['id'] },
			warehouses: {
				where: { id: { eq: WEST } },
				fields: ['external_code', 'source_number', 'name', 'group_name', 'active']
			},
			orders: { where: { id: { eq: s.own.order } }, fields: ['source_order_key'] }
		});
		const [floor, profile, west, order] = [
			pricing_floors.rows[0],
			user_profiles.rows[0],
			warehouses.rows[0],
			orders.rows[0]
		];
		if (!floor || !profile || !west || !order) throw new Error('Expected the fixture rows');
		const price = Effect.fnUntraced(function* (floor_price: string) {
			const target = yield* s.t.target('pricing_floors', floor.id);
			yield* admin.act({ 'pricing_floors.update': [{ target, set: { floor_price } }] });
		});
		const employee = Effect.fnUntraced(function* (kingdee_employee_id: string) {
			const target = yield* s.t.target('user_profiles', profile.id);
			yield* admin.act({ 'user_profiles.update': [{ target, set: { kingdee_employee_id } }] });
		});
		const twin = s.t.member(['sales'], { teams: ['sales'] });
		const second = bindKingdeeOwner(s.t, fixtureId('sys_user', twin.id));
		const switchedOff = Effect.gen(function* () {
			const target = yield* s.t.target('sys_user', fixtureId('sys_user', twin.id));
			yield* admin.act({ 'sys_user.update': [{ target, set: { active: false } }] });
		});
		const region = ({ id: _, ...warehouse }: typeof west, group_code: string) =>
			businessRows(s.t, 'warehouses', [{ ...warehouse, group_code }]);
		const both = ['draft', ['210.00', 0]];
		const neither = ['draft', ['0', 2]];
		expect(yield* says).toEqual(both);
		for (const [what, change, then] of [
			['a minimum price', price('1.5'), ['draft', ['110.00', 0]]],
			['the minimum price again', price('1'), both],
			['the region of a warehouse', region(west, 'EAST'), neither],
			['the region again', region(west, 'WEST'), both],
			['whose Kingdee employee it is', employee('799'), neither],
			['the employee again', employee('701'), both],
			['a second login of the same employee', second, neither],
			['that login switched off', switchedOff, both],
			['an order voided', setKingdeeOrder(s.t, order.source_order_key ?? '', 'void'), ['draft']],
			['the order restored', setKingdeeOrder(s.t, order.source_order_key ?? '', 'issued'), both],
			[
				'an invoice falling due before its money came',
				s.due(1, '2026-10-19'),
				['draft', ['105.00', 0]]
			],
			['its due date again', s.due(1, '2026-11-15'), both]
		] as const) {
			yield* change;
			expect(yield* quiet(s.t), what).toBe('prepared');
			expect(yield* says, what).toEqual(then);
		}
	})
);

it.live(
	'years of closed months are gone through to the end, a few a step, whatever changes on the way',
	() =>
		Effect.gen(function* () {
			const s = yield* october();
			yield* s.lines([1, 2]);
			yield* s.pay(1, '1000.00', '2026-10-20');
			// closed years ago, before the first invoice: they pay nothing, and are gone through all the same
			yield* closedMonths(s.t, '2022-01-01', 57);
			s.t.clock.set('2026-11-05T02:00:00Z');
			yield* s.finance.run('commission_run', {}, Schema.Json);
			for (let step = 0; step < 5; step++) {
				s.t.clock.advance('20s');
				yield* s.t.run_due();
			}
			// halfway, another invoice is paid
			expect(yield* s.t.quiet('commission_run')).toBe(false);
			yield* s.pay(2, '1000.00', '2026-10-20');
			expect(yield* quiet(s.t)).toBe('prepared');
			expect(yield* lastRun(s.finance)).toMatchObject({
				period: '2026-10-01',
				status: 'draft',
				statements: [{ owner: s.owner, amount: '210.00' }]
			});
		})
);
