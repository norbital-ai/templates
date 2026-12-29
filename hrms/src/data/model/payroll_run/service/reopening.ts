import type { Row, WriteCtx } from '@norbital-ai/fuselage';
import { Array as Arr, Effect } from 'effect';
import { jsonObject } from '../../../../service/foundation/+service.js';
import { idsOf } from '../../../../service/reads/io.js';
import { postingsUndone } from '../../employee_profile/employee_balance/service/entry_postings.js';
import { occurrenceKey } from '../../jurisdiction/service/expressions.js';
import { lawOn, type Law } from '../../jurisdiction/service/law.js';
import { linesOf, RECOVERY, recoveryKey } from './payslip_breakdown.js';
import { refusing } from './refusals.js';

type Run = Pick<
	Row<'payroll_run'>,
	'id' | 'entity_id' | 'pay_group_id' | 'period' | 'kind' | 'salary_coverage' | 'pay_date'
>;
/** The most values one list of a read takes. */
const VALUES_A_LIST = 1_000;
/**
 * How the tasks the closing of a run raises are keyed. One of the run alone names it, but for what someone who left owes
 * (`recoveryKey`). One its company has once for a month, a quarter or a year, whichever runs pay it, ends by the company
 * and that period. A law may write either as a hash instead (`occurrence_key`): of itself, the duty, the company and
 * the run or the period. A duty it has once, whatever it pays, names neither, and is nothing the run paid. The law is not
 * asked again what it raises: what its effects read has no bound, a save's reads do.
 */
const keysOf = (run: Run, law: Law | undefined) => {
	const periods = [
		...new Set(
			[run.period, run.salary_coverage.from, run.salary_coverage.to].flatMap((day) => {
				const [year = '', month = ''] = String(day).split('-');
				return [`${year}-${month}`, `${year}-Q${Math.ceil(Number(month) / 3)}`, year];
			})
		)
	];
	const hashed = (of: string) =>
		(law?.rows.registered_effect ?? []).flatMap(({ source_collection, code, effects }) =>
			(source_collection === 'payroll_run' || source_collection === 'payslip') &&
			String(effects).includes('occurrence_key(')
				? [occurrenceKey([law?.code ?? null, String(code), run.entity_id, of])]
				: []
		);
	return {
		own: hashed(run.id),
		shared: periods.flatMap(hashed),
		ends: periods.map((of) => `:${run.entity_id}:${of}`)
	};
};

/**
 * Takes the closing of runs back: from here on nothing was paid by them. It checks that nothing stands on what they
 * paid (a later month of the pay group, a run closed since that pays the same people, one of theirs that waits for
 * approval, a task of the close that is done), and carries the closing undone: the leave it posted, inverted, and the
 * run taken off each entry it paid, and its open tasks taken off their keys. The run is worked out again next
 * (`payroll_calculation`); closed again, it raises them on what it then pays, whether the old ones are deleted yet
 * (`payroll_closed`) or not.
 */
