import { Schema } from 'effect';
import type { PayrollResult } from './rates.js';
import { isJsonObject, type JsonObject } from '../../../../service/foundation/+service.js';
import { objectValue } from '../../../../service/foundation/+service.js';

/** The line that keeps a payslip from ending below zero: what could not be taken back, left for the next one. */
export const RECOVERY = 'RECOVERY_CARRIED';
/** The task a run's closing raises for what the last payslip of someone who has left could not take back. */
export const recoveryKey = (
	run: { readonly id: string; readonly period: string; readonly kind: string },
	employment: string
) => `recovery:${employment}:${run.period}${run.kind === 'OFF_CYCLE' ? `:${run.id}` : ''}`;

type BreakdownLineShape = {
	readonly code: string;
	readonly subtotal: string;
	readonly direction: string;
	readonly party: string;
	readonly source: string;
};

/** Salary-base reductions (proration, absence, unpaid leave, undertime) that reduce basic pay to paid basic before gross pay. */
export const isBaseAdjustmentLine = (line: BreakdownLineShape): boolean =>
	(line.source === 'employment' && line.code === 'PRORATED') ||
	(line.source === 'leave_catalog_entry' &&
		line.direction === 'DEDUCT' &&
		line.subtotal === 'PAID_BASIC') ||
	(line.source === 'roster_entry' &&
		line.code === 'UNDERTIME' &&
		line.direction === 'DEDUCT' &&
		line.subtotal === 'PAID_BASIC');

/** Non-wage employee reimbursements and refunds added at NET, outside gross wages and statutory bases. */
export const isNonWageAdditionLine = (line: BreakdownLineShape): boolean =>
	line.party === 'EMPLOYEE' &&
	line.direction === 'ADD' &&
	line.subtotal === 'NET' &&
	line.code !== RECOVERY;

export const PayslipBreakdown = Schema.Struct({
	checkpoints: Schema.Array(
		Schema.Struct({
			code: Schema.String,
			name: Schema.String,
			value: Schema.Number
		})
	),
	lines: Schema.Array(
		Schema.Struct({
			code: Schema.String,
			label: Schema.String,
			/** The code of the subtotal the line posts to. */
			subtotal: Schema.String,
			amount: Schema.Number,
			direction: Schema.Literals(['ADD', 'DEDUCT']),
			party: Schema.Literals(['EMPLOYEE', 'EMPLOYER']),
			source: Schema.String,
			quantity: Schema.optional(Schema.Number),
			unit: Schema.optional(Schema.String),
			/** The pay period this line belongs to, where it is not the payslip's own. */
			period: Schema.optional(Schema.String),
			/** The earlier pay period this back-pay line was earned in, assessed in this run's signing period. */
			back_pay_period: Schema.optional(Schema.String)
		})
	),
	statutory: Schema.Array(
		Schema.Struct({
			code: Schema.String,
			kind: Schema.String,
			employee: Schema.Number,
			employer: Schema.Number
		})
	),
	/** Overtime taken as time off, which the payslip posts as hours owed; a payslip with none carries none. */
	time_off: Schema.optional(
		Schema.Array(
			Schema.Struct({
				code: Schema.String,
				period: Schema.String,
				hours: Schema.Number,
				on: Schema.String
			})
		)
	),
	/**
	 * Leave an exit settled on its last payslip, which the payslip posts as days used: what was left is paid out, and
	 * what was taken beyond what the last day earned is taken back (a figure below zero).
	 */
	cash_out: Schema.optional(
		Schema.Array(
			Schema.Struct({
				code: Schema.String,
				period: Schema.String,
				amount: Schema.Number,
				unit: Schema.Literals(['DAY', 'HOUR']),
				on: Schema.String
			})
		)
	),
	/**
	 * The entries it pays that no closed run is shown on yet, by id: closing shows the run on them. A claim, an ad hoc
	 * entry, an instalment or a cash-out is paid where it has a line; a claim whose row makes no line, where the limit
	 * left it something; leave, where the last of its days is taken. Only a payslip worked out before 2026-12-24 lacks
	 * it: a draft that holds one is worked out again before it closes.
	 */
	entries: Schema.optional(Schema.Array(Schema.String)),
	/**
	 * The first day it attended of a stint, by stint, where that is not the first of its run's attendance: an earlier
	 * month left off on another day, as one of another pay group does.
	 */
	attended_from: Schema.optional(Schema.Record(Schema.String, Schema.String))
});

export type PayslipBreakdown = typeof PayslipBreakdown.Type;

/** A payslip's lines; a period that paid the person nothing has none. */
export const linesOf = (breakdown: unknown): readonly JsonObject[] => {
	if (breakdown === undefined) return [];
	const lines = objectValue(breakdown).lines;
	return Array.isArray(lines) ? lines.filter(isJsonObject) : [];
};

export const emptyPayslipBreakdown: PayslipBreakdown = {
	checkpoints: [],
	lines: [],
	statutory: []
};

export const breakdownOf = (result: PayrollResult): PayslipBreakdown => ({
	checkpoints: result.subtotals.map(({ code, name, value }) => ({ code, name, value })),
	lines: result.lines.map(
		({
			code,
			label,
			subtotal,
			amount,
			direction,
			party,
			source_id,
			quantity,
			unit,
			back_pay_period
		}) => ({
			code,
			label,
			subtotal,
			amount,
			direction,
			party,
			source: source_id.model,
			...(quantity === undefined ? {} : { quantity }),
			...(unit === undefined ? {} : { unit }),
			...(back_pay_period === undefined ? {} : { back_pay_period })
		})
	),
	statutory: result.statutory.map(({ code, kind, employee, employer }) => ({
		code,
		kind,
		employee,
		employer
	})),
	...(result.time_off.length === 0 ? {} : { time_off: result.time_off })
});
