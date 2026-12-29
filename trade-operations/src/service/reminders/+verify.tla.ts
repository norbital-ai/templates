// Direct-import formal verification of Trade Operations `src/service/reminders/+service.ts`.
// Proves reminder choice parsing, key round-trip bijection, ascending list normalization, and custom value preservation.
import {
	choiceKey,
	choiceOf,
	isReminderField,
	reminderChoice,
	reminderChoices,
	type ReminderField
} from './+service.ts';

type FieldSample = 'remind_days' | 'reservation_release_days' | 'overdue_days';
type ValueSample = 'preset' | 'custom' | 'empty_or_null';

let fieldSample: FieldSample = 'remind_days';
let valueSample: ValueSample = 'preset';

export function setReminderCase(f: FieldSample, v: ValueSample) {
	fieldSample = f;
	valueSample = v;
}

/** Reminder field parsing, key serialization round-trips, and option preservation hold in every state. */
export function reminderChoicesSound() {
	const field: ReminderField = fieldSample;
	if (!isReminderField(field) || isReminderField('nonexistent_field')) return false;

	const raw: unknown =
		field === 'remind_days'
			? valueSample === 'preset'
				? 14
				: valueSample === 'custom'
					? 10
					: 'bad'
			: field === 'reservation_release_days'
				? valueSample === 'preset'
					? 3
					: valueSample === 'custom'
						? 12
						: null
				: valueSample === 'preset'
					? [30, 0, 60, 90]
					: valueSample === 'custom'
						? [45, 15]
						: [];

	const parsed = reminderChoice(field, raw);
	if (field === 'remind_days' && valueSample === 'empty_or_null') {
		return parsed === undefined;
	}
	if (parsed === undefined) return false;

	const key = choiceKey(parsed);
	const roundTrip = choiceOf(field, key);
	if (choiceKey(roundTrip) !== key) return false;

	if (Array.isArray(parsed)) {
		for (let i = 1; i < parsed.length; i++) {
			const prev = parsed[i - 1];
			const curr = parsed[i];
			if (prev !== undefined && curr !== undefined && prev > curr) return false;
		}
	}

	const options = reminderChoices(field, parsed);
	if (!options.some((opt) => choiceKey(opt) === key)) return false;
	if (valueSample === 'custom' && choiceKey(options[0] ?? null) !== key) return false;
	return true;
}
