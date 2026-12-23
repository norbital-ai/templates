// The settings an administrator picks from lists: what the reminders offer and how a pick reads, and the brands
// with who looks after each.
import { expect, it } from '@effect/vitest';
import {
	brandHandlerRows,
	logisticsPeople
} from '../src/app/trade_configuration/brand-handlers.js';
import {
	choiceKey,
	choiceLabel,
	choiceOf,
	reminderChoice,
	reminderChoices
} from '../src/app/trade_configuration/reminder-choices.js';
import english from '../src/i18n/+messages.js';
import chinese from '../src/i18n/+zh.messages.js';
import { fixtureId } from './test-runtime.js';

const say =
	(catalogue: typeof english | typeof chinese) =>
	(key: keyof typeof english, values: { readonly [name: string]: string } = {}) =>
		(catalogue[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '');

it('a reminder is picked from a list, and a value kept from before the lists stays offered', () => {
	expect(reminderChoices('remind_days', 14)).toContain(14);
	expect(reminderChoices('remind_days', 14)).not.toContain(10);
	// a value from before the lists is the first choice: it stays what it is until changed
	expect(reminderChoices('remind_days', 10)[0]).toBe(10);
	expect(reminderChoices('overdue_days', [5, 10])[0]).toEqual([5, 10]);
	for (const [field, stored] of [
		['remind_days', 21],
		['overdue_days', [0, 30, 60, 90]],
		['overdue_days', []],
		['old_stock_days', [90, 180]]
	] as const)
		expect(choiceOf(field, choiceKey(stored))).toEqual(stored);
	// what is stored is read as a choice only when it is one
	expect(reminderChoice('remind_days', '14')).toBeNull();
	expect(reminderChoice('overdue_days', [90, 0, 30])).toEqual([0, 30, 90]);
	expect(reminderChoice('overdue_days', 30)).toBeNull();
});

it('a pick reads as a sentence in the reader’s language', () => {
	const en = say(english);
	expect(choiceLabel('remind_days', 14, 'en', en)).toBe('14 days ahead');
	expect(choiceLabel('delivery_order_days', 0, 'en', en)).toBe('On the day itself');
	expect(choiceLabel('prepayment_days', 3, 'en', en)).toBe("3 days after the order's date");
	expect(choiceLabel('stock_fresh_minutes', 30, 'en', en)).toBe('30 minutes');
	expect(choiceLabel('stock_fresh_minutes', 120, 'en', en)).toBe('2 hours');
	expect(choiceLabel('validity_months', 3, 'en', en)).toBe('3 months');
	expect(choiceLabel('overdue_days', [0], 'en', en)).toBe('Once, when it becomes late');
	expect(choiceLabel('overdue_days', [0, 30, 60, 90], 'en', en)).toBe(
		'When late, then after 30, 60, and 90 days'
	);
	expect(choiceLabel('overdue_days', [30, 60], 'en', en)).toBe('After 30 and 60 days late');
	expect(choiceLabel('old_stock_days', [90, 180], 'en', en)).toBe('After 90 and 180 days in stock');
	expect(choiceLabel('old_stock_days', [], 'en', en)).toBe('Never');
	const zh = say(chinese);
	expect(choiceLabel('remind_days', 14, 'zh', zh)).toBe('提前14天');
	expect(choiceLabel('validity_months', 3, 'zh', zh)).toBe('3个月');
	expect(choiceLabel('overdue_days', [0, 30, 60], 'zh', zh)).toContain('30和60');
});

const user = (name: string, team: string | null, active = true) => ({
	id: fixtureId('sys_user', name),
	name,
	team: team === null ? null : fixtureId('sys_team', team),
	active
});
const LOGISTICS = '019b76dc-0000-7000-8000-00000000000a';
const SALES = '019b76dc-0000-7000-8000-00000000000b';
const ADA = '019b76dc-0000-7000-8000-000000000001';
const BEN = '019b76dc-0000-7000-8000-000000000002';
const answer = {
	products: {
		rows: [
			{ key: { brand: '北风', brand_en: 'NORTHWIND' }, count: 38 },
			{ key: { brand: '北风', brand_en: 'NORDIC' }, count: 4 },
			{ key: { brand: null, brand_en: 'DELTAFLEX' }, count: 36 },
			{ key: { brand: ' 山川 ', brand_en: null }, count: 30 },
			{ key: { brand: null, brand_en: null }, count: 54 }
		]
	},
	brand_logistics: {
		rows: [
			{
				id: fixtureId('brand_logistics', '019b76dc-0000-7000-8000-0000000000b1'),
				brand: 'deltaflex',
				logistics_handler: fixtureId('sys_user', ADA),
				revision: 3
			},
			{
				id: fixtureId('brand_logistics', '019b76dc-0000-7000-8000-0000000000b2'),
				brand: 'Gone Brand',
				logistics_handler: fixtureId('sys_user', BEN),
				revision: 1
			}
		]
	},
	sys_user: {
		rows: [
			{ ...user(ADA, LOGISTICS), name: 'Ada' },
			{ ...user(BEN, LOGISTICS), name: 'Ben' },
			{ ...user('019b76dc-0000-7000-8000-000000000003', SALES), name: 'Cy' }
		]
	},
	sys_team: { rows: [{ id: fixtureId('sys_team', LOGISTICS) }] }
};

it('every brand the products carry is listed once, the largest first, with who looks after it', () => {
	expect(
		brandHandlerRows(answer).map(({ brand, other_names, products, handler_name, entry }) => [
			brand,
			other_names,
			products,
			handler_name,
			entry?.revision ?? null
		])
	).toEqual([
		// one brand under two English names is one row
		['北风', 'NORTHWIND · NORDIC', 42, '', null],
		// a product with no other brand is listed by its English one, matched whatever the case
		['DELTAFLEX', '', 36, 'Ada', 3],
		['山川', '', 30, '', null],
		// a handler kept for a brand no product carries any more can still be taken off
		['Gone Brand', '', 0, 'Ben', 1]
	]);
});
it('a brand is given only to an active member of a team that holds logistics', () => {
	expect(logisticsPeople(answer).map(({ label }) => label)).toEqual(['Ada', 'Ben']);
});
