// Pure zero-runtime-dep commercial reminder configuration choices and key serialization service.
/**
 * What an administrator may pick for each reminder setting. A list is far harder to get wrong than a number typed
 * into a box. A list of days names the points at which something is told again; an empty one never tells.
 */
export const REMINDER_CHOICES = {
	remind_days: [3, 7, 14, 21, 30, 45, 60],
	delivery_order_days: [0, 1, 2, 3, 5, 7, 14],
	unfulfilled_so_days: [0, 1, 2, 3, 5, 7, 14],
	unfulfilled_po_days: [0, 1, 2, 3, 5, 7, 14],
	reservation_release_days: [null, 0, 1, 2, 3, 5, 7],
	prepayment_days: [0, 1, 3, 5, 7, 14, 30],
	overdue_days: [
		[0],
		[0, 30, 60, 90],
		[30, 60, 90],
		[0, 7, 14, 30],
		[0, 15, 30, 60, 90],
		[0, 30, 60, 90, 180],
		[]
	],
	old_stock_days: [[90], [90, 180], [60, 90, 180], [30, 60, 90], [180, 365], []],
	stock_fresh_minutes: [15, 30, 60, 120, 240],
	validity_months: [1, 2, 3, 6, 12]
} as const satisfies Record<string, readonly (number | null | readonly number[])[]>;

export type ReminderField = keyof typeof REMINDER_CHOICES;
export type ReminderChoice = number | null | readonly number[];
const LISTS: ReadonlySet<ReminderField> = new Set(['overdue_days', 'old_stock_days']);
const NULLABLE: ReadonlySet<ReminderField> = new Set(['reservation_release_days']);

export const isReminderField = (name: string): name is ReminderField =>
	Object.hasOwn(REMINDER_CHOICES, name);

/** A stored value as a choice: a whole number, null (when optional), or whole numbers in rising order. */
export function reminderChoice(field: ReminderField, value: unknown): ReminderChoice | undefined {
	if (NULLABLE.has(field) && value === null) return null;
	if (!LISTS.has(field))
		return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
	return Array.isArray(value) && value.every((day) => typeof day === 'number')
		? value.toSorted((a, b) => a - b)
		: undefined;
}

/** A choice as the text an option is keyed by, and back. */
export const choiceKey = (choice: ReminderChoice) =>
	choice === null ? 'off' : typeof choice === 'number' ? String(choice) : choice.join(',');

export const choiceOf = (field: ReminderField, key: string): ReminderChoice =>
	NULLABLE.has(field) && key === 'off'
		? null
		: LISTS.has(field)
			? key === ''
				? []
				: key.split(',').map(Number)
			: Number(key);

/** The choices of a setting, with the stored value first when it is none of them: it stays what it is until changed. */
export function reminderChoices(
	field: ReminderField,
	current: ReminderChoice | undefined
): readonly ReminderChoice[] {
	const choices: readonly ReminderChoice[] = REMINDER_CHOICES[field];
	return current === undefined || choices.some((choice) => choiceKey(choice) === choiceKey(current))
		? choices
		: [current, ...choices];
}
