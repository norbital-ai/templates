// What customers owe and suppliers are owed: how the entries of an account add up on a day, how the feed keeps them,
// and who may see them.
import { describe, expect, it } from '@effect/vitest';
import { PlainDate, type QueryRow } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import type { SqlRow } from '../src/integration/kingdee/polling.js';
import {
	accountTotals,
	accountsRead,
	accrualsOn,
	agedAccounts,
	agedEntries,
	agingBucket,
	agingBuckets,
	openInvoices,
	overdueBuckets
} from '../src/lib/reports/accounts.js';
import { creditPositions, overLimits } from '../src/lib/reports/credit.js';
import { kingdeeFixture } from './kingdee-fixture.js';
import { CUSTOMER, SUPPLIER, confirm, draft, workspace } from './kit.js';
import { sourceOrder } from './synced-kit.js';
import { firstRow, fixtureId, ledgerId } from './test-runtime.js';

type Entry = QueryRow<'account_entries', 'aging'>;
const TODAY = PlainDate.make('2026-11-22');
const ledger = { id: ledgerId('ledger'), revision: 1, name: 'Ledger' };
const customer = (name: string, related_party = false) => ({
	id: fixtureId('parties', name),
	revision: 1,
	name,
	related_party
});
const entry = (code: string, remaining: string, over: Partial<Entry> = {}): Entry => ({
	id: fixtureId('account_entries', code),
	revision: 1,
	external_code: code,
	direction: 'sales',
	kind: 'invoice',
	reference: `INV-${code}`,
	dated_on: PlainDate.make('2026-10-01'),
	due_on: PlainDate.make('2026-10-15'),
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
	source: ledger,
	party: customer('A'),
	order: null,
	...over
});
const note = (code: string, amount: string, over: Partial<Entry> = {}) =>
	entry(code, `-${amount}`, { dated_on: PlainDate.make('2026-11-01'), ...over });
const receipt = (code: string, amount: string, over: Partial<Entry> = {}) =>
	entry(code, amount, { kind: 'receipt', due_on: null, ...over });
const order = (name: string) => ({
	id: fixtureId('orders', name),
	revision: 1,
	number: name,
	owner: fixtureId('sys_user', 'seller'),
	owner_name: 'Sample Seller'
});
const day = (value: string) => PlainDate.unsafe(value);
/** What is left of each invoice. */
const left = (entries: readonly Entry[], on = TODAY) =>
	Object.fromEntries(
		agedEntries(entries, on).flatMap((row) =>
			row.balance === null ? [] : [[row.code, Number(row.left)]]
		)
	);

