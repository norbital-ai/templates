// Client Intl formatting labels for commercial reminder choices.
import type { ReminderChoice, ReminderField } from '../service/reminders/+service.js';

type Unit = 'minute' | 'hour' | 'day' | 'month';
/** One formatter a language and unit: building one is far dearer than using it. */
const spans = new Map<string, Intl.NumberFormat>();
const spanFormat = (locale: string, unit: Unit) => {
	const key = `${locale}:${unit}`;
	const made =
		spans.get(key) ?? new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' });
	spans.set(key, made);
	return made;
};
const lists = new Map<string, Intl.ListFormat>();
const listFormat = (locale: string) => {
	const made = lists.get(locale) ?? new Intl.ListFormat(locale, { type: 'conjunction' });
	lists.set(locale, made);
	return made;
};

/** The page's translator, as far as a choice needs it. */
type Say = (
	key: `settings.reminders.${'on_the_day' | 'ahead' | 'after' | 'never' | 'held' | 'late' | 'late_at' | 'late_then'}`,
	values?: { readonly [name: string]: string }
) => string;

/** How a choice reads, in the reader's language: "14 days ahead", "When it becomes late, then at 30, 60 and 90 days". */
export function choiceLabel(
	field: ReminderField,
	choice: ReminderChoice,
	locale: string,
	t: Say
): string {
	const span = (count: number, unit: Unit) => spanFormat(locale, unit).format(count);
	if (choice === null) return t('settings.reminders.never');
	if (typeof choice === 'number') {
		if (field === 'stock_fresh_minutes')
			return choice % 60 === 0 ? span(choice / 60, 'hour') : span(choice, 'minute');
		if (field === 'validity_months') return span(choice, 'month');
		if (choice === 0) return t('settings.reminders.on_the_day');
		return field === 'prepayment_days'
			? t('settings.reminders.after', { span: span(choice, 'day') })
			: t('settings.reminders.ahead', { span: span(choice, 'day') });
	}
	if (choice.length === 0) return t('settings.reminders.never');
	const days = (list: readonly number[]) => listFormat(locale).format(list.map(String));
	if (field === 'old_stock_days') return t('settings.reminders.held', { days: days(choice) });
	const [first, ...later] = choice;
	if (first !== 0) return t('settings.reminders.late_at', { days: days(choice) });
	return later.length === 0
		? t('settings.reminders.late')
		: t('settings.reminders.late_then', { days: days(later) });
}
