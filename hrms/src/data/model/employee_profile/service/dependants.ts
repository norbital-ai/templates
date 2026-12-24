import type { EffectCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { isExit, termsChange } from './person.js';
import { inForce } from '../../../../lib/dated.js';
import {
	addDays,
	getErrorMessage,
	isJsonObject,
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
const EXIT = 'exit:';
const RENEWAL = 'CONTRACT_RENEWAL:';
/** A task an exit raised: a law's duty (`…:<stint>:exit:<last day>` or `exit:<stint>:…:<last day>`). */
export const isExitDuty = (key: string) => key.includes(':exit:') || key.startsWith(EXIT);
/** A renewal review task raised by `contract_renewal` (`CONTRACT_RENEWAL:<stint>:<endDate>`). */
export const isContractRenewal = (key: string) => key.startsWith(RENEWAL);

const CHAIN = ['id', 'employee_id', 'effective_range', 'entity_id'] as const;

/** The stints among these that are exits now, each with its last day. */
export const exitsIn = (
	chain: readonly JsonObject[],
	entities: readonly JsonObject[]
): ReadonlyMap<string, string> => {
	const lineage = new Map(entities.map((row) => [String(row.id), String(row.settings_code)]));
	return new Map(
		chain
			.filter((row) => isExit(row, chain, lineage))
			.map((row) => [String(row.id), String(objectValue(row.effective_range).to)])
	);
};

/**
 * What the exits of these people's stints leave besides pay, kept in step with the stints as they now stand, in
 * two reads and one write, safe to repeat: a cancelled exit's loan still holding a final settlement no closed month took goes back to monthly instalments, and
 * open exit tasks that no longer stand, or answered an earlier last day, are waived; one this routine waived is reopened
 * when its exit stands again. A task HR waived for its own reason stays.
 */
export const reconcile = Effect.fn('dependants.reconcile')(function* (
	ctx: Pick<EffectCtx, 'act' | 'query'>,
	employees: readonly string[]
) {
	// every stint of each person, and the law of each company they worked for: a task or loan hangs on the stint whose
	// exit it answered
	const people = idsOf('employee_profile', employees);
	const { employment: stints = [], entity: entities = [] } = yield* queryRows(ctx.query, {
		employment: {
			where: { employee_id: { in: people } },
			fields: [...CHAIN],
			limit: 10000
		},
		entity: {
			where: { employment: { some: { employee_id: { in: people } } } },
			fields: ['id', 'settings_code'],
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
			where: mine,
			fields: ['id', 'revision', 'employment_id', 'occurrence_key', 'state', 'waiver_reason'],
			limit: 10000
		}
	});
	const exits = exitsIn(stints, entities);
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

	// The tasks: what this routine waived, it reopens when the fact stands again.
	const CANCELLED = 'The exit was cancelled.';
	const MOVED = 'The exit date moved; this task answered the earlier date.';
	const CONTRACT_ENDED = 'The contract end / offboarding has been recorded.';
	const CONTRACT_RENEWED = 'The contract was renewed or converted to open-ended.';
	const tasks = found.obligation ?? [];
	const hasRenewals = tasks.some((task) => isContractRenewal(task.occurrence_key));
	const termsByStint = hasRenewals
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
	const stintById = new Map(stints.map((row) => [String(row.id), row]));
	const moves = tasks.flatMap((task): JsonObject[] => {
		const key = task.occurrence_key;
		const target = { id: task.id, revision: task.revision };
		if (isExitDuty(key)) {
			const to = exits.get(String(task.employment_id));
			const due = to !== undefined && key.endsWith(`:${to}`);
			if (task.state === 'OPEN' && !due)
				return [
					{
						target,
						set: { state: 'WAIVED', waiver_reason: to === undefined ? CANCELLED : MOVED }
					}
				];
			if (task.state === 'WAIVED' && due && [CANCELLED, MOVED].includes(String(task.waiver_reason)))
				return [{ target, set: { state: 'OPEN', waiver_reason: null } }];
			return [];
		}
		if (isContractRenewal(key)) {
			const parts = key.split(':');
			const stintId = parts[1] ?? String(task.employment_id ?? '');
			const endDate = parts[2] ?? '';
			const stint = stintById.get(stintId);
			const stintEnd = stint === undefined ? null : (objectValue(stint.effective_range).to ?? null);
			let reason: string | null = null;
			if (stint === undefined || stintEnd !== null) {
				reason = CONTRACT_ENDED;
			} else if (endDate !== '') {
				const changes = (termsByStint.get(stintId) ?? []).map(termsChange);
				const nextFolded = inForce(changes, addDays(endDate, 1), 1).state;
				const nextPeriod = isJsonObject(nextFolded.signed_contract_period)
					? nextFolded.signed_contract_period
					: null;
				const nextEnd = typeof nextPeriod?.to === 'string' ? nextPeriod.to : null;
				if (nextEnd === null || nextEnd > endDate) reason = CONTRACT_RENEWED;
			}
			const due = reason === null;
			if (task.state === 'OPEN' && !due)
				return [{ target, set: { state: 'WAIVED', waiver_reason: reason } }];
			if (
				task.state === 'WAIVED' &&
				due &&
				[CONTRACT_ENDED, CONTRACT_RENEWED].includes(String(task.waiver_reason))
			)
				return [{ target, set: { state: 'OPEN', waiver_reason: null } }];
		}
		return [];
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
