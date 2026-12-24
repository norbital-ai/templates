import type { Row, WriteCtx } from '@norbital-ai/fuselage';
import { Array as Arr, Effect } from 'effect';
import { jsonObject } from '../../../../lib/foundation.js';
import { idsOf } from '../../../../lib/reads.js';
import { postingsUndone } from '../../employee_profile/employee_balance/service/service.js';
import { tasksRaised } from '../../jurisdiction/service/registrations.js';
import { linesOf, RECOVERY, recoveryKey } from './payslip_breakdown.js';
import { refusing } from './refusals.js';

type Run = Pick<Row<'payroll_run'>, 'id' | 'entity_id' | 'pay_group_id' | 'period' | 'kind'>;
/** What a task the closing of a run raised is keyed by once the run is reopened, until it is deleted. */
export const TAKEN_BACK = 'REOPENED:';
/** The most values one list of a read takes. */
const VALUES_A_LIST = 1_000;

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
	const known = yield* ctx.query({
		payroll_run: {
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
		},
		payslip: { where: { payroll_run_id: { in: ids } }, limit: 10000 }
	});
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
	// the tasks the close raised, asked of the law as if none were on file: one a company has for a month is shared by
	// every run that pays it
	const [ofMaking, ofRuns, ofSlips] = yield* Effect.all(
		[
			// raised as the run was made, so no closing's: a draft keeps them
			tasksRaised(
				ctx.query,
				'create',
				'payroll_run',
				closed.map((after) => ({ after }))
			),
			tasksRaised(
				ctx.query,
				'update',
				'payroll_run',
				closed.map((after) => ({ before: { ...after, state: 'DRAFT' }, after }))
			),
			tasksRaised(
				ctx.query,
				'create',
				'payslip',
				known.payslip.rows.map((after) => ({ after }))
			)
		],
		{ concurrency: 'unbounded' }
	).pipe(refusing(ctx));
	const recovery = new Set(
		runs.flatMap(({ run }) =>
			(slipsOf.get(run.id) ?? []).flatMap((slip) =>
				linesOf(slip.breakdown).some((line) => line.code === RECOVERY && line.period === undefined)
					? [recoveryKey(run, slip.employment_id)]
					: []
			)
		)
	);
	const marked = {
		where: { payroll_run_id: { in: ids } },
		fields: ['revision', 'payroll_run_id'],
		limit: 10000
	} as const;
	const [held, posted] = yield* Effect.all(
		[
			ctx.query({
				// whichever company they were paid by: their year runs on from one to the next
				payroll_run: {
					where: {
						not: { id: { in: ids } },
						payslips: { some: { employee_id: { in: people } } }
					},
					fields: ['period', 'state', 'updated_at'],
					payslips: { where: { employee_id: { in: people } }, fields: ['employee_id'] },
					limit: 10000,
					as_of: 'approved'
				},
				obligation: {
					where: {
						entity_id: { in: runs.map(({ run }) => run.entity_id) },
						or: [
							...ids.map((id) => ({ occurrence_key: { like: `%${id}%` } })),
							...Arr.chunksOf([...recovery, ...ofRuns, ...ofSlips], VALUES_A_LIST).map((keys) => ({
								occurrence_key: { in: keys }
							}))
						]
					},
					fields: [
						'revision',
						'entity_id',
						'title',
						'occurrence_key',
						'state',
						'updated_at',
						'tax_inputs'
					],
					limit: 10000
				},
				leave_catalog_entry: marked,
				claim_catalog_entry: marked,
				adhoc_catalog_entry: marked,
				loan_catalog_entry_repayment: marked
			}),
			postingsUndone(
				ctx.query,
				ids.map((id) => `payroll_run:${id}`),
				people
			).pipe(refusing(ctx))
		],
		{ concurrency: 'unbounded' }
	);
	/** Raised by the closing of this run alone: not as it was made, and not one its company has for the month. */
	const own = (task: { readonly occurrence_key: string }, run: Run) =>
		recovery.has(task.occurrence_key) ||
		(task.occurrence_key.includes(run.id) && !ofMaking.includes(task.occurrence_key));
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
		const done = held.obligation.rows.find(
			(task) =>
				task.entity_id === run.entity_id &&
				(own(task, run)
					? task.state !== 'OPEN'
					: !ofMaking.includes(task.occurrence_key) &&
						task.state === 'FULFILLED' &&
						String(task.updated_at) > String(worked ?? ''))
		);
		if (done !== undefined)
			return yield* ctx.refuse(
				done.state === 'WAIVED'
					? 'errors.payroll_run_reopen_task_waived'
					: 'errors.payroll_run_reopen_task_done',
				{ row, field: 'state', values: { task: done.title } }
			);
	}
	const raised = held.obligation.rows.filter(
		(task) => task.state === 'OPEN' && runs.some(({ run }) => own(task, run))
	);
	const yearly = raised.filter((task) => task.occurrence_key.startsWith('ANNUAL:'));
	const filed =
		yearly.length === 0
			? []
			: (yield* ctx.query({
					tax_filing: {
						where: { obligation_id: { in: yearly.map(({ id }) => id) } },
						fields: ['obligation_id'],
						limit: 10000
					}
				})).tax_filing.rows;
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
				({ payroll_run_id }) => !offCycle.has(String(payroll_run_id))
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
					set: { occurrence_key: `${TAKEN_BACK}${id}` }
				}))
		}
	};
});
