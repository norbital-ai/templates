import type { CarriedWrites, Row, WriteCtx } from '@norbital-ai/fuselage';
import { Array as Arr, Effect } from 'effect';
import { jsonObject } from '../../../../service/foundation/+service.js';
import { idsOf } from '../../../../service/reads/io.js';
import { objectValue } from '../../../../service/foundation/+service.js';
import { leavePostings } from '../../employee_profile/employee_balance/service/entry_postings.js';
import { validateRegistered } from '../../jurisdiction/service/registrations.js';
import { cycleOf, cycleStarted, cyclesThrough } from './pay_cycle.js';
import { linesOf, RECOVERY, recoveryKey } from './payslip_breakdown.js';
import { refusing } from './refusals.js';

type Ctx = WriteCtx<'payroll_run'>;
type Run = Pick<
	Row<'payroll_run'>,
	'id' | 'entity_id' | 'pay_group_id' | 'period' | 'kind' | 'salary_coverage' | 'updated_at'
>;
/** What a run is shown on once it has paid it. */
type Entry =
	| 'leave_catalog_entry'
	| 'claim_catalog_entry'
	| 'adhoc_catalog_entry'
	| 'loan_catalog_entry_repayment';
/** The most ids one list of a read takes. */
const IDS_A_LIST = 10_000;
type Owing = NonNullable<NonNullable<CarriedWrites['obligation']>['create']>[number];

const FORMAT_MONEY = new Intl.NumberFormat('en', {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
	useGrouping: false
});

/**
 * Closes runs: what they come to is paid from here on. It calculates nothing, so a run closes at what HR saw. It checks
 * that months close in order and that the draft counts everything paid to its people since, and carries what follows: the
 * leave a payslip gave or settled, the run on each entry its payslips say they paid, and a task for what a leaver still
 * owes.
 */
