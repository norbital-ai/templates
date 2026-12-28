// The settings an administrator picks from lists: what the reminders offer and how a pick reads.
import { expect, it } from '@effect/vitest';
import {
	choiceKey,
	choiceLabel,
	choiceOf,
	reminderChoice,
	reminderChoices
} from '../src/app/trade_configuration/reminder-choices.js';
import english from '../src/i18n/+messages.js';
import chinese from '../src/i18n/+zh.messages.js';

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
		['unfulfilled_so_days', 3],
		['unfulfilled_po_days', 5],
		['reservation_release_days', 1],
		['reservation_release_days', null],
		['overdue_days', [0, 30, 60, 90]],
		['overdue_days', []],
		['old_stock_days', [90, 180]]
	] as const)
		expect(choiceOf(field, choiceKey(stored))).toEqual(stored);
	// what is stored is read as a choice only when it is one (`null` is valid for nullable `reservation_release_days`)
	expect(reminderChoice('remind_days', '14')).toBeUndefined();
	expect(reminderChoice('reservation_release_days', null)).toBeNull();
	expect(reminderChoice('overdue_days', [90, 0, 30])).toEqual([0, 30, 90]);
	expect(reminderChoice('overdue_days', 30)).toBeUndefined();
});

it('a pick reads as a sentence in the reader’s language', () => {
	const en = say(english);
	expect(choiceLabel('remind_days', 14, 'en', en)).toBe('14 days ahead');
	expect(choiceLabel('unfulfilled_so_days', 3, 'en', en)).toBe('3 days ahead');
	expect(choiceLabel('unfulfilled_po_days', 0, 'en', en)).toBe('On the day itself');
	expect(choiceLabel('reservation_release_days', 1, 'en', en)).toBe('1 day ahead');
	expect(choiceLabel('reservation_release_days', null, 'en', en)).toBe('Never');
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
	expect(choiceLabel('reservation_release_days', null, 'zh', zh)).toBe('从不');
	expect(choiceLabel('validity_months', 3, 'zh', zh)).toBe('3个月');
	expect(choiceLabel('overdue_days', [0, 30, 60], 'zh', zh)).toContain('30和60');
});
