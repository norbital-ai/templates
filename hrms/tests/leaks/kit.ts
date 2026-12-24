// What the leak tests on plain objects share: the lives' world with someone hired into it, a period drafted or closed,
// and a payslip's lines as a person reads them. A leak's test in this folder says what RFC 0013 calls right and is
// marked `fails` while the leak stands: the fix takes the mark off. The unmarked test beside it holds what its world
// already does right.
import assert from 'node:assert/strict';
import type { JsonObject } from '../../src/lib/foundation.ts';
import type { CalculatedPayslip } from '../../src/data/model/payroll_run/service/run_loader.ts';
import { RESIGNED, lawWith, uuid } from '../kit.ts';
import {
	GROUPS,
	LAW,
	addDays,
	apply,
	close,
	companyOf,
	paidBy,
	rosterDay,
	text,
	type Act,
	type World
} from '../lives/world.ts';

/** The company's pay group with a cutoff of 1, its group with a cutoff of 21, and the sister company's. */
export const [A, B, SISTER_GROUP] = GROUPS;
export const [WORKER, OTHER] = [uuid(10_000), uuid(10_001)];

let made = 50_000;
export const id = () => uuid(++made);

export const put = (life: World, model: string, ...rows: readonly JsonObject[]) =>
	apply(life, { act: 'edit', what: model, edits: rows.map((row) => ({ model, put: row })) });
/** A stored row, by its id. */
export const held = (life: World, model: string, row: string) => {
	const found = life.rows[model]?.find((one) => one.id === row);
	assert.ok(found !== undefined, `${model} ${row}`);
	return found;
};

/** A stint of a person in a pay group's company, with its first terms and parameters: its id. */
export const stint = (
	life: World,
	person: string,
	set: {
		readonly from?: string;
		readonly to?: string | null;
		readonly group?: string;
		readonly rate?: number;
	} = {}
) => {
	const { from = '2025-01-01', to = null, group = A, rate = 3000 } = set;
	const own = id();
	put(life, 'employment', {
		id: own,
		employee_id: person,
		entity_id: companyOf(group),
		employee_number: own.slice(-6),
		effective_range: { from, to },
		// a stint with a last day ended in an exit: nothing else would make it one
		ending: to === null ? null : RESIGNED,
		service_started_on: null
	});
	put(life, 'contract_terms', {
		id: id(),
		employment_id: own,
		effective_from: from,
		engagement: 'EMPLOYEE',
		pay_group_id: group,
		rate: { amount: rate, unit: 'MONTHLY' },
		normal_hours_per_day: 8,
		normal_hours_per_week: 40,
		normal_days_per_week: 5,
		statutory_work_category: 'MANUAL_LABOUR',
		work_classification: 'EA_COVERED',
		wage_payment_method: 'BANK',
		allowances: {}
	});
	put(life, 'statutory_parameters', {
		id: id(),
		employment_id: own,
		effective_from: from,
		parameters: { residency_status: 'CITIZEN', marital_status: 'SINGLE' }
	});
	return own;
};
/** Someone with one stint: its id. */
export const hire = (life: World, person = WORKER, set: Parameters<typeof stint>[2] = {}) => {
	put(life, 'employee_profile', {
		id: person,
		name: 'Worker',
		date_of_birth: '1990-01-01',
		gender: 'MALE',
		true_as_of: '2024-01-01'
	});
	put(life, 'employee_balance', {
		id: id(),
		employee_id: person,
		kept_from: set.from ?? '2025-01-01'
	});
	return stint(life, person, set);
};
/** From a day on, a stint's terms are also these. */
export const agree = (life: World, employment: string, from: string, set: JsonObject) =>
	put(life, 'contract_terms', {
		id: id(),
		employment_id: employment,
		effective_from: from,
		...set
	});

/**
 * The law holds these values: from its first day when no day is named (the patch goes on the first change, as an edit
 * of a value that was always wrong does), else as a change from that day. `null` takes a row or a field away.
 */
