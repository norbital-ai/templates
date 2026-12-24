import type { EffectCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { isExit, termsChange } from './person.js';
import { inForce } from '../../../../lib/dated.js';
import {
	addDays,
	getErrorMessage,
	Refusal,
	type Json,
	type JsonObject
} from '../../../../lib/foundation.js';
import { buildLoanSchedule } from '../../entry/loan_catalog_entry/service/loan_schedule.js';
import { closedCycles, closedTo } from '../../entry/loan_catalog_entry/service/loan_settlement.js';
import { idsOf, objectValue, queryRows } from '../../../../lib/reads.js';

/**
 * What an exit leaves besides pay. The last payslip settles the leave itself (`run_calculation.ts`), so nothing is
 * raised for it. This routine keeps the rest in step with the person's stints: the tasks an exit raised, contract
 * renewal tasks once an exit or renewal is recorded, and a loan's final settlement.
 */
const CHAIN = ['id', 'employee_id', 'effective_range', 'ending'] as const;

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
	ctx: Pick<EffectCtx, 'act' | 'query'>,
	employees: readonly string[]
) {
	// every stint of each person: a task or loan hangs on the stint whose exit it answered
	const people = idsOf('employee_profile', employees);
	const { employment: stints = [] } = yield* queryRows(ctx.query, {
		employment: {
			where: { employee_id: { in: people } },
			fields: [...CHAIN],
			limit: 10000
		}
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
	const found = yield* queryRows(ctx.query, {
		loan_catalog_entry: {
			where: mine,
			fields: ['id', 'entity_id', 'employment_id', 'quantity', 'repayment_period'],
			limit: 10000
		},
		loan_catalog_entry_repayment: {
			where: mine,
			fields: ['id', 'revision', 'employment_id', 'loan_id', 'amount', 'paid_on', 'kind'],
			limit: 10000
		},
		obligation: {
			where: {
				...mine,
				kind: { in: ['EXIT_DUTY', 'CONTRACT_RENEWAL'] },
				state: { in: ['OPEN', 'SUPERSEDED'] }
			},
			fields: ['id', 'revision', 'employment_id', 'kind', 'occurrence_key', 'state'],
			limit: 10000
		}
	});
	const exits = exitsIn(stints);
	const cancelled = new Set(stints.map((row) => row.id).filter((id) => !exits.has(id)));

	// A cancelled exit's loan still holding the final settlement no closed month took goes back to monthly instalments.
	const remove: string[] = [];
	const instalments: JsonObject[] = [];
	const repayments = Map.groupBy(found.loan_catalog_entry_repayment ?? [], (row) => row.loan_id);
	const settled = (found.loan_catalog_entry ?? []).filter(
		(loan) =>
			cancelled.has(loan.employment_id) &&
			(repayments.get(loan.id) ?? []).some((row) => row.kind === 'FINAL_SETTLEMENT')
	);
	// what closed months took, read only where a settlement stands to be put back
	const cycles =
		settled.length === 0
			? []
			: (yield* ctx.query({ payroll_run: closedCycles(people) })).payroll_run.rows;
	const reach = new Map(
		stints.map((row) => {
			const { to } = objectValue(row.effective_range);
			return [row.id, closedTo(cycles, row.id, typeof to === 'string' ? to : null)] as const;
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
		remove.push(...plan.remove);
		instalments.push(
			...plan.create.map((item) => ({
				entity_id: loan.entity_id,
				employment_id: loan.employment_id,
				loan_id: loan.id,
				amount: item.amount,
				paid_on: item.paid_on
			}))
		);
	}
	const revisions = new Map(
		(found.loan_catalog_entry_repayment ?? []).map((row) => [String(row.id), row.revision])
	);

	// The tasks: each ends its key with the day it answers, and is open while that day stands. The reason is for HR to read.
	const tasks = found.obligation ?? [];
	const termsByStint = tasks.some((task) => task.kind === 'CONTRACT_RENEWAL')
		? Map.groupBy(
				(yield* queryRows(ctx.query, {
					contract_terms: {
						where: mine,
						fields: ['id', 'employment_id', 'effective_from', 'signed_contract_period', 'clears'],
						limit: 10000
					}
				})).contract_terms ?? [],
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
	const moves = tasks.flatMap((task): JsonObject[] => {
		const reason = superseded(task);
		const state = reason === null ? 'OPEN' : 'SUPERSEDED';
		return task.state === state
			? []
			: [
					{
						target: { id: task.id, revision: task.revision },
						set: { state, waiver_reason: reason }
					}
				];
	});

	const acts: Record<string, Json> = Object.fromEntries(
		[
			[
				'loan_catalog_entry_repayment.delete',
				remove.map((id) => ({ target: { id, revision: revisions.get(id) ?? null } }))
			] as const,
			['loan_catalog_entry_repayment.create', instalments] as const,
			['obligation.update', moves] as const
		].filter(([, input]) => input.length > 0)
	);
	if (Object.keys(acts).length > 0) yield* ctx.act(acts);
});