describe('what is left of an invoice', () => {
	const estimate = { dated_on: day('2026-10-31'), due_on: day('2026-10-31') };
	const vat = (on: string) => ({ dated_on: day(on), due_on: day('2026-12-12'), standalone: true });
	const cases: readonly (readonly [string, readonly Entry[], Record<string, number>])[] = [
		[
			'a credit note is taken off the invoice it reverses, not the oldest',
			[
				entry('100', '500', { due_on: day('2026-08-30') }),
				entry('200', '300', { due_on: day('2026-12-05') }),
				note('201', '300', { reverses: '200', dated_on: day('2026-11-10') })
			],
			{ 100: 500, 200: 0 }
		],
		[
			'nor an invoice of the same amount entered by hand',
			[
				entry('300', '500', { dated_on: day('2026-09-01') }),
				note('301', '500', { reverses: '300', dated_on: day('2026-10-01') }),
				entry('302', '500', vat('2026-10-10'))
			],
			{ 300: 0, 302: 500 }
		],
		[
			'the reversal of a month-end estimate goes to the VAT invoice that replaced it',
			[
				entry('10', '400', { due_on: day('2026-09-01') }),
				entry('20', '250', estimate),
				note('21', '250', { reverses: '20' }),
				entry('22', '250', vat('2026-11-12'))
			],
			{ 10: 400, 20: 250, 22: 0 }
		],
		[
			'or to the several that add up to it, after every reversal with one of its own amount',
			[
				note('401', '300', { reverses: '901' }),
				note('402', '100', { reverses: '902' }),
				entry('403', '120', vat('2026-11-05')),
				entry('404', '180', vat('2026-11-06')),
				entry('405', '100', vat('2026-11-07'))
			],
			{ 403: 0, 404: 0, 405: 0 }
		],
		[
			'two of one amount leave it on the estimate',
			[
				entry('500', '200', estimate),
				note('501', '200', { reverses: '500' }),
				entry('502', '200', vat('2026-11-06')),
				entry('503', '200', vat('2026-11-07'))
			],
			{ 500: 0, 502: 200, 503: 200 }
		],
		[
			'a credit note of an order is taken off that order',
			[
				entry('60', '200', { due_on: day('2026-08-01'), order: order('SO-A') }),
				entry('61', '150', { due_on: day('2026-11-30'), order: order('SO-B') }),
				note('62', '150', { order: order('SO-B') })
			],
			{ 60: 200, 61: 0 }
		],
		[
			'receipts pay the oldest due first, an undated invoice last, and a refund owes it back',
			[
				entry('1', '10', { due_on: null }),
				entry('10', '100', { due_on: day('2026-11-01') }),
				entry('2', '40', { due_on: day('2026-11-01') }),
				receipt('11', '55'),
				note('12', '20'),
				entry('15', '50', { party: customer('refunded') }),
				receipt('16', '-10', { party: customer('refunded') }),
				entry('18', '10', { party: customer('ahead') }),
				receipt('19', '20', { party: customer('ahead') })
			],
			{ 1: 10, 10: 65, 2: 0, 15: 50, 18: 0 }
		]
	];
	it.each(cases)('%s', (_name, entries, expected) => expect(left(entries)).toEqual(expected));

	it('on a past day, what was settled since is still on it, and Kingdee says which invoice a note paid', () => {
		const settled = (amount: string) => ({
			settlements: [{ on: day('2026-10-31'), amount }],
			dated_on: day('2026-10-05')
		});
		const entries = [
			entry('50', '1000', { dated_on: day('2026-08-01'), due_on: day('2026-08-15') }),
			entry('51', '0', { ...settled('120'), due_on: day('2026-11-05') }),
			entry('52', '0', { ...settled('80'), due_on: day('2026-11-12') }),
			note('53', '0', {
				...settled('-200'),
				remaining: '0',
				offsets: [
					{ on: day('2026-10-31'), against: '51', amount: '120' },
					{ on: day('2026-10-31'), against: '52', amount: '80' }
				]
			})
		];
		expect(left(entries, day('2026-10-15'))).toEqual({ 50: 1000, 51: 0, 52: 0 });
		expect(left(entries, day('2026-10-31'))).toEqual({ 50: 1000 });
	});

	it('as invoiced, nothing is taken off', () => {
		const rows = agedEntries([entry('1', '100'), receipt('2', '30')], TODAY, true);
		expect(rows.map((row) => [row.left, row.applied, row.unapplied])).toEqual([
			['100.00', null, null],
			[null, null, '30.00']
		]);
		expect(agedAccounts(rows)[0]).toMatchObject({ owed: '70.00', '31_60': '100.00' });
	});
});

it('an open invoice names what was taken off it, the oldest receipts first, and whose it is', () => {
	const rows = agedEntries(
		[
			entry('1', '100', { due_on: day('2026-08-01'), order: order('SO-A'), staff_name: 'Other' }),
			entry('2', '80', { due_on: day('2026-11-10'), staff_name: 'Ledger Seller' }),
			entry('3', '60', { due_on: null }),
			entry('4', '50', { due_on: day('2026-12-01') }),
			note('5', '30', { reverses: '2' }),
			// the refund takes its 15 back from the later receipt
			receipt('6', '-15', { dated_on: day('2026-11-02') }),
			receipt('7', '70', { dated_on: day('2026-10-20') }),
			receipt('8', '55', { dated_on: day('2026-11-05') }),
			entry('9', '999', { party: customer('B') })
		],
		TODAY
	);
	const key = `${fixtureId('parties', 'A')}:CNY`;
	expect(
		openInvoices(rows, new Set([key])).map((row) => [
			row.code,
			row.staff_name,
			row.days_overdue,
			row.bucket,
			row.left,
			row.taken.map(({ reference, amount }) => `${reference} ${amount}`)
		])
	).toEqual([
		['2', 'Ledger Seller', 12, '1_30', '40.00', ['INV-5 30.00', 'INV-8 10.00']],
		['4', null, null, 'not_due', '50.00', []],
		['3', null, null, 'undated', '60.00', []]
	]);
	// the oldest is paid whole, and an order says who sold it before the ledger does
	expect(rows.find(({ code }) => code === '1')).toMatchObject({
		left: null,
		staff_name: 'Sample Seller',
		taken: [
			{ reference: 'INV-7', amount: '70.00' },
			{ reference: 'INV-8', amount: '30.00' }
		]
	});
});

