import { PlainDate, type CarriedWrites, type Row, type WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { covers } from '../../../../lib/dated.js';
import { jsonObject } from '../../../../lib/foundation.js';
import { idOf, idsOf } from '../../../../lib/reads.js';
import { leavePostings } from '../../employee_profile/employee_balance/service/service.js';
import { validateRegistered } from '../../jurisdiction/service/registrations.js';
import { attendanceOf, cycleOf, cycleStarted, cyclesThrough } from './pay_cycle.js';
import { linesOf, RECOVERY } from './payslip_breakdown.js';
import { refusing } from './refusals.js';

type Ctx = WriteCtx<'payroll_run'>;
type Run = Pick<
	Row<'payroll_run'>,
	'id' | 'entity_id' | 'pay_group_id' | 'period' | 'kind' | 'salary_coverage' | 'updated_at'
>;
type Owing = NonNullable<NonNullable<CarriedWrites['obligation']>['create']>[number];

const FORMAT_MONEY = new Intl.NumberFormat('en', {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
	useGrouping: false
});

/**
 * Closes runs: what they come to is paid from here on. It calculates nothing, so a run closes at what HR saw. It checks
 * that months close in order and that the draft counts everything paid to its people since, and carries what follows: the
 * leave a payslip gave or settled, the run each entry was paid by, and a task for what a leaver still owes.
 */
export const closing = Effect.fn('payroll.closing')(function* (
	ctx: Ctx,
	runs: readonly { readonly row: number; readonly run: Run }[]
) {
	const ids = runs.map(({ run }) => run.id);
	const entities = [...new Set(runs.map(({ run }) => run.entity_id))];
	const [known, warnings] = yield* Effect.all(
		[
			ctx.query({
				payroll_run: {
					where: { entity_id: { in: entities } },
					fields: [
						'entity_id',
						'pay_group_id',
						'period',
						'kind',
						'salary_coverage',
						'state',
						'updated_at'
					],
					limit: 10000,
					// a run whose closing waits is still a draft
					as_of: 'approved'
				},
				pay_group: {
					where: { entity_id: { in: entities } },
					fields: ['payment_schedule'],
					limit: 10000
				},
				payslip: {
					where: { payroll_run_id: { in: ids } },
					fields: ['payroll_run_id', 'employee_id', 'employment_id', 'entity_id', 'breakdown'],
					limit: 10000
				}
			}),
			validateRegistered(
				ctx.query,
				'payroll_run',
				'update',
				runs.map(({ run }) => jsonObject(run))
			).pipe(refusing(ctx))
		],
		{ concurrency: 'unbounded' }
	);
	const warned = warnings[0];
	if (warned !== undefined)
		return yield* ctx.refuse('errors.payroll_run_validation_failed', {
			row: runs[warned.index]?.row ?? 0,
			field: 'state',
			values: { detail: warned.message }
		});
	const others = known.payroll_run.rows.filter(({ id }) => !ids.includes(id));
	const slipsOf = Map.groupBy(known.payslip.rows, (slip) => slip.payroll_run_id);
	const people = idsOf(
		'employee_profile',
		known.payslip.rows.map((slip) => slip.employee_id)
	);
	const plans = [];
	for (const { row, run } of runs) {
		const schedule = jsonObject(
			known.pay_group.rows.find(({ id }) => id === run.pay_group_id)?.payment_schedule
		);
		const cycles = others
			.filter((entry) => entry.kind === 'ON_CYCLE' && entry.pay_group_id === run.pay_group_id)
			.toSorted((a, b) => a.period.localeCompare(b.period));
		const closed = cycles.filter(({ state }) => state === 'CLOSED');
		const last = closed.at(-1);
		if (run.kind === 'ON_CYCLE') {
			const cycle = cycleOf(schedule, run.period);
			if (cycle !== undefined && !cycleStarted(cycle, ctx.today))
				return yield* ctx.refuse('errors.payroll_run_cycle_not_started', {
					row,
					field: 'state',
					values: { period: run.period, from: cycle.from }
				});
			// months close oldest first, from the first closed one, or the first draft while none is
			const from = last?.period ?? cycles[0]?.period;
			const prior =
				from === undefined || from >= run.period
					? undefined
					: cyclesThrough(schedule, from, run.period).find(
							({ key }) => key !== last?.period && key !== run.period
						);
			if (prior !== undefined)
				return yield* ctx.refuse('errors.payroll_run_pay_prior_first', {
					row,
					field: 'state',
					values: { prior: prior.key, period: run.period }
				});
		}
		plans.push({ row, run, schedule, first: closed[0], last });
	}
	const earliest = [
		...plans.map(
			({ run, first, schedule }) =>
				attendanceOf(schedule, {
					from: (first ?? run).salary_coverage.from,
					to: String((first ?? run).salary_coverage.to)
				}).from
		)
	].toSorted()[0];
	const latest = plans
		.map(({ run }) => String(run.salary_coverage.to))
		.toSorted()
		.at(-1);
	const unlinked = {
		payroll_run_id: { is_null: true },
		employment_id: { is: { employee_id: { in: people }, entity_id: { in: entities } } }
	} as const;
	const within = earliest === undefined ? {} : { gte: PlainDate.unsafe(earliest) };
	const [held, posted] = yield* Effect.all(
		[
			ctx.query({
				// the runs that hold the same people: one that waits for approval, or closed since this was worked out
				payroll_run: {
					where: {
						id: {
							in: others
								.filter(
									(entry) =>
										entry.state !== 'CLOSED' ||
										runs.some(({ run }) => entry.updated_at > run.updated_at)
								)
								.map(({ id }) => id)
						},
						payslips: { some: { employee_id: { in: people } } }
					},
					fields: ['entity_id', 'period'],
					payslips: { where: { employee_id: { in: people } }, fields: ['employee_id'] },
					limit: 10000
				},
				employment: {
					where: { employee_id: { in: people }, entity_id: { in: entities } },
					fields: ['employee_id', 'entity_id', 'effective_range'],
					limit: 10000
				},
				obligation: {
					where: { entity_id: { in: entities }, occurrence_key: { like: 'recovery:%' } },
					fields: ['occurrence_key'],
					limit: 10000
				},
				leave_catalog_entry: {
					where: { ...unlinked, leave_catalog_entry_day: { some: { incurred_on: within } } },
					fields: ['revision', 'employment_id', 'encashment'],
					limit: 10000,
					leave_catalog_entry_day: { fields: ['incurred_on'], limit: 10000 }
				},
				claim_catalog_entry: {
					where: unlinked,
					fields: ['revision', 'employment_id', 'incurred_on'],
					limit: 10000
				},
				adhoc_catalog_entry: {
					where: unlinked,
					fields: ['revision', 'employment_id', 'incurred_on'],
					limit: 10000
				},
				loan_catalog_entry_repayment: {
					where: { ...unlinked, paid_on: within },
					fields: ['revision', 'employment_id', 'paid_on'],
					limit: 10000
				}
			}),
			leavePostings(
				ctx.query,
				known.payslip.rows.map((slip) => ({
					source: `payroll_run:${slip.payroll_run_id}`,
					employee: slip.employee_id,
					breakdown: jsonObject(slip.breakdown)
				}))
			).pipe(refusing(ctx))
		],
		{ concurrency: 'unbounded' }
	);
	const stints = new Map(held.employment.rows.map((stint) => [stint.id, stint]));
	const stintsOf = Map.groupBy(held.employment.rows, (stint) => stint.employee_id);
	const links: CarriedWrites[] = [];
	const owing: Owing[] = [];
	const paidHere = new Set<string>();
	for (const { row, run, schedule, last } of plans) {
		const slips = slipsOf.get(run.id) ?? [];
		const mine = new Set(slips.map((slip) => slip.employee_id));
		// two runs that pay one person cannot both have counted the other
		const twice = slips.some((slip) => paidHere.has(`${run.entity_id}/${slip.employee_id}`));
		for (const slip of slips) paidHere.add(`${run.entity_id}/${slip.employee_id}`);
		const beside = held.payroll_run.rows.filter(
			(entry) =>
				entry.entity_id === run.entity_id &&
				entry.payslips.some(({ employee_id }) => mine.has(employee_id))
		);
		const waiting = beside.find(({ $approval }) => $approval != null);
		if (waiting !== undefined)
			return yield* ctx.refuse('errors.payroll_run_waiting', {
				row,
				field: 'state',
				values: { period: waiting.period }
			});
		const since = beside.some((entry) =>
			others.some(
				({ id, state, updated_at }) =>
					id === entry.id && state === 'CLOSED' && updated_at > run.updated_at
			)
		);
		if (twice || since)
			return yield* ctx.refuse('errors.payroll_run_worked_out_again', { row, field: 'state' });

		// what it paid fell in the employment, by its cutoff, or by the last day of someone who left; off cycle, by the last
		// closed month's
		const month = run.kind === 'ON_CYCLE' ? run : last;
		const coverage = month?.salary_coverage;
		const through = String(coverage?.to ?? '');
		const cutoff =
			coverage === undefined ? '' : attendanceOf(schedule, { from: coverage.from, to: through }).to;
		const due = (employment: string, on: string) => {
			const stint = stints.get(idOf('employment', employment));
			if (stint === undefined || stint.entity_id !== run.entity_id || !mine.has(stint.employee_id))
				return false;
			// whichever stint an entry was keyed on, the one in force on its day pays it
			return (stintsOf.get(stint.employee_id) ?? []).some(
				({ entity_id, effective_range: range }) =>
					entity_id === run.entity_id &&
					covers(range, on, on) &&
					on <= (range.to != null && range.to <= through ? through : cutoff)
			);
		};
		const link = <
			R extends { readonly id: string; readonly revision: number; readonly $approval?: unknown }
		>(
			rows: readonly R[],
			isDue: (row: R) => boolean
		) => ({
			update: rows
				.filter((row) => row.$approval == null && isDue(row))
				.map(({ id, revision }: Pick<R, 'id' | 'revision'>) => ({
					target: { id, revision },
					set: { payroll_run_id: run.id }
				}))
		});
		links.push({
			leave_catalog_entry: link(held.leave_catalog_entry.rows, (entry) => {
				const days = entry.leave_catalog_entry_day.map((day) => day.incurred_on).toSorted();
				const on = entry.encashment ? days[0] : days.at(-1);
				return on !== undefined && due(entry.employment_id, on);
			}),
			claim_catalog_entry: link(held.claim_catalog_entry.rows, (entry) =>
				due(entry.employment_id, entry.incurred_on)
			),
			adhoc_catalog_entry: link(held.adhoc_catalog_entry.rows, (entry) =>
				due(entry.employment_id, entry.incurred_on)
			),
			loan_catalog_entry_repayment: link(
				held.loan_catalog_entry_repayment.rows,
				(entry) => entry.paid_on != null && due(entry.employment_id, entry.paid_on)
			)
		});

		// what could not be taken back waits for the person's next payslip: someone who has left owes it to HR
		const until = run.kind === 'ON_CYCLE' ? String(run.salary_coverage.to) : through;
		const recoveries = [];
		for (const slip of slips) {
			const owed = linesOf(slip.breakdown).find(
				(line) => line.code === RECOVERY && line.period === undefined
			)?.amount;
			if (owed === undefined) continue;
			const leaves = held.employment.rows
				.filter(
					(stint) => stint.employee_id === slip.employee_id && stint.entity_id === run.entity_id
				)
				.every(({ effective_range: range }) => range.to != null && range.to <= until);
			if (!leaves) {
				if (run.kind === 'ON_CYCLE') continue;
				return yield* ctx.refuse('errors.payroll_run_carry_takes_back', { row, field: 'state' });
			}
			const occurrence_key = `recovery:${slip.employment_id}:${run.period}${run.kind === 'ON_CYCLE' ? '' : `:${run.id}`}`;
			if (held.obligation.rows.some((task) => task.occurrence_key === occurrence_key)) continue;
			recoveries.push({
				amount: Number(owed),
				employee_id: slip.employee_id,
				employment_id: slip.employment_id,
				title: `Recover ${FORMAT_MONEY.format(Number(owed))} outside payroll: the last payslip (${run.period}) ended at zero and this person has left`,
				occurrence_key
			});
		}
		const [only] = recoveries;
		if (recoveries.length > 1)
			owing.push({
				entity_id: run.entity_id,
				title: `Recover outside payroll · ${run.period} · ${recoveries.length} final payslips`,
				occurrence_key: `recovery:RUN:${run.id}`,
				cases: recoveries
			});
		else if (only !== undefined) {
			const { amount: _amount, ...task } = only;
			owing.push({ entity_id: run.entity_id, ...task });
		}
	}
	const linked = <M extends keyof CarriedWrites>(model: M) => {
		const update = links.flatMap((carried) => carried[model]?.update ?? []);
		return update.length === 0 ? {} : { [model]: { update } };
	};
	return {
		...posted,
		...linked('leave_catalog_entry'),
		...linked('claim_catalog_entry'),
		...linked('adhoc_catalog_entry'),
		...linked('loan_catalog_entry_repayment'),
		...(owing.length === 0 ? {} : { obligation: { create: owing } })
	};
});
