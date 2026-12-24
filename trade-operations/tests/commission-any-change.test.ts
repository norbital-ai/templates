// Commission as a closed system, lived at random: invoices, money and refunds that come, move and go, salespeople who
// hand over and leave, and rules put right long after they paid, with a run closed every month and corrections whenever
// they like. After every closed run, what each person was paid is held to a definition of its own (`truth`): their
// invoices, each by the version of its order's day: its rate, for the money that came by the invoice's due date or within
// 30 days, whichever that version counts. Whatever changed, and when.
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal } from 'effect';
import {
	correctionLines,
	monthLines,
	settled,
	type OwnedLine,
	type Paid
} from '../src/lib/commission-run.js';
import {
	commissionReceipts,
	invoiceOf,
	type CommissionInput
} from '../src/lib/monthly-commission.js';
import { firstOfMonth } from '../src/lib/period.js';
import { addDays } from '../src/lib/quantities.js';
import { fixtureId } from './test-runtime.js';

const START = PlainDate.make('2026-01-01');
const on = (day: number) => addDays(START, day);
const LIVES = 600;
const STEPS = 160;
const CURRENCIES = { SGD: 2, JPY: 0 } as const;
type Currency = keyof typeof CURRENCIES;
const PEOPLE = ['701', '702', '703'] as const;
const member = (employee: string) => fixtureId('sys_user', `member-${employee}`);
/** Money is whole cents, or yen, throughout: the definition below never meets the code it checks. */
const text = (minor: number, digits: number) =>
	`${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 10 ** digits)}${
		digits === 0 ? '' : `.${String(Math.abs(minor) % 10 ** digits).padStart(digits, '0')}`
	}`;
const minor = (amount: string, digits: number) => Math.round(Number(amount) * 10 ** digits);
/** Halves go away from zero. */
const share = (whole: number, part: number, of: number) =>
	Math.sign(whole) * Math.floor((2 * Math.abs(whole) * part + of) / (2 * of));

type Invoice = {
	readonly currency: Currency;
	readonly ordered: number;
	readonly dated: number;
	/** The day it falls due: before it was issued, for goods paid for first. */
	readonly due: number;
	readonly nets: readonly number[];
	readonly employee: string;
	/** Its order stands; a voided one earns nothing. */
	readonly stands: boolean;
	/** Its lines have been read. */
	readonly read: boolean;
};
type Money = {
	readonly invoice: number;
	readonly parts: readonly number[];
	readonly refund: boolean;
	readonly came: number;
	readonly matched: number;
};
type Rule = {
	currency: Currency;
	from: number;
	percent: number;
	/** Money counts until the invoice is due; else for 30 days. */
	terms: boolean;
	active: boolean;
};
type Exception = { owner: string; currency: Currency; period: PlainDate; amount: number };
type Run = { readonly lines: readonly OwnedLine[]; readonly owed: ReadonlyMap<string, string> };

