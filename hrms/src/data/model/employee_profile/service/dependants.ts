import { PlainDate, type EffectCtx } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import { isExit, termsChange } from './person.js';
import { inForce } from '../../../../service/dated/+service.js';
import {
	addDays,
	getErrorMessage,
	Refusal,
	type JsonObject
} from '../../../../service/foundation/+service.js';
import { buildLoanSchedule } from '../../entry/loan_catalog_entry/service/loan_schedule.js';
import { closedCycles, closedTo } from '../../entry/loan_catalog_entry/service/loan_settlement.js';
import { idsOf, queryRows } from '../../../../service/reads/io.js';
import { objectValue } from '../../../../service/foundation/+service.js';

/**
 * What an exit leaves besides pay. The last payslip settles the leave itself (`run_calculation.ts`), so nothing is
 * raised for it. This routine keeps the rest in step with the person's stints: the tasks an exit raised, contract
 * renewal tasks once an exit or renewal is recorded, and a loan's final settlement.
 */
/** The stints among these that are exits now, each with its last day. */
export const exitsIn = (chain: readonly JsonObject[]): ReadonlyMap<string, string> =>
	new Map(
		chain.filter(isExit).map((row) => [String(row.id), String(objectValue(row.effective_range).to)])
	);

/**
 * What the exits of these people's stints leave besides pay, kept in step with the stints as they now stand, in
 * two reads and one write, safe to repeat: a cancelled exit's loan still holding a final settlement no closed month took goes back to monthly instalments, and
 * open exit tasks that no longer stand, or answered an earlier last day, are superseded, and opened again when their
 * exit stands again; so are the tasks to renew a contract that has ended or been renewed. One HR waived stays waived.
 */
