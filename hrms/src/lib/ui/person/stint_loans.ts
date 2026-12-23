import { new_id, type Id, type PlainDate, type ReadAnswer } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime } from 'effect';
import type { Law } from '../../../data/model/jurisdiction/service/law.js';
import type { Json, JsonObject } from '../../foundation.js';
import {
	FINAL_SETTLEMENT,
	loanDisposition,
	newLoanRepayments
} from '../../../data/model/entry/loan_catalog_entry/service/loan_schedule.js';

/** The stint a person leaves, as its loans name it. */
export type Leaving = {
	readonly id: Id<'employment'>;
	readonly entity_id: Id<'entity'>;
};
/** Rows by callable, for one `ctx.act` map: planned in the order its callables were added. */
export type Writes = Record<string, Json[]>;

const add = (writes: Writes, callable: string, rows: readonly Json[]) => {
	if (rows.length > 0) (writes[callable] ??= []).push(...rows);
};
const plain = (amount: number) =>
	new Intl.NumberFormat('en', { useGrouping: false, maximumFractionDigits: 20 }).format(amount);

/** A stored decimal, exactly. */
const decimalOf = (value: unknown) => BigDecimal.fromStringUnsafe(String(value ?? 0));
const ZERO = BigDecimal.make(0n, 0);

/**
 * Each loan less what payroll has already repaid, in exact decimals: the stored amounts' own scale, never a float
 * remainder. An open instalment does not count until a closed run takes it.
 */
export function outstandingOf<L extends { readonly id: unknown; readonly quantity: unknown }>(
	loanRows: readonly L[],
	repayments: readonly {
		readonly loan_id: unknown;
		readonly amount: unknown;
		readonly payroll_run_id?: unknown;
	}[]
) {
	const paid = new Map<string, BigDecimal.BigDecimal>();
	for (const row of repayments) {
		if (row.payroll_run_id == null) continue;
		const key = String(row.loan_id);
		paid.set(key, BigDecimal.sum(paid.get(key) ?? ZERO, decimalOf(row.amount)));
	}
	return loanRows
		.map((row) => ({
			row,
			amount: BigDecimal.subtract(decimalOf(row.quantity), paid.get(String(row.id)) ?? ZERO)
		}))
		.filter((item) => BigDecimal.isPositive(item.amount))
		.map((item) => ({ row: item.row, amount: BigDecimal.toNumberUnsafe(item.amount) }));
}

/** A stint's loans and instalments with the revisions a write targets: the read a leaver's or a transfer's plan takes. */
export const loansRead = (stint: Id<'employment'>) =>
	({
		loan_catalog_entry: {
			where: { employment_id: { eq: stint } },
			fields: ['id', 'revision', 'catalog_code', 'quantity', 'repayment_period'],
			limit: 10000
		},
		loan_catalog_entry_repayment: {
			where: { employment_id: { eq: stint } },
			fields: ['id', 'revision', 'loan_id', 'amount', 'payroll_run_id'],
			limit: 10000
		}
	}) as const;
export type Loans = ReadAnswer<ReturnType<typeof loansRead>>;

/** The outstanding loans, and the instalments of theirs no run has taken. */
const position = (held: Loans) => {
	const outstanding = outstandingOf(
		held.loan_catalog_entry.rows,
		held.loan_catalog_entry_repayment.rows
	);
	const loans = new Set(outstanding.map((item) => item.row.id));
	return {
		outstanding,
		open: held.loan_catalog_entry_repayment.rows.filter(
			(row) => loans.has(row.loan_id) && row.payroll_run_id == null
		)
	};
};
const targetOf = (row: { readonly id: string; readonly revision: number }) => ({
	target: { id: row.id, revision: row.revision }
});

/**
 * A leaver's loans: final pay takes what is outstanding of each, whole, on the last day, in place of the instalments
 * no run has taken. The statute leaves final pay out of the monthly cap; what it cannot cover is carried forward on the
 * last payslip, and the run that pays it names it in one task for HR to recover outside payroll. The rows go in the
 * write that ends the stint.
 */