export const closing = Effect.fn('payroll.closing')(function* (
	ctx: Ctx,
	runs: readonly { readonly row: number; readonly run: Run }[]
) {
	const ids = runs.map(({ run }) => run.id);
	const entities = [...new Set(runs.map(({ run }) => run.entity_id))];
	const [known, warnings] = yield* Effect.all(
		[
			Effect.all(
				{
					payroll_run: ctx.query.payroll_run({
						name: 'row',
						where: { entity_id: { in: entities } },
						limit: 10000,
						// a run whose closing waits is still a draft, and one whose reopening waits is still closed
						as_of: 'approved'
					}),
					pay_group: ctx.query.pay_group({
						name: 'row',
						where: { entity_id: { in: entities } },
						limit: 10000
					}),
					payslip: ctx.query.payslip({
						name: 'row',
						where: { payroll_run_id: { in: ids } },
						limit: 10000
					})
				},
				{ concurrency: 'unbounded' }
			),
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
		plans.push({ row, run, last });
	}
	// the run of each entry the payslips paid
	const paidBy = new Map<string, Run['id']>();
	// a payslip worked out before payslips named what they pay
	const unnamed = new Set<Run['id']>();
	for (const slip of known.payslip.rows) {
		const { entries } = objectValue(slip.breakdown);
		if (Array.isArray(entries))
			for (const entry of entries) paidBy.set(String(entry), slip.payroll_run_id);
		else unnamed.add(slip.payroll_run_id);
	}
	// nothing names an on-cycle run before it is closed, but an entry whose own change waited while the run was reopened
	const onCycle = runs.flatMap(({ run }) => (run.kind === 'ON_CYCLE' ? [run.id] : []));
	const paidOf = <M extends Entry>(model: M) =>
		({
			name: 'paid',
			where: {
				or: [
					{ payroll_run_id: { in: onCycle } },
					...Arr.chunksOf([...paidBy.keys()], IDS_A_LIST).map((ids) => ({
						id: { in: idsOf(model, ids) }
					}))
				]
			},
			limit: 10000
		}) as const;
	const [held, posted] = yield* Effect.all(
		[
			Effect.all(
				{
					// the runs that hold the same people: one that waits for approval to close or reopen, or closed since this
					// was worked out
					payroll_run: ctx.query.payroll_run({
						name: 'paid',
						where: {
							id: {
								in: others
									.filter(
										(entry) =>
											entry.state !== 'CLOSED' ||
											entry.$approval != null ||
											runs.some(({ run }) => entry.updated_at > run.updated_at)
									)
									.map(({ id }) => id)
							},
							payslips: { some: { employee_id: { in: people } } }
						},
						limit: 10000
					}),
					employment: ctx.query.employment({
						name: 'row',
						where: { employee_id: { in: people }, entity_id: { in: entities } },
						limit: 10000
					}),
					obligation: ctx.query.obligation({
						name: 'row',
						where: { entity_id: { in: entities }, kind: { eq: 'RECOVERY' } },
						limit: 10000
					}),
					leave_catalog_entry: ctx.query.leave_catalog_entry(paidOf('leave_catalog_entry')),
					claim_catalog_entry: ctx.query.claim_catalog_entry(paidOf('claim_catalog_entry')),
					adhoc_catalog_entry: ctx.query.adhoc_catalog_entry(paidOf('adhoc_catalog_entry')),
					loan_catalog_entry_repayment: ctx.query.loan_catalog_entry_repayment(
						paidOf('loan_catalog_entry_repayment')
					)
				},
				{ concurrency: 'unbounded' }
			),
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
	const owing: Owing[] = [];
	const paidHere = new Set<string>();
	for (const { row, run, last } of plans) {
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
		if (twice || since || unnamed.has(run.id))
			return yield* ctx.refuse('errors.payroll_run_worked_out_again', { row, field: 'state' });

		// what could not be taken back waits for the person's next payslip: someone who has left owes it to HR
		const until = String((run.kind === 'ON_CYCLE' ? run : last)?.salary_coverage.to ?? '');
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
			const occurrence_key = recoveryKey(run, slip.employment_id);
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
				kind: 'RECOVERY',
				title: `Recover outside payroll · ${run.period} · ${recoveries.length} final payslips`,
				occurrence_key: `recovery:RUN:${run.id}`,
				cases: recoveries
			});
		else if (only !== undefined) {
			const { amount: _amount, ...task } = only;
			owing.push({ entity_id: run.entity_id, kind: 'RECOVERY', ...task });
		}
	}
	const shownOn = <
		R extends {
			readonly id: string;
			readonly revision: number;
			readonly payroll_run_id: { readonly id: Run['id']; readonly state: string } | null;
			readonly $approval?: unknown;
		}
	>(
		rows: readonly R[]
	) => ({
		update: rows.flatMap((row) => {
			const { id, revision }: Pick<R, 'id' | 'revision'> = row;
			const run = paidBy.get(id);
			const named = row.payroll_run_id;
			if (row.$approval != null || run === named?.id) return [];
			// one that names this run is not paid by it any more
			if (named != null && onCycle.includes(named.id))
				return [{ target: { id, revision }, set: { payroll_run_id: run ?? null } }];
			// one an off-cycle draft names is taken from it: this run has paid it. One a closed run is shown on stays its own
			return run === undefined || named?.state === 'CLOSED'
				? []
				: [{ target: { id, revision }, set: { payroll_run_id: run } }];
		})
	});
	return {
		...posted,
		leave_catalog_entry: shownOn(held.leave_catalog_entry.rows),
		claim_catalog_entry: shownOn(held.claim_catalog_entry.rows),
		adhoc_catalog_entry: shownOn(held.adhoc_catalog_entry.rows),
		loan_catalog_entry_repayment: shownOn(held.loan_catalog_entry_repayment.rows),
		...(owing.length === 0 ? {} : { obligation: { create: owing } })
	};
});