export const reconcile = Effect.fn('dependants.reconcile')(function* (
	ctx: Pick<
		EffectCtx<'employment', 'create' | 'update' | 'delete'>,
		'query' | 'create' | 'update' | 'delete' | 'transaction'
	>,
	employees: readonly string[]
) {
	// every stint of each person: a task or loan hangs on the stint whose exit it answered
	const people = idsOf('employee_profile', employees);
	const { employment: stints } = yield* queryRows({
		employment: ctx.query.employment({
			name: 'payroll',
			where: { employee_id: { in: people } },
			limit: 10000
		})
	});
	if (stints.length === 0) return;
	const mine = {
		employment_id: {
			in: idsOf(
				'employment',
				stints.map((row) => row.id)
			)
		}
	};
	const found = yield* queryRows({
		loan_catalog_entry: ctx.query.loan_catalog_entry({ name: 'row', where: mine, limit: 10000 }),
		loan_catalog_entry_repayment: ctx.query.loan_catalog_entry_repayment({
			name: 'row',
			where: mine,
			limit: 10000
		}),
		obligation: ctx.query.obligation({
			name: 'row',
			where: {
				...mine,
				kind: { in: ['EXIT_DUTY', 'CONTRACT_RENEWAL'] },
				state: { in: ['OPEN', 'SUPERSEDED'] }
			},
			limit: 10000
		})
	});
	const exits = exitsIn(stints);
	const cancelled = new Set(stints.map((row) => row.id).filter((id) => !exits.has(id)));

	// A cancelled exit's loan still holding the final settlement no closed month took goes back to monthly instalments.
	const remove = new Set<string>();
	const instalments = [];
	const repayments = Map.groupBy(found.loan_catalog_entry_repayment, (row) => row.loan_id);
	const settled = found.loan_catalog_entry.filter(
		(loan) =>
			cancelled.has(loan.employment_id) &&
			(repayments.get(loan.id) ?? []).some((row) => row.kind === 'FINAL_SETTLEMENT')
	);
	// what closed months took, read only where a settlement stands to be put back
	const closed = closedCycles(people);
	const cycles =
		settled.length === 0
			? undefined
			: yield* Effect.all(
					{
						payroll_run: ctx.query.payroll_run(closed.payroll_run),
						payslip: ctx.query.payslip(closed.payslip)
					},
					{ concurrency: 'unbounded' }
				);
	const reach = new Map(
		stints.map((row) => {
			const { to } = objectValue(row.effective_range);
			return [
				row.id,
				cycles === undefined ? '' : closedTo(cycles, row.id, typeof to === 'string' ? to : null)
			] as const;
		})
	);
	for (const loan of settled) {
		const rows = (repayments.get(loan.id) ?? []).map((row) => ({
			...row,
			taken: row.paid_on != null && String(row.paid_on) <= (reach.get(row.employment_id) ?? '')
		}));
		if (!rows.some((row) => row.kind === 'FINAL_SETTLEMENT' && !row.taken)) continue;
		const period = objectValue(loan.repayment_period);
		const plan = yield* Effect.try({
			try: () =>
				buildLoanSchedule({
					principal: loan.quantity,
					from: String(period.from),
					to: String(period.to),
					repayments: rows.map((row) => ({
						id: row.id,
						amount: row.amount,
						paid_on: String(row.paid_on),
						taken: row.taken
					}))
				}),
			catch: (error) => new Refusal({ message: getErrorMessage(error) })
		});
		for (const id of plan.remove) remove.add(id);
		instalments.push(
			...plan.create.map((item) => ({
				employment_id: loan.employment_id,
				loan_id: loan.id,
				amount: BigDecimal.format(BigDecimal.fromNumberUnsafe(item.amount)),
				paid_on: PlainDate.unsafe(item.paid_on)
			}))
		);
	}
	const gone = found.loan_catalog_entry_repayment.flatMap(({ id, revision }) =>
		remove.has(id) ? [{ target: { id, revision } }] : []
	);

	// The tasks: each ends its key with the day it answers, and is open while that day stands. The reason is for HR to read.
	const tasks = found.obligation;
	const termsByStint = tasks.some((task) => task.kind === 'CONTRACT_RENEWAL')
		? Map.groupBy(
				(yield* queryRows({
					contract_terms: ctx.query.contract_terms({ name: 'row', where: mine, limit: 10000 })
				})).contract_terms,
				(row) => String(row.employment_id)
			)
		: new Map<string, readonly JsonObject[]>();
	const endOf = new Map(
		stints.map((row) => [String(row.id), objectValue(row.effective_range).to ?? null])
	);
	/** Why a task no longer stands, or nothing while it does. */
	const superseded = (task: (typeof tasks)[number]): string | null => {
		const stint = String(task.employment_id);
		const day = task.occurrence_key.split(':').at(-1) ?? '';
		if (task.kind === 'EXIT_DUTY') {
			const to = exits.get(stint);
			if (to === undefined) return 'The exit was cancelled.';
			return to === day ? null : 'The exit date moved; this task answered the earlier date.';
		}
		if (endOf.get(stint) !== null) return 'The contract end / offboarding has been recorded.';
		const terms = (termsByStint.get(stint) ?? []).map(termsChange);
		const { to } = objectValue(inForce(terms, addDays(day, 1), 1).state.signed_contract_period);
		return typeof to === 'string' && to <= day
			? null
			: 'The contract was renewed or converted to open-ended.';
	};
	const moves = tasks.flatMap((task) => {
		const reason = superseded(task);
		const state = reason === null ? ('OPEN' as const) : ('SUPERSEDED' as const);
		return task.state === state
			? []
			: [
					{
						target: { id: task.id, revision: task.revision },
						set: { state, waiver_reason: reason }
					}
				];
	});

	const writes = [
		...(gone.length === 0 ? [] : [ctx.delete.loan_catalog_entry_repayment(gone)]),
		...(instalments.length === 0 ? [] : [ctx.create.loan_catalog_entry_repayment(instalments)]),
		...(moves.length === 0 ? [] : [ctx.update.obligation(moves)])
	];
	if (writes.length > 0) yield* ctx.transaction(writes);
});
