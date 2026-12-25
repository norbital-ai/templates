// The same random lives on the real workspace: every change is a real write, every draft is kept by the automation, every
// close, and every reopening, is the real one. After it, what the database says was paid is held against a company that never had anything
// wrong. What the workspace refuses did not happen.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { type Id } from '@norbital-ai/fuselage';
import { ActRefused } from '@norbital-ai/fuselage/errors';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { isJsonObject, jsonObject, type Json, type JsonObject } from '../../src/lib/foundation.ts';
import { idOf, idsOf, objectValue } from '../../src/lib/reads.ts';
import { current, syncAll, workspace, written } from '../kit.ts';
import { settled } from '../pay_kit.ts';
import {
	GROUPS,
	apply,
	people,
	real,
	text,
	world,
	type Act,
	type Edit,
	type World
} from './world.ts';
import { chance, dice, wrong } from './life.ts';

/** The layer of its new parent a child row goes in with. */
const LAYER: Readonly<Record<string, string>> = {
	contract_terms: 'terms',
	statutory_parameters: 'parameters',
	loan_catalog_entry_repayment: 'repayments'
};
/** Set by the workspace, never by a writer. */
const OWN = ['payroll_run_id', 'loan_id', 'findings', 'account'];

const filled = (row: JsonObject, without: readonly string[] = OWN): JsonObject =>
	Object.fromEntries(
		Object.entries(row).filter(([key, value]) => value !== null && !without.includes(key))
	);
/** An edit as the writes that make it: a new row under a new parent goes in with it. */
const writesOf = (life: World, edits: readonly Edit[], revisions: ReadonlyMap<string, number>) => {
	const made: Record<string, JsonObject[]> = {};
	const under = new Map<string, Record<string, Json>>();
	const write = (name: string, row: JsonObject) => (made[name] ??= []).push(row);
	const target = (id: string) => ({ id, revision: revisions.get(id) ?? 0 });
	for (const edit of edits) {
		if ('remove' in edit) {
			write(`${edit.model}.delete`, { target: target(edit.remove) });
			continue;
		}
		const { model, put } = edit;
		const id = text(put.id);
		const held = (life.rows[model] ?? []).find((row) => row.id === id);
		if (held !== undefined) {
			const set = Object.fromEntries(
				Object.entries(put).filter(
					([key, value]) => JSON.stringify(value) !== JSON.stringify(held[key] ?? null)
				)
			);
			write(`${model}.update`, { target: target(id), set });
			continue;
		}
		const layer = LAYER[model];
		const parent = under.get(text(put.loan_id) || text(put.employment_id));
		const row: Record<string, Json> = filled(put);
		if (Array.isArray(put.leave_catalog_entry_day))
			row.leave_catalog_entry_day = put.leave_catalog_entry_day
				.filter(isJsonObject)
				.map((slot) => filled(slot, ['id']));
		if (layer !== undefined && parent !== undefined) {
			const rows = parent[layer];
			// the workspace names a child, and its parent says whose it is; an instalment states the stint it is paid by
			const { id: _, employment_id, ...own } = row;
			parent[layer] = [
				...(Array.isArray(rows) ? rows : []),
				layer === 'repayments' ? { ...own, employment_id: employment_id ?? null } : own
			];
			continue;
		}
		under.set(id, row);
		write(`${model}.create`, row);
	}
	return made;
};