const life = (whole: (least: number, most: number) => number) => {
	const invoices = new Map<number, Invoice>();
	const money = new Map<number, Money>();
	const rules = new Map<number, Rule>([
		[-1, { currency: 'SGD', from: 0, percent: 5, terms: false, active: true }],
		[-2, { currency: 'JPY', from: 20, percent: 7, terms: true, active: true }]
	]);
	const exceptions = new Map<number, Exception>();
	const left = new Set<string>();
	/** A Kingdee employee nobody here is known as yet. */
	const known = new Set<string>(PEOPLE);
	const runs: Run[] = [];
	const received = new Map<string, number>();
	let closed: PlainDate[] = [];
	let today = 1;
	let next = 1;
	const pick = <A>(from: ReadonlyMap<number, A>) => [...from][whole(0, from.size - 1)];
	const person = () => PEOPLE[whole(0, PEOPLE.length - 1)] ?? '701';
	const back = () => Math.max(0, today - whole(0, 70));
	const change = <A>(from: Map<number, A>, to: (value: A) => A) => {
		const found = pick(from);
		if (found) from.set(found[0], to(found[1]));
	};
	const net = () => whole(1, 90_000);
	const inputs = {
		'an invoice': () => {
			const dated = back();
			invoices.set(next++, {
				currency: whole(0, 3) === 0 ? 'JPY' : 'SGD',
				ordered: Math.max(0, dated - whole(0, 40)),
				dated,
				due: dated + whole(-6, 60),
				nets: Array.from({ length: whole(1, 3) }, net),
				employee: person(),
				stands: true,
				read: whole(0, 9) > 0
			});
		},
		'money for an invoice': () => {
			const found = pick(invoices);
			if (!found) return;
			const [invoice, { nets, dated }] = found;
			const matched = back();
			money.set(next++, {
				invoice,
				// part of it, all of it, or more than was billed
				parts: nets.map((of) => Math.max(1, Math.floor((of * whole(20, 130)) / 100))),
				refund: false,
				came: Math.min(matched, dated + whole(-8, 65)),
				matched
			});
		},
		'a refund': () => {
			const found = pick(money);
			if (!found) return;
			const [, { invoice, parts }] = found;
			const matched = back();
			money.set(next++, {
				invoice,
				parts: parts.map((part) => -Math.max(1, Math.floor((part * whole(10, 100)) / 100))),
				refund: true,
				came: matched,
				matched
			});
		},
		'money matched on another day, or for another amount': () =>
			change(money, (paid) => ({
				...paid,
				matched: back(),
				parts: paid.parts.map((part) => part + Math.sign(part) * whole(0, 500))
			})),
		'the day money came put right': () =>
			change(money, (paid) => ({ ...paid, came: Math.max(0, paid.came + whole(-20, 20)) })),
		'a match undone': () => {
			const found = pick(money);
			if (found) money.delete(found[0]);
		},
		'an invoice given another date': () =>
			change(invoices, (invoice) => ({
				...invoice,
				dated: Math.max(invoice.ordered, invoice.dated + whole(-20, 20))
			})),
		'an invoice falling due on another day': () =>
			change(invoices, (invoice) => ({ ...invoice, due: invoice.dated + whole(-6, 60) })),
		'an invoice put right': () =>
			change(invoices, (invoice) => ({ ...invoice, nets: invoice.nets.map(net) })),
		'the salesperson on an invoice changed': () =>
			change(invoices, (invoice) => ({ ...invoice, employee: person() })),
		'an order voided, or restored': () =>
			change(invoices, (invoice) => ({ ...invoice, stands: !invoice.stands })),
		'the lines of an invoice read': () =>
			change(invoices, (invoice) => ({ ...invoice, read: true })),
		'a rate put right': () => change(rules, (rule) => ({ ...rule, percent: whole(0, 20) })),
		'when a version counts money put right': () =>
			change(rules, (rule) => ({ ...rule, terms: !rule.terms })),
		'a version starting on another day': () => change(rules, (rule) => ({ ...rule, from: back() })),
		'a new rate from a date': () =>
			void rules.set(next++, {
				currency: whole(0, 1) === 0 ? 'SGD' : 'JPY',
				from: back(),
				percent: whole(1, 20),
				terms: whole(0, 1) === 0,
				active: true
			}),
		'a rule turned off, or on': () => change(rules, (rule) => ({ ...rule, active: !rule.active })),
		'an exception agreed to': () => {
			const month = closed[whole(0, closed.length - 1)];
			if (month)
				exceptions.set(next++, {
					owner: person(),
					currency: 'SGD',
					period: month,
					amount: whole(-9_000, 9_000) || 1
				});
		},
		'an exception withdrawn': () => {
			const found = pick(exceptions);
			if (found) exceptions.delete(found[0]);
		},
		'someone leaves, or comes back': () => {
			const who = person();
			if (!left.delete(who)) left.add(who);
		},
		'an employee nobody knows yet, or known at last': () => {
			const who = person();
			if (!known.delete(who)) known.add(who);
		},
		'a week': () => {
			today += 7;
		},
		'another week': () => {
			today += 7;
		}
	};

	/** The records as they stand now. */
	const records = (): CommissionInput => ({
		sellers: new Map([...known].map((employee) => [employee, member(employee)])),
		book: {
			floors: [],
			warehouses: [],
			rules: [...rules.values()].map((rule) => ({
				currency: rule.currency,
				effective_on: on(rule.from),
				active: rule.active,
				basis_unit: 't',
				fixed_rate: '0',
				spread_pct: '0',
				paid_by: rule.terms ? ('payment_terms' as const) : ('thirty_days' as const),
				eligibility_expression: 'true',
				amount_expression: 'net * params.rate',
				parameters: [{ name: 'rate', value: text(rule.percent, 2) }]
			}))
		},
		invoices: [...invoices].map(([id, invoice]) => ({
			id: fixtureId('transactions', `invoice-${id}`),
			order: fixtureId('orders', `order-${id}`),
			erp_id: `invoice:${id}`,
			reference: `INV-${id}`,
			currency: invoice.currency,
			employee: invoice.employee,
			due_on: on(invoice.due)
		})),
		orders: [...invoices].map(([id, invoice]) => ({
			id: fixtureId('orders', `order-${id}`),
			number: `TR-${id}`,
			direction: 'sales',
			linked: true,
			kingdee: {
				fid: String(id),
				reference: `SO-${id}`,
				version: '1',
				status: invoice.stands ? 'issued' : 'void',
				closed: false,
				exchange_rate: '1',
				owner_verified: true
			},
			// whoever holds the order now has no say in it
			owner: member('703'),
			warehouse: null,
			currency: invoice.currency,
			ordered_on: on(invoice.ordered),
			party: { external_code: 'C' },
			lines: invoice.nets.map((_, at) => ({
				id: fixtureId('order_lines', `line-${id}-${at}`),
				product: fixtureId('products', 'product'),
				product_code: 'P',
				product_name: 'Resin',
				unit: 'kg',
				quantity: '1',
				net: '1',
				floor_net: null
			}))
		})),
		facts: [...invoices].flatMap(([id, invoice]) =>
			invoice.read
				? invoice.nets.map((amount, at) => ({
						id: fixtureId('trade_lines', `fact-${id}-${at}`),
						external_code: `invoice:${id}:${at}`,
						order: fixtureId('orders', `order-${id}`),
						order_line: fixtureId('order_lines', `line-${id}-${at}`),
						reference: `INV-${id}`,
						dated_on: on(invoice.dated),
						unit: 'kg',
						quantity: '1',
						currency: invoice.currency,
						net: text(amount, CURRENCIES[invoice.currency]),
						tax: '0'
					}))
				: []
		),
		payments: [...money].flatMap(([id, paid]) => {
			const invoice = invoices.get(paid.invoice);
			if (!invoice) return [];
			const digits = CURRENCIES[invoice.currency];
			return [
				{
					id: fixtureId('source_payments', `money-${id}`),
					order: fixtureId('orders', `order-${paid.invoice}`),
					invoice: fixtureId('transactions', `invoice-${paid.invoice}`),
					kind: paid.refund ? ('refund' as const) : ('receipt' as const),
					reference: `R-${id}`,
					amount: text(
						paid.parts.reduce((sum, part) => sum + part, 0),
						digits
					),
					allocations: paid.parts.map((part, at) => ({
						line: `invoice:${paid.invoice}:${at}`,
						gross: text(invoice.nets[at] ?? 0, digits),
						amount: text(part, digits)
					})),
					received_on: on(paid.came),
					settled_on: on(paid.matched),
					active: true
				}
			];
		})
	});

	/** One run, prepared from the records as they stand and closed. */
	const close = (own: PlainDate | null) => {
		const receipts = Map.groupBy(commissionReceipts(records()), ({ period }) => period);
		const agreed = (period: PlainDate) =>
			[...exceptions].flatMap(([id, exception]) =>
				exception.period === period
					? [
							{
								id: fixtureId('commission_overrides', `exception-${id}`),
								owner: member(exception.owner),
								currency: exception.currency,
								amount: text(exception.amount, CURRENCIES[exception.currency]),
								order: null,
								reason: 'Agreed'
							}
						]
					: []
			);
		const paidFor = (period: PlainDate): readonly Paid[] =>
			runs.flatMap(({ lines }) =>
				lines.flatMap(({ owner, line }) =>
					line.period === period && line.amount !== null
						? [{ ...line, owner, amount: line.amount }]
						: []
				)
			);
		const lines = [
			...closed.flatMap((period) =>
				correctionLines(period, receipts.get(period) ?? [], agreed(period), paidFor(period))
			),
			...(own ? monthLines(own, receipts.get(own) ?? [], agreed(own)) : [])
		];
		const statements = Map.groupBy(lines, ({ owner, line }) => `${owner} ${line.currency}`);
		const before = runs.at(-1)?.owed ?? new Map<string, string>();
		const owed = new Map<string, string>();
		for (const key of new Set([...before.keys(), ...statements.keys()])) {
			const [owner = '', name = ''] = key.split(' ');
			const currency: Currency = name === 'JPY' ? 'JPY' : 'SGD';
			const digits = CURRENCIES[currency];
			const figures = settled(
				{
					currency,
					earned: '0',
					adjustments: BigDecimal.format(
						BigDecimal.sumAll(
							(statements.get(key) ?? []).map(({ line }) =>
								BigDecimal.fromStringUnsafe(line.amount ?? '0')
							)
						)
					),
					carried_in: before.get(key) ?? '0'
				},
				![...left].some((employee) => member(employee) === owner)
			);
			expect(minor(figures.amount, digits)).toBeGreaterThanOrEqual(0);
			if (minor(figures.carried_out, digits) !== 0) owed.set(key, figures.carried_out);
			received.set(
				key,
				(received.get(key) ?? 0) + minor(figures.amount, digits) - minor(figures.to_recover, digits)
			);
		}
		runs.push({ lines, owed });
		if (own) closed = [...closed, own];
		return lines;
	};

	/** Its order stands, and is no older than commission in its currency. */
	const counts = ({ stands, currency, ordered }: Invoice) =>
		stands &&
		[...rules.values()].some((rule) => rule.currency === currency && rule.from <= ordered);
	/** The version an order of a day is paid by; `null` where that has to be put right first. */
	const versionOf = ({ currency, ordered }: Invoice) => {
		const [latest] = [...rules.values()]
			.filter((rule) => rule.currency === currency && rule.active && rule.from <= ordered)
			.toSorted((a, b) => b.from - a.from);
		return latest ?? null;
	};
	const inClosed = (day: number) => closed.includes(firstOfMonth(on(day)));
	/** Nothing is being waited for: every invoice that was paid can be worked out. */
	const complete = () =>
		[...money.values()].every((paid) => {
			const invoice = invoices.get(paid.invoice);
			return (
				!invoice ||
				!counts(invoice) ||
				(invoice.read && known.has(invoice.employee) && versionOf(invoice) !== null)
			);
		});
	/**
	 * THE TRUTH: each line of each invoice that stands, by the version of its order's day, for the share of it that came
	 * in time, less what was given back; and what was agreed besides. To whoever the invoice says sold it.
	 */
	const truth = () => {
		const due = new Map<string, number>();
		const add = (owner: Id<'sys_user'>, currency: Currency, amount: number) =>
			void due.set(`${owner} ${currency}`, (due.get(`${owner} ${currency}`) ?? 0) + amount);
		for (const [id, invoice] of invoices) {
			const version = counts(invoice) ? versionOf(invoice) : null;
			const until = version?.terms ? invoice.due : invoice.dated + 30;
			for (const [at, amount] of invoice.nets.entries()) {
				const cash = [...money.values()].reduce(
					(sum, paid) =>
						paid.invoice === id && inClosed(paid.matched) && (paid.refund || paid.came <= until)
							? sum + (paid.parts[at] ?? 0)
							: sum,
					0
				);
				const full = share(amount, version?.percent ?? 0, 100);
				add(
					member(invoice.employee),
					invoice.currency,
					share(full, Math.min(Math.max(cash, 0), amount), amount)
				);
			}
		}
		for (const { owner, currency, period, amount } of exceptions.values())
			if (closed.includes(period)) add(member(owner), currency, amount);
		return due;
	};
	/** Paid, less what is still to be taken back. */
	const settledTotals = () => {
		const total = new Map(received);
		for (const [key, owes] of runs.at(-1)?.owed ?? [])
			total.set(
				key,
				(total.get(key) ?? 0) + minor(owes, key.endsWith('JPY') ? CURRENCIES.JPY : CURRENCIES.SGD)
			);
		return total;
	};
	/** Everything that was being waited for arrives. */
	const putRight = () => {
		for (const [id, invoice] of invoices) invoices.set(id, { ...invoice, read: true });
		for (const [id, rule] of rules) rules.set(id, { ...rule, active: true });
		for (const employee of PEOPLE) known.add(employee);
	};
	return {
		inputs,
		close,
		complete,
		truth,
		settledTotals,
		putRight,
		month: () => (closed.at(-1) ? firstOfMonth(closed.at(-1) ?? START, 1) : START),
		over: (month: PlainDate) => firstOfMonth(on(today)) > month,
		closed: () => closed.length
	};
};
const shown = (totals: ReadonlyMap<string, number>) =>
	Object.fromEntries([...totals].filter(([, amount]) => amount !== 0).toSorted());

