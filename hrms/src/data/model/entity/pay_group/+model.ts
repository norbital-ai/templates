import { applyRegisteredEffects } from '../../jurisdiction/service/registrations.js';
import { model } from '@norbital-ai/fuselage';
import { closedUnder } from '../../payroll_run/service/refusals.js';
import { cyclesIn, payDateOf } from '../../payroll_run/service/pay_cycle.js';
import { jsonObject, stableJson } from '../../../../lib/foundation.js';

/** What of a schedule decides a paid period's days: its pay day and its name may still change. */
const paces = (schedule: unknown) => {
	const { pay_days: _days, business_day: _business, ...pace } = jsonObject(schedule ?? {});
	return stableJson(pace);
};

/** Whether a cycle of the schedule has no day to pay on: every weekday is non-working and its pay day moves off them. */
const paysOnNoDay = (schedule: unknown, today: string) => {
	const read = jsonObject(schedule ?? {});
	return cyclesIn(read, today.slice(0, 7)).some(
		(cycle) => payDateOf(read, cycle.key) === undefined
	);
};

export default model('pay_group', {
	description: 'models.pay_group.description',
	icon: 'lucide:calendar-clock',
	record_label: 'record.name',
	fields: {
		name: { kind: 'text' },
		payment_schedule: {
			kind: 'json',
			default: {
				frequency: 'MONTHLY',
				business_day: 'PREVIOUS',
				non_working_weekdays: [0, 6],
				short_month: 'LAST_DAY',
				pay_days: [25],
				pay_cutoff_day: 1
			},
			shape: {
				kind: 'union',
				by: 'frequency',
				arms: {
					MONTHLY: {
						business_day: { kind: 'enum', values: ['NONE', 'PREVIOUS', 'NEXT'] },
						non_working_weekdays: { kind: 'int', min: 0, max: 6, many: true },
						short_month: { kind: 'enum', values: ['LAST_DAY', 'REFUSE'] },
						pay_days: { kind: 'int', min: 1, max: 31, many: true, min_items: 1 },
						pay_cutoff_day: { kind: 'int', min: 1, max: 28, default: 1 }
					},
					SEMI_MONTHLY: {
						business_day: { kind: 'enum', values: ['NONE', 'PREVIOUS', 'NEXT'] },
						non_working_weekdays: { kind: 'int', min: 0, max: 6, many: true },
						short_month: { kind: 'enum', values: ['LAST_DAY', 'REFUSE'] },
						pay_days: { kind: 'int', min: 1, max: 31, many: true, min_items: 1 },
						pay_cutoff_day: { kind: 'int', min: 1, max: 28, default: 1 }
					},
					TEN_DAY: {
						business_day: { kind: 'enum', values: ['NONE', 'PREVIOUS', 'NEXT'] },
						non_working_weekdays: { kind: 'int', min: 0, max: 6, many: true },
						short_month: { kind: 'enum', values: ['LAST_DAY', 'REFUSE'] },
						pay_days: { kind: 'int', min: 1, max: 31, many: true, min_items: 1 },
						pay_cutoff_day: { kind: 'int', min: 1, max: 28, default: 1 }
					},
					INTEGER_MONTHS: {
						business_day: { kind: 'enum', values: ['NONE', 'PREVIOUS', 'NEXT'] },
						non_working_weekdays: { kind: 'int', min: 0, max: 6, many: true },
						short_month: { kind: 'enum', values: ['LAST_DAY', 'REFUSE'] },
						pay_days: { kind: 'int', min: 1, max: 31, many: true, min_items: 1 },
						pay_cutoff_day: { kind: 'int', min: 1, max: 28, default: 1 },
						month_interval: { kind: 'int', min: 1, max: 12 },
						anchor_date: { kind: 'date' }
					},
					WEEKLY: {
						business_day: { kind: 'enum', values: ['NONE', 'PREVIOUS', 'NEXT'] },
						non_working_weekdays: { kind: 'int', min: 0, max: 6, many: true },
						short_month: { kind: 'enum', values: ['LAST_DAY', 'REFUSE'] },
						weekday: { kind: 'int', min: 0, max: 6 },
						anchor_date: { kind: 'date' }
					},
					BIWEEKLY: {
						business_day: { kind: 'enum', values: ['NONE', 'PREVIOUS', 'NEXT'] },
						non_working_weekdays: { kind: 'int', min: 0, max: 6, many: true },
						short_month: { kind: 'enum', values: ['LAST_DAY', 'REFUSE'] },
						weekday: { kind: 'int', min: 0, max: 6 },
						anchor_date: { kind: 'date' }
					},
					DAILY: {
						business_day: { kind: 'enum', values: ['NONE', 'PREVIOUS', 'NEXT'] },
						non_working_weekdays: { kind: 'int', min: 0, max: 6, many: true },
						short_month: { kind: 'enum', values: ['LAST_DAY', 'REFUSE'] }
					}
				}
			}
		},
		entity_id: { kind: 'ref', to: 'entity', inverse: 'pay_groups' }
	},
	constraints: { entity_name: { unique: ['entity_id', 'name'] } },
	indexes: { search: { text: ['name'] } },
	outputs: { default: { fields: 'all', entity_id: { fields: ['settings_code'] } } },
	create: {
		fields: ['name', 'payment_schedule', 'entity_id'],
		transform: function* (changes, ctx) {
			const stuck = changes.findIndex(({ set }) => paysOnNoDay(set.payment_schedule, ctx.today));
			const group = changes[stuck];
			if (group !== undefined)
				return yield* ctx.refuse('errors.pay_group_no_pay_day', {
					row: stuck,
					field: 'payment_schedule',
					values: { group: group.set.name }
				});
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'pay_group', changes);
		}
	},
	// a group stays with its company: its contracts and runs are that company's
	update: {
		fields: ['name', 'payment_schedule'],
		transform: function* (changes, ctx) {
			const stuck = changes.findIndex(({ after }) =>
				paysOnNoDay(after.payment_schedule, ctx.today)
			);
			const group = changes[stuck];
			if (group !== undefined)
				return yield* ctx.refuse('errors.pay_group_no_pay_day', {
					row: stuck,
					field: 'payment_schedule',
					values: { group: group.after.name }
				});
			// every schedule is a group: one with a closed run keeps its schedule, so its periods can be worked out again
			const moved = changes.filter(
				({ before, after }) => paces(after.payment_schedule) !== paces(before.payment_schedule)
			);
			if (
				moved.length > 0 &&
				(yield* closedUnder(ctx.query, {
					pay_group_id: { in: moved.map(({ before }) => before.id) }
				}))
			)
				return yield* ctx.refuse('errors.pay_group_paid_schedule', { field: 'payment_schedule' });
			return changes.map((change) => change.set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'pay_group', changes);
		}
	}
});