it('an age runs from the due date, and a balance without one has none', () => {
	const ages = [0, 1, 30, 31, 60, 61, 90, 91].map((days) =>
		agingBucket(PlainDate.addDays(TODAY, -days), TODAY)
	);
	expect(ages).toEqual(['not_due', '1_30', '1_30', '31_60', '31_60', '61_90', '61_90', 'over_90']);
	expect(agingBucket(null, TODAY)).toBe('undated');
});

it('an account over its limit or overdue past 30, 60 or 90 days is told apart, and one at nothing is left out', () => {
	const owes = (name: string, late: number, amount: string) =>
		entry(`${name.charCodeAt(0)}${late}`, amount, {
			party: customer(name, name === 'C'),
			due_on: PlainDate.addDays(TODAY, -late)
		});
	const accounts = agedAccounts(
		agedEntries(
			[
				owes('A', 30, '10'),
				owes('B', 31, '30'),
				owes('C', 61, '40'),
				owes('D', 91, '5'),
				owes('E', 91, '7'),
				receipt('99', '7', { party: customer('E') })
			],
			TODAY
		),
		new Map([[`${fixtureId('parties', 'A')}:CNY`, '7.00']])
	);
	expect(
		accounts.map(({ party_name, owed, oldest_overdue, related_party }) => [
			party_name,
			owed,
			oldest_overdue,
			related_party
		])
	).toEqual([
		['C', '40.00', 61, true],
		['B', '30.00', 31, false],
		['A', '10.00', 30, false],
		['D', '5.00', 91, false]
	]);
	expect(Object.fromEntries(accounts.map((row) => [row.party_name, row.concerns]))).toEqual({
		A: [{ kind: 'over_limit', amount: '7.00', currency: 'CNY' }],
		B: [{ kind: 'overdue', past: 30, days: 31 }],
		C: [{ kind: 'overdue', past: 60, days: 61 }],
		D: [{ kind: 'overdue', past: 90, days: 91 }]
	});
});