/** Every record and run as the database holds them. */
const stored = Effect.fnUntraced(function* (t: Kit) {
	const all = { name: 'row', limit: 10_000 } as const;
	const got = yield* Effect.all(
		{
			jurisdiction: t.stored_query.jurisdiction({ ...all, name: 'default' }),
			jurisdiction_change: t.stored_query.jurisdiction_change(all),
			entity: t.stored_query.entity(all),
			entity_change: t.stored_query.entity_change(all),
			pay_group: t.stored_query.pay_group(all),
			shift_definition: t.stored_query.shift_definition(all),
			shift_pattern: t.stored_query.shift_pattern(all),
			work_event: t.stored_query.work_event({ ...all, name: 'default' }).pipe(
				Effect.map(({ rows }) => ({
					rows: rows.map((row) => ({
						...row,
						entity_id: row.entity_id?.id ?? null,
						employment_id: row.employment_id?.id ?? null
					}))
				}))
			),
			holiday: t.stored_query.holiday(all),
			employee_profile: t.stored_query.employee_profile(all),
			employee_balance: t.stored_query.employee_balance(all),
			employment: t.stored_query.employment(all),
			contract_terms: t.stored_query.contract_terms(all),
			statutory_parameters: t.stored_query.statutory_parameters(all),
			dependant: t.stored_query.dependant(all),
			roster_entry: t.stored_query.roster_entry(all),
			leave_catalog_entry: t.stored_query.leave_catalog_entry({ ...all, name: 'filed' }),
			claim_catalog_entry: t.stored_query.claim_catalog_entry(all),
			adhoc_catalog_entry: t.stored_query.adhoc_catalog_entry(all),
			loan_catalog_entry: t.stored_query.loan_catalog_entry(all),
			loan_catalog_entry_repayment: t.stored_query.loan_catalog_entry_repayment(all),
			// of the ledger a run reads what HR moved by hand
			ledger_entry: t.stored_query.ledger_entry({
				...all,
				name: 'default',
				where: { source: { like: 'manual:%' } }
			})
		},
		{ concurrency: 'unbounded' }
	);
	const paid = yield* Effect.all(
		{
			payroll_run: t.stored_query.payroll_run(all),
			payslip: t.stored_query.payslip(all),
			obligation: t.stored_query.obligation(all)
		},
		{ concurrency: 'unbounded' }
	);
	// a stored read leaves out the number a run drew, which a run reads
	const drawn = yield* t.db.rows(Schema.Struct({ id: Schema.String, run_number: Schema.Number }), {
		text: 'SELECT id, run_number FROM payroll_run',
		params: []
	});
	const numbers = new Map(drawn.map((run) => [run.id, run.run_number]));
	return Object.fromEntries(
		Object.entries({ ...got, ...paid }).map(([name, { rows }]) => [
			name,
			// in an order of its own, whatever id the database gave
			rows
				.map((row) =>
					jsonObject(name === 'payroll_run' ? { ...row, run_number: numbers.get(row.id) } : row)
				)
				.toSorted((a, b) =>
					(text(a.paid_on) + text(a.occurrence_key)).localeCompare(
						text(b.paid_on) + text(b.occurrence_key)
					)
				)
		])
	);
});