test('whatever changes, and whenever, everyone has been paid exactly what their invoices earned', () => {
	let state = 20261223;
	const whole = (least: number, most: number) => {
		state = (state * 48271) % 2147483647;
		return most < least ? least : least + (state % (most - least + 1));
	};
	const seen = { checked: 0, waiting: 0, corrections: 0, taken_back: 0 };
	for (let round = 0; round < LIVES; round += 1) {
		const system = life(whole);
		const kinds = Object.entries(system.inputs);
		const check = (what: string) => {
			expect(shown(system.settledTotals()), what).toEqual(shown(system.truth()));
			seen.checked += 1;
		};
		for (let step = 0; step < STEPS; step += 1) {
			const [kind, input] = kinds[whole(0, kinds.length - 1)] ?? [];
			input?.();
			const month = system.month();
			const due = system.over(month);
			if (!due && whole(0, 11) > 0) continue;
			if (!due && system.closed() === 0) continue;
			const what = `life ${round}, step ${step} (${kind}), run ${system.closed()}`;
			const lines = system.close(due ? month : null).map(({ line }) => line);
			const waiting = new Set(
				lines.flatMap(({ status, period, subject }) =>
					status === 'unresolved' ? [`${period} ${invoiceOf(subject)}`] : []
				)
			);
			for (const line of lines) {
				if (line.status !== 'adjustment') continue;
				// what cannot be worked out yet moves no money until it can
				if (waiting.has(`${line.period} ${invoiceOf(line.subject)}`))
					expect(
						lines.some(
							({ status, period, subject }) =>
								status === 'unresolved' &&
								period === line.period &&
								(subject === line.subject || subject === invoiceOf(line.subject))
						),
						what
					).toBe(false);
				seen.corrections += 1;
				if (line.amount?.startsWith('-')) seen.taken_back += 1;
			}
			if (system.complete()) check(what);
			else seen.waiting += 1;
		}
		system.putRight();
		system.close(null);
		check(`life ${round}, at the end`);
		// and nothing is ever paid twice
		expect(system.close(null)).toEqual([]);
	}
	expect(seen.checked).toBeGreaterThan(3_000);
	expect(seen.waiting).toBeGreaterThan(1_500);
	expect(seen.corrections).toBeGreaterThan(4_000);
	expect(seen.taken_back).toBeGreaterThan(2_000);
});