export function recoverLoans(held: Loans, current: Leaving, lastDay: PlainDate): Writes {
	const { outstanding, open } = position(held);
	const writes: Writes = {};
	if (outstanding.length === 0) return writes;
	add(writes, 'loan_catalog_entry_repayment.delete', open.map(targetOf));
	add(
		writes,
		'loan_catalog_entry_repayment.create',
		outstanding.map((item) => ({
			entity_id: current.entity_id,
			employment_id: current.id,
			loan_id: item.row.id,
			amount: plain(item.amount),
			paid_on: lastDay,
			payment_reference: FINAL_SETTLEMENT
		}))
	);
	return writes;
}

/**
 * A transfer as one act map, planned in its order: the old stint ends on `lastDay`, the next (`next`, its first terms
 * and parameters) starts under an id minted here, and the old stint's outstanding loans follow it. Under the same law
 * (`carry`) each loan moves to the next stint and its company, and its write takes its open schedule along. Under
 * another the open schedule goes, and each loan is settled from the old stint's final pay, or opened again on the next
 * stint under the target law's row of its code with a fresh schedule.
 */
export function transferActs(
	held: Loans,
	from: Leaving & {
		readonly revision: number;
		readonly effective_range: { readonly from: PlainDate };
	},
	end: { readonly lastDay: PlainDate; readonly reason: string },
	next: JsonObject,
	target: {
		readonly entityId: Id<'entity'>;
		readonly law: Law;
		readonly carry: boolean;
		readonly settle: boolean;
	}
): Writes {
	const stint = new_id('employment');
	const writes: Writes = {
		'employment.update': [
			{
				target: { id: from.id, revision: from.revision },
				set: {
					effective_range: { from: from.effective_range.from, to: end.lastDay },
					exit_ground: null,
					reason: end.reason
				}
			}
		],
		'employment.create': [{ ...next, id: stint }]
	};
	const { outstanding, open } = position(held);
	if (target.carry) {
		// each loan's own write takes its open instalments along
		const set = { entity_id: target.entityId, employment_id: stint };
		add(
			writes,
			'loan_catalog_entry.update',
			outstanding.map((item) => ({ ...targetOf(item.row), set }))
		);
		return writes;
	}
	add(writes, 'loan_catalog_entry_repayment.delete', open.map(targetOf));
	const start = DateTime.add(DateTime.makeUnsafe(end.lastDay), { days: 1 });
	const first = DateTime.formatIsoDateUtc(start);
	for (const item of outstanding) {
		// the loan keeps its code where the target law has a row of it
		const targetCatalog = target.law.rows.loan_catalog.some(
			(row) => row.code === item.row.catalog_code
		);
		if (
			loanDisposition({ carry: target.carry, settle: target.settle, targetCatalog }) === 'SETTLE'
		) {
			add(writes, 'loan_catalog_entry_repayment.create', [
				{
					entity_id: from.entity_id,
					employment_id: from.id,
					loan_id: item.row.id,
					amount: plain(item.amount),
					paid_on: end.lastDay,
					payment_reference: 'Transfer settlement'
				}
			]);
			continue;
		}
		const oldEnd = item.row.repayment_period.to;
		const to =
			oldEnd !== null && oldEnd > first
				? oldEnd
				: DateTime.formatIsoDateUtc(DateTime.add(start, { months: 12 }));
		// a replacement loan arrives with its schedule
		add(writes, 'loan_catalog_entry.create', [
			{
				entity_id: target.entityId,
				employment_id: stint,
				catalog_code: item.row.catalog_code,
				quantity: plain(item.amount),
				repayment_period: { from: first, to },
				repayments: newLoanRepayments(
					{ entity_id: target.entityId, employment_id: stint },
					{ principal: item.amount, from: first, to }
				)
			}
		]);
	}
	return writes;
}
