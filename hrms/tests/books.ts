// A pack's company kept on plain objects: its records as a workspace stores them, and its runs worked out and closed by the
// payroll itself (`workOut`, through the lives' world). For a test of what a payslip comes to: what a write refuses, wakes
// or posts needs a real workspace (`workspace`).
import assert from 'node:assert/strict';
import { Schema } from 'effect';
import { isJsonObject, type JsonObject } from '../src/lib/foundation.ts';
import { PayslipBreakdown } from '../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { EMPLOYMENT, ENTITY, uuid } from './kit.ts';
import { EVERY_DAY, apply, paidBy, put, real, text, type World } from './lives/world.ts';
import { cents, inAll, own, type Pick } from './pay_kit.ts';

type Seed = Readonly<Record<string, readonly JsonObject[]>>;
let made = 70_000;
const id = () => uuid(++made);

/** A pack's company, on a day: every day has come when none is named. */
export const books = (seed: Seed, today = EVERY_DAY): World => {
	const world: World = { payroll: real, today, drafts: [], rows: {} };
	for (const [model, rows] of Object.entries(seed))
		for (const row of rows) put(world.rows, model, row);
	return world;
};
/** The stored rows a test may change: the first, or those a condition holds of. */
export const rowsOf = (
	{ rows }: World,
	model: string,
	where: (row: JsonObject) => boolean = () => true
) => (rows[model] ?? []).filter(where);
/** A row keyed, or one changed when `row` names a stored id: its id. */
export const keyed = (world: World, model: string, row: JsonObject) => {
	const own = typeof row.id === 'string' ? row.id : id();
	const held = world.rows[model]?.find((one) => one.id === own);
	put(world.rows, model, { ...held, ...row, id: own });
	return own;
};
/** Rows taken out. */
export const removed = (world: World, model: string, where: (row: JsonObject) => boolean) => {
	world.rows[model] = (world.rows[model] ?? []).filter((row) => !where(row));
};
/** A leave of whole days, or of the halves named: its id. */
export const onLeave = (
	world: World,
	catalog_code: string,
	days: readonly (string | { readonly date: string; readonly part: 'AM' | 'PM' })[],
	employment: string = EMPLOYMENT
) =>
	keyed(world, 'leave_catalog_entry', {
		entity_id: ENTITY,
		employment_id: employment,
		catalog_code,
		encashment: false,
		leave_catalog_entry_day: days
			.flatMap((day) =>
				typeof day === 'string'
					? (['AM', 'PM'] as const).map((part) => ({ date: day, part }))
					: [day]
			)
			.map(({ date, part }) => ({ id: id(), incurred_on: date, part }))
	});
/** A leave cut to the days a condition holds of. */
export const leaveKept = (world: World, leave: string, keep: (day: string) => boolean) => {
	const [entry] = rowsOf(world, 'leave_catalog_entry', (row) => row.id === leave);
	assert.ok(entry !== undefined && Array.isArray(entry.leave_catalog_entry_day));
	const days = entry.leave_catalog_entry_day.filter(isJsonObject);
	keyed(world, 'leave_catalog_entry', {
		id: leave,
		leave_catalog_entry_day: days.filter((day) => keep(text(day.incurred_on)))
	});
};

/** A draft for a period: the company's own pay group when none is named. */
export const run = (
	world: World,
	period: string,
	group: string = text(world.rows.pay_group?.[0]?.id),
	off?: { readonly people?: readonly string[]; readonly entries?: readonly string[] }
) => {
	// a run is closed once its cycle has begun: a test that runs a month ahead is taken to its first day
	const begins = `${period.slice(0, 7)}-01`;
	if (world.today < begins) world.today = begins;
	apply(world, {
		act: 'draft',
		id: id(),
		group,
		period,
		...(off === undefined
			? {}
			: { off: { on: world.today, people: off.people ?? [], entries: off.entries ?? [] } })
	});
	const draft = world.drafts.at(-1);
	assert.ok(draft !== undefined);
	return draft;
};
const did = (act: 'close' | 'drop' | 'reopen') => (world: World, draft: JsonObject) =>
	apply(world, { act, id: text(draft.id) });
export const closed = did('close');
export const dropped = did('drop');
/** A closed run taken back, worked out again; nothing happens where the workspace would refuse it. */
export const reopened = did('reopen');
/** An on-cycle run for a period, closed. */
export const pay = (world: World, period: string, group?: string) => {
	const draft = run(world, period, group);
	closed(world, draft);
	return draft;
};
/** An off-cycle run that puts these people's closed months right: a draft. */
export const corrected = (world: World, period: string, ...people: readonly string[]) =>
	run(world, period, undefined, { people });

/** A period's one payslip (the first person's, or the named one's), closed or as its draft stands. */
export const slip = (
	world: World,
	period: string,
	employee?: string
): { readonly net: number; readonly breakdown: PayslipBreakdown } => {
	const wanted = (row: { readonly period?: unknown; readonly employee_id?: unknown }) =>
		row.period === period && (employee === undefined || row.employee_id === employee);
	const paid = world.rows.payslip?.find(wanted);
	const row = paid ?? world.drafts.flatMap((draft) => paidBy(world, draft)).find(wanted);
	assert.ok(row !== undefined, `the ${period} payslip`);
	return {
		net: Number(row.net_pay),
		breakdown: Schema.decodeUnknownSync(PayslipBreakdown)(row.breakdown)
	};
};
/** Lines of a period's payslip, signed, by code and party: its own, or those `pick` takes. */
export const lines = (world: World, period: string, pick: Pick = own, employee?: string) =>
	pick(slip(world, period, employee).breakdown);
/** Net pay over these periods. */
export const net = (world: World, ...periods: readonly string[]) =>
	cents(periods.reduce((total, period) => total + slip(world, period).net, 0));
/** Everything these periods' payslips paid, own and carried, by code and party. */
export const paidInAll = (world: World, ...periods: readonly string[]) =>
	inAll(periods.map((period) => slip(world, period).breakdown));