it('whatever is taken off what, an account comes to its invoices less its credits: no amount is lost or made', () => {
	let seed = 0x5eed1234;
	const pick = (max: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % max;
	const cents = (max: number) => `${1 + pick(max)}.${String(pick(100)).padStart(2, '0')}`;
	const sum = (values: readonly (string | null)[]) =>
		BigDecimal.sumAll(values.map((value) => BigDecimal.fromStringUnsafe(value ?? '0')));
	for (let trial = 0; trial < 300; trial++) {
		const on = PlainDate.addDays(TODAY, -pick(60));
		const some = (): Partial<Entry> => ({
			dated_on: PlainDate.addDays(TODAY, -60 - pick(60)),
			due_on: pick(5) === 0 ? null : PlainDate.addDays(TODAY, 30 - pick(200)),
			order: pick(2) === 0 ? order(`SO-${pick(2)}`) : null,
			standalone: pick(3) === 0,
			settlements:
				pick(3) === 0 ? [{ on: PlainDate.addDays(TODAY, -pick(60)), amount: '7.50' }] : []
		});
		const entries = [
			...Array.from({ length: 1 + pick(5) }, (_, i) => entry(String(1000 + i), cents(500), some())),
			...Array.from({ length: pick(4) }, (_, i) =>
				note(String(2000 + i), cents(400), {
					...some(),
					settlements: [],
					reverses: pick(2) === 0 ? String(1000 + pick(6)) : null,
					offsets:
						pick(3) === 0
							? [{ on: TODAY, against: String(1000 + pick(6)), amount: cents(200) }]
							: null
				})
			),
			...Array.from({ length: pick(3) }, (_, i) =>
				receipt(String(3000 + i), `${pick(2) === 0 ? '-' : ''}${cents(300)}`, {
					dated_on: PlainDate.addDays(TODAY, -60 - pick(60))
				})
			)
		];
		// counted by hand: what is left now, and what was settled after the day
		const net = entries.reduce((total, one) => {
			const then = sum([
				one.remaining,
				...one.settlements.filter((part) => part.on > on).map((part) => part.amount)
			]);
			return one.kind === 'receipt'
				? BigDecimal.subtract(total, then)
				: BigDecimal.sum(total, then);
		}, BigDecimal.fromBigInt(0n));
		const aged = agedEntries(entries, on);
		const [account] = agedAccounts(aged);
		expect(
			BigDecimal.equals(
				BigDecimal.subtract(sum([account?.owed ?? null]), sum([account?.in_credit ?? null])),
				net
			)
		).toBe(true);
		expect(
			BigDecimal.equals(
				sum([...agingBuckets.map((age) => account?.[age] ?? null), account?.unaged ?? null]),
				sum([account?.owed ?? null])
			)
		).toBe(true);
		// what is overdue is its ages, and the overdue invoices behind it
		const late = account
			? openInvoices(aged, new Set([account.key])).filter((row) => row.days_overdue !== null)
			: [];
		for (const parts of [
			overdueBuckets.map((age) => account?.[age] ?? null),
			late.map((row) => row.left)
		])
			expect(BigDecimal.equals(sum(parts), sum([account?.overdue ?? null]))).toBe(true);
		expect(account?.overdue_invoices ?? 0).toBe(late.length);
		for (const row of aged)
			expect(
				BigDecimal.equals(sum(row.taken.map(({ amount }) => amount)), sum([row.applied]))
			).toBe(true);
		for (const row of aged) expect(Number(row.left ?? 0)).toBeGreaterThanOrEqual(0);
	}
});

it('credit puts what a customer owes beside their limit, the held and the most overdue first', () => {
	const limit = (name: string, credit_limit: string | null, credit_used: string, held = false) => ({
		id: fixtureId('credit_snapshots', name),
		revision: 1,
		currency: 'CNY' as const,
		credit_limit,
		credit_used,
		credit_hold: held,
		party: customer(name)
	});
	const snapshots: readonly QueryRow<'credit_snapshots', 'standing'>[] = [
		limit('A', '100.00', '130.00'),
		limit('B', null, '0.00'),
		limit('C', '50.00', '20.00', true)
	];
	const accounts = agedAccounts(
		agedEntries(
			[
				entry('1', '100'),
				entry('3', '30', { due_on: day('2026-11-20') }),
				entry('2', '40', { party: customer('D', true), due_on: day('2026-12-01') }),
				// a trifle, however old, is not looked at before a large balance
				entry('4', '0.10', { party: customer('E'), due_on: day('2018-12-26') })
			],
			TODAY
		),
		overLimits(snapshots)
	);
	expect(accounts[0]?.concerns).toContainEqual({
		kind: 'over_limit',
		amount: '30.00',
		currency: 'CNY'
	});
	const positions = creditPositions(snapshots, accounts);
	// B owes nothing and has used nothing
	expect(positions).toMatchObject([
		{ party_name: 'C', reasons: ['held'], owed: null, credit_available: '30.00' },
		{
			party_name: 'A',
			reasons: ['over_limit', 'overdue'],
			owed: '130.00',
			over_limit: '30.00',
			overdue: '130.00',
			'1_30': '30.00',
			'31_60': '100.00',
			'61_90': null,
			over_90: null,
			overdue_invoices: 2
		},
		{
			party_name: 'E',
			reasons: ['overdue'],
			overdue: '0.10',
			over_90: '0.10',
			overdue_invoices: 1
		},
		{ party_name: 'D', reasons: [], owed: '40.00', overdue: null, related_party: true }
	]);
	// and every age is the one Receivables aging gives the same customer
	for (const position of positions) {
		const account = accounts.find(({ key }) => key === position.key);
		for (const age of overdueBuckets) expect(position[age]).toBe(account?.[age] ?? null);
	}
	expect(accountTotals(positions, ['owed', 'overdue'])).toEqual([
		{
			currency: 'CNY',
			accounts: 4,
			figures: [
				{ field: 'owed', value: '170.10' },
				{ field: 'overdue', value: '130.10' }
			]
		}
	]);
});

/** A Kingdee that answers with its months' sums and with the entries of the months asked for. */
const kingdee = () => {
	const fixture = kingdeeFixture();
	const state: {
		rows: readonly (SqlRow & { readonly side: 'sales' | 'purchasing' })[];
		accruals: readonly { readonly month: string; readonly amount: string }[];
		strange: number;
		asked: string[];
	} = { rows: [], accruals: [], strange: 0, asked: [] };
	return {
		fixture,
		state,
		request: (op: Parameters<typeof fixture.request>[0]) => {
			const stmt = op.op === 'call' ? String(op.arguments.stmt) : '';
			const after = op.op === 'call' ? String(op.arguments.after ?? '') : '';
			if (stmt.includes('kingdee-accounts-checkpoint')) {
				const months = Map.groupBy(
					state.rows,
					(row) => `${row.side}:${String(row.dated_on).slice(0, 7)}`
				);
				return Effect.succeed({
					rows: [
						{
							__key: 'accounts',
							strange: String(state.strange),
							months: JSON.stringify([
								...[...months].map(([key, held]) => ({
									book: key.split(':')[0],
									month: key.split(':')[1],
									n: held.length,
									q: held.reduce((sum, row) => sum + Number(row.remaining), 0)
								})),
								...state.accruals.map(({ month, amount }) => ({
									book: 'accrual',
									month,
									n: 1,
									q: amount
								}))
							])
						}
					]
				});
			}
			const months = [...stmt.matchAll(/'(\d{4}-\d{2})'/g)].map(([, month]) => month);
			if (stmt.includes('/* kingdee-accruals */'))
				return Effect.succeed({
					rows: state.accruals
						.filter(({ month }) => months.includes(month) && month > after)
						.map((row) => ({ __key: row.month, ...row }))
				});
			if (!stmt.includes('/* kingdee-accounts-entries */')) return fixture.request(op);
			const side = stmt.includes('dbo.ICSaleEntry') ? 'sales' : 'purchasing';
			state.asked.push(`${side}:${months.join('+')}`);
			return Effect.succeed({
				rows: state.rows.filter(
					(row) =>
						row.side === side &&
						months.includes(String(row.dated_on).slice(0, 7)) &&
						String(row.__key) > after
				)
			});
		}
	};
};
const sent = (
	side: 'sales' | 'purchasing',
	code: string,
	remaining: string,
	over: SqlRow = {}
): SqlRow & { readonly side: 'sales' | 'purchasing' } => ({
	side,
	__key: code.padStart(20, '0'),
	entry: code,
	type: side === 'sales' ? '3' : '4',
	party: side === 'sales' ? 'C-101' : 'V-101',
	reference: `INV-${code}`,
	dated_on: '2026-09-10',
	due_on: '2026-10-10',
	staff_name: null,
	settlement: null,
	settlement_code: null,
	delivered_on: '2026-09-09',
	order: null,
	remaining,
	reverses: null,
	standalone: false,
	settlements: null,
	offsets: null,
	...over
});

it.live('a month of the accounts is read when its sums move, and no other', () =>
	Effect.gen(function* () {
		const source = kingdee();
		const t = yield* workspace({ source: source.request });
		const as = yield* t.as(t.admin);
		const config = source.fixture.configuration();
		const configure = (set: Record<string, unknown>) =>
			as.update.sys_integration([
				{
					target: { id: fixtureId('sys_integration', 'kingdee') },
					set: { configuration: { ...config, ...set } }
				}
			]);
		const held = () =>
			as.query
				.account_entries({
					name: 'default',
					order_by: 'external_code',
					limit: 50,
					omit: ['source', 'settlement', 'order']
				})
				.pipe(Effect.map((account_entries) => account_entries.rows));
		source.state.rows = [
			sent('sales', '501', '70.5', {
				settlements: '[{"on":"2026-10-02","amount":"30.00"}]',
				due_on: null,
				staff_name: 'Ledger\tSeller',
				settlement: 'Probe net 30',
				settlement_code: 'PROBE-NET30'
			}),
			sent('sales', '502', '-20', { dated_on: '2026-10-01', reverses: '501', type: '3' }),
			sent('sales', '503', '5', { dated_on: '2026-10-03', type: '5', due_on: null }),
			sent('purchasing', '601', '90', { type: '2' })
		];
		source.state.accruals = [
			{ month: '2026-09', amount: '10' },
			{ month: '2026-10', amount: '44.4' }
		];
		// not asked for: nothing is read
		yield* t.pull('account_entries');
		expect(source.state.asked).toEqual([]);

		yield* configure({
			receivablesAccount: config.writeAccount,
			payablesAccount: config.writeAccount,
			receivablesExcludedContacts: '',
			settlementRules: '{"PROBE-NET30":{"creditDays":30,"fromMonthEnd":false}}'
		});
		yield* t.pull('account_entries');
		expect(yield* held()).toMatchObject([
			{
				external_code: '501',
				direction: 'sales',
				kind: 'invoice',
				party: { id: CUSTOMER },
				remaining: '70.50',
				settled_on: '2026-10-02',
				// no plan: thirty days from the delivery
				due_on: '2026-10-09',
				staff_name: 'Ledger Seller'
			},
			{
				external_code: '502',
				staff_name: null,
				kind: 'invoice',
				remaining: '-20.00',
				reverses: '501'
			},
			{ external_code: '503', kind: 'receipt', due_on: null },
			{ external_code: '601', kind: 'expense', party: { id: SUPPLIER }, due_on: '2026-10-10' },
			{ external_code: 'accrual:2026-09', kind: 'accrual', party: null },
			{ external_code: 'accrual:2026-10', remaining: '44.40' }
		]);
		const on = (value: string, direction: 'sales' | 'purchasing' = 'sales') =>
			Effect.map(as.query.account_entries(accountsRead(direction, day(value))), ({ rows }) => rows);
		// the day before its receipt an invoice was whole, and the credit note was not written yet
		expect(left(yield* on('2026-09-30'), day('2026-09-30'))).toEqual({ 501: 100.5 });
		expect(agedAccounts(agedEntries(yield* on('2026-10-31'), day('2026-10-31')))).toMatchObject([
			{ owed: '45.50', '1_30': '45.50' }
		]);
		expect(accrualsOn(yield* on('2026-10-15', 'purchasing'))).toEqual([
			{ currency: 'CNY', month: '2026-10', amount: '44.40' }
		]);

		source.state.asked = [];
		yield* t.pull('account_entries');
		expect(source.state.asked).toEqual([]);

		// the invoice is paid, the credit note taken off: only their months are read, and what is gone leaves
		source.state.rows = [
			sent('sales', '501', '0', { settlements: '[{"on":"2026-10-20","amount":"100.50"}]' }),
			sent('sales', '503', '5', { dated_on: '2026-10-03', type: '5', due_on: null }),
			sent('purchasing', '601', '90', { type: '2' })
		];
		yield* t.pull('account_entries');
		expect(source.state.asked).toEqual(['sales:2026-10+2026-09']);
		expect(
			(yield* held()).map(({ external_code, remaining }) => [external_code, remaining])
		).toEqual([
			['501', '0.00'],
			['503', '5.00'],
			['601', '90.00'],
			['accrual:2026-09', '10.00'],
			['accrual:2026-10', '44.40']
		]);

		// an entry of a party that is not here yet is not kept out of sight: its month is asked for again, and said so
		source.state.rows = [...source.state.rows, sent('sales', '504', '8', { party: 'NEW-1' })];
		const health = () =>
			Effect.map(
				as.query.sys_integration({
					name: 'default',
					where: { id: { eq: fixtureId('sys_integration', 'kingdee') } }
				}),
				(sys_integration) => JSON.stringify(firstRow(sys_integration.rows).status)
			);
		yield* t.pull('account_entries');
		source.state.asked = [];
		yield* t.pull('account_entries');
		expect(source.state.asked).toEqual(['sales:2026-09']);
		expect(yield* health()).toContain('not here yet');
		// a balance of a kind the report does not know is never left out silently
		source.state.rows = source.state.rows.filter((row) => row.entry !== '504');
		source.state.strange = 2;
		yield* t.pull('account_entries');
		expect(yield* health()).toContain('2 Kingdee balances or settlements');

		// a pre-cutover order below the workspace's lowest synced FInterID checkpoints without looping,
		// while a missing order at or above the cutover floor still waits
		source.state.strange = 0;
		const sale = yield* draft(t, 'sales', undefined, '2026-10-05');
		yield* t.db.write({
			text: `UPDATE orders SET linked = true, kingdee = '{"fid":"9001","reference":"SO-9001","version":"000","status":"issued","closed":false,"exchange_rate":"1"}'::jsonb WHERE id = $1`,
			params: [sale.order]
		});
		source.state.rows = [
			...source.state.rows,
			sent('sales', '505', '12', { dated_on: '2025-08-10', order: '5000' })
		];
		yield* t.pull('account_entries');
		source.state.asked = [];
		yield* t.pull('account_entries');
		expect(source.state.asked).toEqual([]);
		expect(yield* health()).toContain('"state":"ready"');

		source.state.rows = [
			...source.state.rows,
			sent('sales', '506', '15', { dated_on: '2026-10-12', order: '9002' })
		];
		yield* t.pull('account_entries');
		source.state.asked = [];
		yield* t.pull('account_entries');
		expect(source.state.asked).toEqual(['sales:2026-10']);
		expect(yield* health()).toContain('not here yet');

		// once newer orders have synced well past an older missing FInterID (e.g. a backdated
		// pre-cutover or deleted order), that historical month checkpoints while a recent
		// interleaved FInterID near the head still waits
		const recent = yield* draft(t, 'sales', undefined, '2026-12-28');
		yield* t.db.write({
			text: `UPDATE orders SET linked = true, kingdee = '{"fid":"9500","reference":"SO-9500","version":"000","status":"issued","closed":false,"exchange_rate":"1"}'::jsonb WHERE id = $1`,
			params: [recent.order]
		});
		yield* t.pull('account_entries');
		source.state.asked = [];
		yield* t.pull('account_entries');
		expect(source.state.asked).toEqual([]);
		expect(yield* health()).toContain('"state":"ready"');

		source.state.rows = [
			...source.state.rows,
			sent('sales', '507', '18', { dated_on: '2026-12-27', order: '9495' })
		];
		yield* t.pull('account_entries');
		source.state.asked = [];
		yield* t.pull('account_entries');
		expect(source.state.asked).toEqual(['sales:2026-12']);
		expect(yield* health()).toContain('not here yet');
	})
);

it.effect('each role sees the accounts its work needs', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const as = yield* t.as(t.admin);
		const sales = t.member(['sales']);
		const own = yield* draft(t, 'sales', fixtureId('sys_user', sales.id));
		const others = yield* draft(t);
		const bought = yield* draft(t, 'purchasing');
		for (const { order: id } of [own, others, bought]) {
			yield* confirm(t, id);
			yield* sourceOrder(t, id);
		}
		const row = (external_code: string, over: Record<string, unknown>) => ({
			source: 'kingdee',
			external_code,
			direction: 'sales',
			kind: 'invoice',
			party: CUSTOMER,
			reference: external_code,
			dated_on: '2026-10-01',
			due_on: '2026-10-05',
			currency: 'CNY',
			remaining: '10.00',
			settlements: [],
			...over
		});
		yield* t.syncs.write('account_entries.sync.kingdee', [
			row('own', { order: own.order }),
			row('another', { order: others.order }),
			row('receipt', { kind: 'receipt', due_on: null }),
			row('bought', { direction: 'purchasing', party: SUPPLIER, order: bought.order }),
			row('expense', { direction: 'purchasing', party: SUPPLIER, kind: 'expense' })
		]);
		const seen = (policies: readonly string[]) =>
			Effect.gen(function* () {
				const reader = yield* t.as(
					policies.length === 1 && policies[0] === 'sales' ? sales : t.member([...policies])
				);
				const account_entries = yield* reader.query.account_entries({
					name: 'row',
					order_by: 'external_code',
					limit: 20
				});
				return account_entries.rows.map(({ external_code }) => external_code);
			});
		const all = ['another', 'bought', 'expense', 'own', 'receipt'];
		expect(yield* seen(['manager'])).toEqual(all);
		expect(yield* seen(['finance'])).toEqual(all);
		expect(yield* seen(['sales'])).toEqual(['own']);
		expect(yield* seen(['procurement'])).toEqual(['bought']);
		expect((yield* Effect.exit(seen(['logistics'])))._tag).toBe('Failure');
		expect(yield* seen(['logistics', 'all_orders'])).toEqual(all);
		expect(yield* seen(['sales', 'all_orders'])).toEqual(all);
		expect(
			agedAccounts(
				agedEntries((yield* as.query.account_entries(accountsRead('sales', TODAY))).rows, TODAY)
			)
		).toMatchObject([{ owed: '10.00', '31_60': '10.00' }]);
	})
);