/** One random life in the workspace. */
const live = (seed: number, closes: number) => {
	const die = dice(seed);
	const life = world(real);
	const who = people(2);
	const { opening, roster, step } = chance(life, die, who, GROUPS);
	for (const act of [...opening, ...roster()]) apply(life, act);
	const first = Object.fromEntries(
		Object.entries(life.rows).map(([name, rows]) => [name, rows.map((row) => filled(row, []))])
	);
	const done: string[] = [];
	const failed = (what: string) => assert.fail(`HR_SEED=${seed}: ${what}\n${done.join('\n')}`);
	return Effect.gen(function* () {
		const t = yield* TestWorkspace;
		const admin = yield* t.as(t.admin);
		const revisions = new Map<string, number>();
		/** The database read back into the life that the next act is drawn from. */
		const read = Effect.gen(function* () {
			const rows = yield* stored(t);
			for (const row of Object.values(rows).flat())
				revisions.set(text(row.id), Number(row.revision));
			const runs = rows.payroll_run ?? [];
			const closed = new Set(runs.filter((run) => run.state === 'CLOSED').map((run) => run.id));
			Object.assign(life.rows, rows, {
				payroll_run: runs.filter((run) => closed.has(run.id ?? null)),
				payslip: (rows.payslip ?? [])
					.filter((slip) => closed.has(slip.payroll_run_id ?? null))
					.toSorted((a, b) => numberOf(runs, a) - numberOf(runs, b))
			});
			life.drafts.splice(
				0,
				life.drafts.length,
				...runs.filter((run) => !closed.has(run.id ?? null))
			);
			return rows;
		});
		const does = (act: Act) => {
			const run = (id: string): Effect.Effect<Id<'payroll_run'>> =>
				Effect.succeed(idOf('payroll_run', id));
			switch (act.act) {
				case 'edit':
					return written(admin, writesOf(life, act.edits, revisions));
				case 'drop':
					return run(act.id).pipe(
						Effect.andThen((id) => current(t.stored_query.payroll_run, id)),
						Effect.andThen((target) => admin.delete.payroll_run([{ target }]))
					);
				case 'close':
				case 'reopen': {
					const state = act.act === 'close' ? 'CLOSED' : 'PREPARING';
					return run(act.id).pipe(
						Effect.andThen((id) => current(t.stored_query.payroll_run, id)),
						Effect.andThen((target) => admin.update.payroll_run([{ target, set: { state } }]))
					);
				}
				case 'draft': {
					const entity_id = idOf('entity', text(groupOf(life, act.group).entity_id));
					return admin.create.payroll_run([
						{
							id: idOf('payroll_run', act.id),
							entity_id,
							pay_group_id: idOf('pay_group', act.group),
							period: act.period,
							kind: act.off === undefined ? 'ON_CYCLE' : 'OFF_CYCLE',
							...(act.off === undefined
								? {}
								: {
										adhoc: act.off.entries.map((id) => ({
											id: idOf('adhoc_catalog_entry', id),
											revision: revisions.get(id) ?? 0
										})),
										people: idsOf(
											'employee_profile',
											act.off.people.filter((person) =>
												life.rows.employment?.some(
													(row) =>
														row.employee_id === person &&
														row.entity_id === entity_id &&
														(life.rows.contract_terms ?? []).some(
															(terms) =>
																terms.employment_id === row.id && terms.pay_group_id === act.group
														)
												)
											)
										)
									})
						}
					]);
				}
			}
		};
		// a person's leave and claim balances open once they are hired
		yield* syncAll(t);
		yield* read;
		for (let count = 0; count < closes;) {
			const act = step();
			if (act === undefined) continue;
			const run = life.drafts.find((row) => act.act === 'close' && row.id === act.id);
			// a month is closed once it has begun
			const begins = `${text(objectValue(run?.salary_coverage ?? {}).from)}T02:00:00.000Z`;
			if (run !== undefined && t.clock.now() < begins) t.clock.set(begins);
			// now and then nobody waits for the drafts to catch up
			const waits = die.chance(0.8);
			if (waits) {
				yield* settled(t);
				// what caught up may have written the row the act changes
				yield* read;
			}
			const refused = yield* Effect.gen(function* () {
				yield* does(act);
				return undefined;
			}).pipe(
				Effect.catch((error) =>
					error instanceof ActRefused
						? Effect.succeed(`${error.key ?? ''} ${error.message}`.trim())
						: Effect.die(error)
				)
			);
			done.push(`${refused ?? 'done'}: ${JSON.stringify(act)}`);
			if (act.act === 'edit' && act.what === 'employment') yield* syncAll(t);
			if (act.act === 'close') yield* settled(t);
			const rows = yield* read;
			if (refused !== undefined || run === undefined) continue;
			count++;
			const paid = (rows.payslip ?? []).filter((slip) => slip.payroll_run_id === run.id);
			// what changed just before is not in what HR saw: the next run has it
			if (!waits) continue;
			const fault = wrong(
				life,
				run,
				paid.map((slip) => text(slip.employee_id))
			);
			if (fault !== undefined) failed(fault);
		}
		yield* settled(t);
		yield* read;
		const stuck = life.drafts.filter((run) => run.state !== 'DRAFT');
		if (stuck.length > 0) failed(`${stuck.length} drafts are never worked out`);
		return done;
	}).pipe(
		Effect.provide(workspace({ seed: first, now: '2026-01-05T02:00:00.000Z' })),
		Effect.scoped
	);
};
const numberOf = (runs: readonly JsonObject[], slip: JsonObject) =>
	Number(runs.find((run) => run.id === slip.payroll_run_id)?.run_number);
const groupOf = (life: World, id: string) =>
	life.rows.pay_group?.find((row) => row.id === id) ?? {};

const from = Number(process.env.HR_SEED ?? Math.floor(Math.random() * 1e9));
const lives = Number(process.env.HR_LIVES ?? (process.env.HR_SEED === undefined ? 2 : 1));
describe('after any life in the workspace, every closed month was paid what it should have been', () => {
	it.live.each(Array.from({ length: lives }, (_, n) => from + n))('%i', (seed) => live(seed, 3));
});