export const reopening = Effect.fn('payroll.reopening')(function* (
	ctx: WriteCtx<'payroll_run'>,
	runs: readonly { readonly row: number; readonly run: Run }[]
) {
	const ids = runs.map(({ run }) => run.id);
	const [known, laws] = yield* Effect.all(
		[
			Effect.all(
				{
					payroll_run: ctx.query.payroll_run({
						name: 'row',
						where: {
							or: [
								{ id: { in: ids } },
								{
									pay_group_id: { in: runs.map(({ run }) => run.pay_group_id) },
									kind: { eq: 'ON_CYCLE' },
									state: { eq: 'CLOSED' }
								}
							]
						},
						limit: 10000,
						// a run whose reopening waits still stands as it was closed
						as_of: 'approved'
					}),
					payslip: ctx.query.payslip({
						name: 'row',
						where: { payroll_run_id: { in: ids } },
						limit: 10000
					})
				},
				{ concurrency: 'unbounded' }
			),
			lawOn(
				ctx.query,
				runs.map(({ run }) => ({ entity: run.entity_id, on: run.pay_date }))
			).pipe(refusing(ctx))
		],
		{ concurrency: 'unbounded' }
	);
	const closed = known.payroll_run.rows.filter(({ id }) => ids.includes(id));
	const slipsOf = Map.groupBy(known.payslip.rows, (slip) => slip.payroll_run_id);
	const people = idsOf(
		'employee_profile',
		known.payslip.rows.map((slip) => slip.employee_id)
	);
	for (const { row, run } of runs) {
		const later = known.payroll_run.rows
			.filter(
				(entry) =>
					run.kind === 'ON_CYCLE' &&
					!ids.includes(entry.id) &&
					entry.pay_group_id === run.pay_group_id &&
					entry.period > run.period
			)
			.toSorted((a, b) => b.period.localeCompare(a.period))[0];
		if (later !== undefined)
			return yield* ctx.refuse('errors.payroll_run_reopen_later_first', {
				row,
				field: 'state',
				values: { period: later.period }
			});
	}
	const recovery = new Set(
		runs.flatMap(({ run }) =>
			(slipsOf.get(run.id) ?? []).flatMap((slip) =>
				linesOf(slip.breakdown).some((line) => line.code === RECOVERY && line.period === undefined)
					? [recoveryKey(run, slip.employment_id)]
					: []
			)
		)
	);
	const keys = new Map(runs.map(({ run }, nth) => [run.id, keysOf(run, laws[nth])]));
	const every = [...keys.values()];
	const marked = {
		name: 'paid',
		where: { payroll_run_id: { in: ids } },
		omit: ['payroll_run_id.state'],
		limit: 10000
	} as const;
	const [held, posted] = yield* Effect.all(
		[
			Effect.all(
				{
					// whichever company they were paid by: their year runs on from one to the next
					payroll_run: ctx.query.payroll_run({
						name: 'paid',
						where: {
							not: { id: { in: ids } },
							payslips: { some: { employee_id: { in: people } } }
						},
						limit: 10000,
						as_of: 'approved'
					}),
					obligation: ctx.query.obligation({
						name: 'row',
						where: {
							entity_id: { in: runs.map(({ run }) => run.entity_id) },
							or: [
								...ids.map((id) => ({ occurrence_key: { like: `%${id}%` } })),
								...Arr.chunksOf(
									[...recovery, ...every.flatMap(({ own, shared }) => [...own, ...shared])],
									VALUES_A_LIST
								).map((exact) => ({ occurrence_key: { in: exact } })),
								...[...new Set(every.flatMap(({ ends }) => ends))].map((end) => ({
									occurrence_key: { like: `%${end}` },
									state: { eq: 'FULFILLED' as const }
								}))
							]
						},
						limit: 10000
					}),
					leave_catalog_entry: ctx.query.leave_catalog_entry(marked),
					claim_catalog_entry: ctx.query.claim_catalog_entry(marked),
					adhoc_catalog_entry: ctx.query.adhoc_catalog_entry(marked),
					loan_catalog_entry_repayment: ctx.query.loan_catalog_entry_repayment(marked)
				},
				{ concurrency: 'unbounded' }
			),
			postingsUndone(
				ctx.query,
				ids.map((id) => `payroll_run:${id}`),
				people
			).pipe(refusing(ctx))
		],
		{ concurrency: 'unbounded' }
	);
	/** Raised by the closing of this run alone, and not one its company has for the period. */
	const own = (task: { readonly occurrence_key: string }, run: Run) =>
		recovery.has(task.occurrence_key) ||
		task.occurrence_key.includes(run.id) ||
		keys.get(run.id)?.own.includes(task.occurrence_key) === true;
	for (const { row, run } of runs) {
		const since = String(closed.find(({ id }) => id === run.id)?.updated_at);
		const mine = new Set((slipsOf.get(run.id) ?? []).map((slip) => slip.employee_id));
		const beside = held.payroll_run.rows.filter(({ payslips }) =>
			payslips.some(({ employee_id }) => mine.has(employee_id))
		);
		const later = beside.find(
			({ state, updated_at }) => state === 'CLOSED' && String(updated_at) > since
		);
		if (later !== undefined)
			return yield* ctx.refuse('errors.payroll_run_reopen_later_first', {
				row,
				field: 'state',
				values: { period: later.period }
			});
		const waiting = beside.find(({ $approval }) => $approval != null);
		if (waiting !== undefined)
			return yield* ctx.refuse('errors.payroll_run_waiting', {
				row,
				field: 'state',
				values: { period: waiting.period }
			});
		// a task of this run alone, or one of its company that was done with this run's pay in it: since its payslips were
		// worked out, which no request that was turned down moves, as it does the run's own `updated_at`
		const worked = (slipsOf.get(run.id) ?? [])
			.map((slip) => String(slip.updated_at))
			.toSorted()
			.at(-1);
		const { shared = [], ends = [] } = keys.get(run.id) ?? {};
		const done = held.obligation.rows.find((task) =>
			own(task, run)
				? task.state !== 'OPEN'
				: (shared.includes(task.occurrence_key) ||
						ends.some((end) => task.occurrence_key.endsWith(end))) &&
					task.state === 'FULFILLED' &&
					String(task.updated_at) > String(worked ?? '')
		);
		if (done !== undefined)
			return yield* ctx.refuse(
				done.state === 'FULFILLED'
					? 'errors.payroll_run_reopen_task_done'
					: 'errors.payroll_run_reopen_task_waived',
				{ row, field: 'state', values: { task: done.title } }
			);
	}
	const raised = held.obligation.rows.filter(
		(task) => task.state === 'OPEN' && runs.some(({ run }) => own(task, run))
	);
	const yearly = raised.filter((task) => task.kind === 'ANNUAL_FILING');
	const filed =
		yearly.length === 0
			? []
			: (yield* ctx.query.tax_filing({
					name: 'default',
					where: { obligation_id: { in: yearly.map(({ id }) => id) } },
					limit: 10000
				})).rows;
	const offCycle = new Set<string>(
		runs.flatMap(({ run }) => (run.kind === 'OFF_CYCLE' ? [run.id] : []))
	);
	const freed = <
		R extends {
			readonly id: string;
			readonly revision: number;
			readonly $approval?: unknown;
		}
	>(
		rows: readonly R[]
	) => ({
		update: rows.flatMap((row) => {
			const { id, revision }: Pick<R, 'id' | 'revision'> = row;
			return row.$approval != null
				? []
				: [{ target: { id, revision }, set: { payroll_run_id: null } }];
		})
	});
	return {
		...posted,
		leave_catalog_entry: freed(held.leave_catalog_entry.rows),
		claim_catalog_entry: freed(held.claim_catalog_entry.rows),
		// an off-cycle run pays the entries that name it: it keeps them until it is deleted
		adhoc_catalog_entry: freed(
			held.adhoc_catalog_entry.rows.filter(
				({ payroll_run_id }) => !offCycle.has(String(payroll_run_id?.id))
			)
		),
		loan_catalog_entry_repayment: freed(held.loan_catalog_entry_repayment.rows),
		obligation: {
			// a yearly filing HR has worked on keeps what they put in it: closed again, the run finds it by its key
			update: raised
				.filter(
					({ id, tax_inputs }) =>
						tax_inputs == null && !filed.some((filing) => filing.obligation_id === id)
				)
				.map(({ id, revision }) => ({
					target: { id, revision },
					// off its key, which the run closed again raises anew
					set: { kind: 'TAKEN_BACK' as const, occurrence_key: `REOPENED:${id}` }
				}))
		}
	};
});