export const law = (life: World, patch: JsonObject, from?: string) => {
	if (from === undefined)
		life.rows.jurisdiction_change = [
			...lawWith({ jurisdiction_change: life.rows.jurisdiction_change ?? [] }, patch)
				.jurisdiction_change
		];
	else
		put(life, 'jurisdiction_change', {
			id: id(),
			jurisdiction_code: LAW,
			effective_from: from,
			law: patch
		});
};

/** A draft of a pay group's period: on cycle, or off cycle on a day for the people and the entries it names. */
const open = (
	life: World,
	group: string,
	period: string,
	off?: Extract<Act, { act: 'draft' }>['off']
) => {
	apply(life, { act: 'draft', id: id(), group, period, ...(off === undefined ? {} : { off }) });
	const run = life.drafts.at(-1);
	assert.ok(run !== undefined);
	return run;
};
/** What a period would pay as the records stand; nothing is kept of the draft. */
export const peek = (...draft: Parameters<typeof open>) => {
	const [life] = draft;
	const run = open(...draft);
	const slips = paidBy(life, run);
	apply(life, { act: 'drop', id: String(run.id) });
	return slips;
};
/** A period closed: what it paid. */
export const pay = (...draft: Parameters<typeof open>) => {
	const [life] = draft;
	const run = open(...draft);
	const slips = paidBy(life, run);
	life.drafts.splice(life.drafts.indexOf(run), 1);
	close(life, run, slips);
	return slips;
};

/**
 * Payslip lines as a person reads them, `+51.94 OVERTIME` or `-800 ANNUAL_LEAVE [for 2026-03]`: all of them, or those
 * of the codes named.
 */
export const lines = (slips: readonly CalculatedPayslip[], ...codes: readonly string[]) =>
	slips
		.flatMap((slip) => slip.breakdown.lines)
		.filter((line) => codes.length === 0 || codes.includes(line.code))
		.map((line) => {
			const sign = line.direction === 'DEDUCT' ? '-' : '+';
			const month = line.period === undefined ? '' : ` [for ${line.period}]`;
			return `${sign}${line.amount} ${line.code}${month}`;
		});
/** The lines a payslip carries for earlier periods. */
export const carried = (slips: readonly CalculatedPayslip[]) =>
	lines(slips).filter((line) => line.endsWith(']'));

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
/** One roster day of a stint as it went: the hours clocked (none: planned, and nobody came), the last overtime. */
export const clocked = (
	life: World,
	employment: string,
	day: string,
	hours: number,
	overtime = 0
) => {
	const before = life.rows.roster_entry?.find(
		(row) => row.employment_id === employment && row.work_date === day
	);
	const of = { id: employment, company: text(held(life, 'employment', employment).entity_id) };
	put(
		life,
		'roster_entry',
		rosterDay(typeof before?.id === 'string' ? before.id : id(), of, day, hours, overtime)
	);
};
/** A stint's roster over these days: eight hours clocked each weekday. */
export const rostered = (life: World, employment: string, from: string, to: string) => {
	for (let day = from; day <= to; day = addDays(day, 1))
		if (![0, 6].includes(weekday(day))) clocked(life, employment, day, 8);
};

/** An entry against a catalogue row of the law: its id. */
export const entry = (
	life: World,
	model: 'claim_catalog_entry' | 'adhoc_catalog_entry',
	employment: string,
	code: string,
	quantity: number,
	on: string
) => {
	const own = id();
	put(life, model, {
		id: own,
		entity_id: held(life, 'employment', employment).entity_id ?? null,
		employment_id: employment,
		catalog_code: code,
		...(model === 'adhoc_catalog_entry' ? { description: code } : {}),
		quantity,
		incurred_on: on,
		payroll_run_id: null
	});
	return own;
};
/** What HR moved of a person's leave or claim limit by hand, on a day. */
export const byHand = (
	life: World,
	person: string,
	set: {
		readonly account: string;
		readonly code: string;
		readonly period: string;
		readonly measure: string;
		readonly amount: number;
		readonly effective_on: string;
	}
) => {
	const own = id();
	put(life, 'ledger_entry', {
		id: own,
		balance_id: { employee_id: person },
		source: `manual:${own}`,
		...set,
		operation: set.amount < 0 ? 'DEDUCT' : 'ADD',
		amount: Math.abs(set.amount)
	});
};
