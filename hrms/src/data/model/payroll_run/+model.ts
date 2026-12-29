import { model, PlainDate, type Id, type Row, type WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { jsonObject } from '../../../service/foundation/+service.js';
import { queryRows } from '../../../service/reads/io.js';
import { lawOn, lawsAt, type Law } from '../jurisdiction/service/law.js';
import {
	applyRegisteredEffects,
	validateRegistered
} from '../jurisdiction/service/registrations.js';
import { closing } from './service/closing.js';
import { reopening } from './service/reopening.js';
import { cycleOf, cycleOn, payDateOf } from './service/pay_cycle.js';
import { refusing } from './service/refusals.js';

const payslipFields = [
	'employee_id',
	'employment_id',
	'basic_earnings',
	'gross_earnings',
	'net_pay',
	'total_deductions',
	'employer_cost',
	'employee_statutory',
	'tax_withheld',
	'breakdown'
] as const;

/** A run as its create works it out. */
type Run = Pick<
	Row<'payroll_run'>,
	'entity_id' | 'pay_group_id' | 'period' | 'kind' | 'salary_coverage' | 'pay_date'
>;
/** Whom an off-cycle run names, and the entries it does. */
type Names = {
	readonly people: readonly Id<'employee_profile'>[];
	readonly adhoc: readonly { readonly id: Id<'adhoc_catalog_entry'> }[];
};

/** What is on record about what runs come to name: the entries as they stood, and where everyone named works. */
const recordsOf = Effect.fnUntraced(function* (
	ctx: WriteCtx<'payroll_run'>,
	runs: readonly Names[]
) {
	const adhoc_catalog_entry = yield* ctx.query.adhoc_catalog_entry({
		name: 'payroll',
		where: { id: { in: runs.flatMap(({ adhoc }) => adhoc.map(({ id }) => id)) } },
		limit: 10000
	});
	const { employment } = yield* queryRows({
		employment: ctx.query.employment({
			name: 'groups',
			where: {
				employee_id: {
					in: [
						...adhoc_catalog_entry.rows.flatMap((entry) => entry.employment_id?.employee_id ?? []),
						...runs.flatMap(({ people }) => people)
					]
				}
			},
			limit: 10000
		})
	}).pipe(refusing(ctx));
	return { entries: new Map(adhoc_catalog_entry.rows.map((row) => [row.id, row])), employment };
});
type Records = Effect.Success<ReturnType<typeof recordsOf>>;
const inGroup = (
	run: Pick<Run, 'entity_id' | 'pay_group_id'>,
	stint: Records['employment'][number]
) =>
	stint.entity_id === run.entity_id &&
	stint.terms.some((terms) => terms.pay_group_id === run.pay_group_id);

/** Refuses what an off-cycle run may not come to name: people of another pay group, and entries it cannot pay. */
const admitted = Effect.fnUntraced(function* (
	ctx: WriteCtx<'payroll_run'>,
	row: number,
	run: Pick<Run, 'entity_id' | 'pay_group_id' | 'salary_coverage'>,
	{ people, adhoc }: Names,
	{ entries, employment }: Records,
	law: Law | undefined
) {
	const works = (person: string) =>
		employment.some((stint) => stint.employee_id === person && inGroup(run, stint));
	if (!people.every(works)) return yield* ctx.refuse('errors.payroll_run_not_in_group', { row });
	const { from, to } = run.salary_coverage;
	for (const { id } of adhoc) {
		const entry = entries.get(id);
		// paid already, named by another run, or still waiting for approval
		if (entry?.employment_id == null || entry.payroll_run_id != null || entry.$approval != null)
			return yield* ctx.refuse('errors.payroll_run_choose_pays', { row });
		const { id: own, employee_id: person } = entry.employment_id;
		const stints = employment.filter(
			({ employee_id, effective_range: range }) =>
				employee_id === person && range.from <= String(to) && (range.to == null || range.to >= from)
		);
		if (!stints.some((stint) => stint.id === own && inGroup(run, stint)))
			return yield* ctx.refuse('errors.payroll_run_not_in_group', { row });
		// the month's totals hold both companies: on-cycle, each stands alone
		if (stints.some((stint) => stint.entity_id !== run.entity_id))
			return yield* ctx.refuse('errors.payroll_run_moved_company', { row });
		const item = (law?.rows.adhoc_catalog ?? []).find(({ code }) => code === entry.catalog_code);
		if (item !== undefined && item.off_cycle_eligible !== true)
			return yield* ctx.refuse('errors.payroll_run_on_cycle_only', {
				row,
				values: { item: String(item.name ?? item.code) }
			});
	}
});

/**
 * One payment of wages. Until it is closed it is only a calculation: it holds nobody, posts nothing, follows every change
 * to what it is worked out from (`payroll_calculation`), and may be deleted. Closed, it is what was paid and stands: a
 * later correction is paid, or taken back, by the next run. The last one closed may be reopened (`service/reopening.ts`),
 * and is then worked out again like any other.
 */
export default model('payroll_run', {
	description: 'models.payroll_run.description',
	record_label: "'Run ' + string(record.run_number) + ' · ' + record.period",
	fields: {
		run_number: { kind: 'seq' },
		entity_id: { kind: 'ref', to: 'entity', inverse: 'payroll_runs' },
		pay_group_id: {
			kind: 'ref',
			to: 'pay_group',
			inverse: 'payroll_runs',
			// the one pay group of the company this run pays, on its schedule
			on_delete: 'restrict'
		},
		period: { kind: 'text' },
		kind: { kind: 'enum', values: ['ON_CYCLE', 'OFF_CYCLE'], default: 'ON_CYCLE' },
		salary_coverage: { kind: 'period', of: 'date' },
		pay_date: { kind: 'date' },
		/**
		 * Whom HR named for an off-cycle run themselves: it puts their closed months right, whether or not it pays an entry
		 * of theirs. Its entries name the rest (`adhoc`).
		 */
		people: { kind: 'ref', to: 'employee_profile', many: true, optional: true },
		state: {
			kind: 'state',
			initial: 'PREPARING',
			states: {
				PREPARING: { to: ['DRAFT'] },
				DRAFT: { to: ['PREPARING', 'CLOSED'] },
				CLOSED: { to: ['PREPARING'] }
			}
		},
		/**
		 * Where its calculation stands, written by `payroll_calculation` alone. `current`: its payslips are what the records
		 * make of them, and it is a draft, or closed. `working`: a pass goes through `people` (everyone it pays, when none
		 * are named), `after` the last of them done, on payslips that count whatever was closed up to `since`; `next` is the
		 * pass that waits for this one to end. `stuck`: it cannot be worked out, for the law's own `reason` where a formula
		 * has no answer; with none, its pass failed and the failed step holds the error, or nothing was heard of it for half
		 * an hour, and a step that still has its turn works it out.
		 */
		calculation: {
			kind: 'json',
			hidden: true,
			default: { kind: 'working' },
			shape: {
				kind: 'union',
				by: 'kind',
				arms: {
					current: {},
					working: {
						people: { kind: 'text', many: true, optional: true },
						after: { kind: 'text', optional: true },
						since: { kind: 'instant', optional: true },
						next: {
							kind: 'object',
							optional: true,
							fields: { people: { kind: 'text', many: true, optional: true } }
						}
					},
					stuck: { reason: { kind: 'text', optional: true } }
				}
			}
		}
	},
	constraints: {
		one_cycle_run: { unique: ['pay_group_id', 'period'], where: { kind: { eq: 'ON_CYCLE' } } },
		people_off_cycle: {
			check: { or: [{ kind: { eq: 'OFF_CYCLE' } }, { people: { is_null: true } }] },
			message: 'errors.payroll_run_names'
		},
		// correct the record where it was recorded: the next run carries the difference. It can only be reopened
		closed_run: { locked: { state: { eq: 'CLOSED' } }, except: ['state', 'calculation'] }
	},
	queries: {
		default: {
			fields: 'all',
			payslips: { fields: 'all' },
			entity_id: { fields: 'all' },
			pay_group_id: { fields: 'all' }
		},
		row: { fields: 'all' },
		payroll: {
			fields: [
				'pay_group_id',
				'period',
				'kind',
				'salary_coverage',
				'pay_date',
				'state',
				'run_number',
				'updated_at'
			],
			entity_id: { fields: ['settings_code'] }
		},
		// the salary listing and the overtime report
		report: {
			fields: ['period', 'kind', 'salary_coverage'],
			entity_id: { fields: ['name', 'settings_code'] },
			pay_group_id: { fields: ['name', 'payment_schedule'] }
		},
		// whom each run pays
		paid: {
			fields: ['entity_id', 'period', 'pay_date', 'state', 'updated_at'],
			payslips: { fields: ['employee_id'] }
		},
		// the closed cycles that paid these people, each on its pay group's schedule
		cycles: {
			fields: ['state', 'kind', 'salary_coverage'],
			pay_group_id: { fields: ['payment_schedule'] },
			payslips: { fields: ['employee_id'] }
		}
	},
	create: {
		fields: [
			'entity_id',
			'pay_group_id',
			'period',
			'kind',
			'salary_coverage',
			'pay_date',
			// an off-cycle run names what it pays: entries, people whose closed months are to be put right, or both
			'people'
		],
		adhoc: { fields: [] },
		// a company with one pay group needs none named, and an off-cycle run no period
		filled: { fields: ['pay_group_id', 'period', 'salary_coverage', 'pay_date'] },
		transform: function* (changes, ctx) {
			if (ctx.approving) return changes.map(({ set }) => set);
			const input = changes.map(({ after }) => ({ ...after, people: after.people ?? [] }));
			const entityIds = [...new Set(input.map((row) => row.entity_id))];
			const [known, records] = yield* Effect.all(
				[
					Effect.all(
						{
							pay_group: ctx.query.pay_group({
								name: 'row',
								where: { entity_id: { in: entityIds } },
								limit: 10000
							}),
							// a company's law is the jurisdiction it names, as it stands on the run's pay date
							entity: ctx.query.entity({
								name: 'row',
								where: { id: { in: entityIds } },
								limit: 10000
							}),
							payroll_run: ctx.query.payroll_run({
								name: 'row',
								where: { entity_id: { in: entityIds }, kind: { eq: 'ON_CYCLE' } },
								limit: 10000,
								as_of: 'approved'
							})
						},
						{ concurrency: 'unbounded' }
					),
					recordsOf(ctx, input)
				],
				{ concurrency: 'unbounded' }
			);
			const { entries, employment } = records;
			const rows: Run[] = [];
			for (const [index, row] of input.entries()) {
				// the run's pay group: the one named, else the company's only one
				const groups = known.pay_group.rows.filter((entry) => entry.entity_id === row.entity_id);
				const group =
					row.pay_group_id == null
						? groups.length === 1
							? groups[0]
							: undefined
						: groups.find((entry) => entry.id === String(row.pay_group_id));
				if (group === undefined)
					return yield* ctx.refuse(
						row.pay_group_id == null
							? 'errors.payroll_run_choose_group'
							: 'errors.payroll_run_group_other_company',
						{ row: index, field: 'pay_group_id' }
					);
				const schedule = jsonObject(group.payment_schedule);
				const offCycle = row.kind === 'OFF_CYCLE';
				if (offCycle !== row.adhoc.length + row.people.length > 0)
					return yield* ctx.refuse(
						offCycle ? 'errors.payroll_run_choose_pays' : 'errors.payroll_run_names',
						{ row: index }
					);
				// an off-cycle run that names no period is of the one its people are paid in: today's, or that of the first
				// of them to leave. An entry is paid in its own stint, a person named without one in their last
				const theirOwn = row.adhoc.flatMap(({ id }) => entries.get(id)?.employment_id ?? []);
				const last = row.people
					.filter((person) => theirOwn.every(({ employee_id }) => employee_id !== person))
					.flatMap((person) => {
						const stints = employment
							.filter(
								(stint) =>
									stint.employee_id === person &&
									inGroup({ entity_id: row.entity_id, pay_group_id: group.id }, stint)
							)
							.toSorted((a, b) => a.effective_range.from.localeCompare(b.effective_range.from));
						const begun = stints.findLast((stint) => stint.effective_range.from <= ctx.today);
						return begun ?? stints.at(-1) ?? [];
					});
				const paying =
					offCycle && row.period == null
						? employment.filter(({ id }) => [...theirOwn, ...last].some((stint) => stint.id === id))
						: [];
				const day = paying.reduce<string>(
					(first, { effective_range: { to } }) => (to != null && to < first ? to : first),
					ctx.today
				);
				if (paying.some((stint) => stint.effective_range.from > day))
					return yield* ctx.refuse('errors.payroll_run_not_in_group', { row: index });
				const period = row.period ?? (offCycle ? (cycleOn(schedule, day)?.key ?? day) : undefined);
				if (period === undefined)
					return yield* ctx.refuse('errors.payroll_run_choose_period', {
						row: index,
						field: 'period'
					});
				const cycle = cycleOf(schedule, period);
				if (cycle === undefined)
					return yield* ctx.refuse('errors.payroll_run_not_a_cycle', {
						row: index,
						field: 'period',
						values: { period, group: group.name }
					});
				const theirs = known.payroll_run.rows.filter((entry) => entry.pay_group_id === group.id);
				// months close in order: one before the last closed is never paid by a run of its own
				const later = theirs.find((entry) => entry.state === 'CLOSED' && entry.period > period);
				if (!offCycle && later !== undefined)
					return yield* ctx.refuse('errors.payroll_run_later_ran', {
						row: index,
						field: 'period',
						values: { later: later.period, period }
					});
				// a group's schedule may change between runs: no day of salary is paid by two of its cycles
				const paid = theirs.find(
					(entry) =>
						entry.period !== period &&
						entry.salary_coverage.from <= cycle.to &&
						cycle.from <= String(entry.salary_coverage.to)
				);
				if (!offCycle && paid !== undefined)
					return yield* ctx.refuse('errors.payroll_run_cycle_paid', {
						row: index,
						field: 'period',
						values: {
							period: paid.period,
							from: paid.salary_coverage.from,
							to: String(paid.salary_coverage.to),
							group: group.name
						}
					});
				const pay_date = offCycle ? ctx.today : payDateOf(schedule, period);
				if (pay_date === undefined)
					return yield* ctx.refuse('errors.pay_group_no_pay_day', {
						row: index,
						field: 'pay_group_id',
						values: { group: group.name }
					});
				rows.push({
					entity_id: row.entity_id,
					pay_group_id: group.id,
					period,
					kind: offCycle ? 'OFF_CYCLE' : 'ON_CYCLE',
					salary_coverage: { from: PlainDate.unsafe(cycle.from), to: PlainDate.unsafe(cycle.to) },
					pay_date
				});
			}
			const codeOf = new Map(known.entity.rows.map((row) => [row.id, row.settings_code]));
			const laws = yield* lawsAt(ctx.query, codeOf.values()).pipe(refusing(ctx));
			for (const [index, row] of rows.entries()) {
				const code = String(codeOf.get(row.entity_id));
				const law = laws(code, row.pay_date);
				if (law === undefined)
					return yield* ctx.refuse('errors.payroll_run_no_law', {
						row: index,
						values: { code, date: row.pay_date }
					});
				const named = input[index];
				if (named !== undefined) yield* admitted(ctx, index, row, named, records, law);
			}
			yield* validateRegistered(
				ctx.query,
				'payroll_run',
				'create',
				rows.map((row) => jsonObject(row))
			).pipe(refusing(ctx));
			return changes.map(({ set }, index) => ({ ...set, ...rows[index] }));
		},
		effect: function* (changes, ctx) {
			yield* Effect.all(
				[
					applyRegisteredEffects(ctx, 'create', 'payroll_run', changes),
					Effect.forEach(changes, ({ after }) =>
						ctx.schedule(
							'payroll_calculation',
							{ run: after.id },
							{ key: `payroll_run:${after.id}` }
						)
					)
				],
				{ concurrency: 'unbounded' }
			);
		}
	},
	update: {
		fields: ['state', 'calculation', 'pay_date', 'people'],
		// the run alone names an entry, or takes it off: no entry says so of itself
		adhoc: { fields: [] },
		payslips: { fields: payslipFields },
		transform: function* (changes, ctx) {
			// the approving decision finds a run closed, or reopened, already
			const runs = changes.flatMap(({ before, after }, row) =>
				(ctx.approving || before.state !== 'CLOSED') && after.state === 'CLOSED'
					? [{ row, run: after }]
					: []
			);
			const reopened = changes.flatMap(({ before, after }, row) =>
				(ctx.approving || before.state === 'CLOSED') && after.state === 'PREPARING'
					? [{ row, run: after }]
					: []
			);
			const renamed = changes.flatMap(({ before, set, after }, row) =>
				set.people === undefined && set.adhoc === undefined
					? []
					: [
							{
								row,
								before,
								after,
								// what it comes to name: the rest was looked at when it was
								names: {
									people: (after.people ?? []).filter((id) => before.people?.includes(id) !== true),
									adhoc: after.adhoc.filter(({ id }) => before.adhoc.every((one) => one.id !== id))
								}
							}
						]
			);
			if (renamed.length > 0) {
				const [records, laws, payroll_run] = yield* Effect.all(
					[
						recordsOf(
							ctx,
							renamed.map(({ names }) => names)
						),
						lawOn(
							ctx.query,
							renamed.map(({ after }) => ({ entity: after.entity_id, on: ctx.today }))
						).pipe(refusing(ctx)),
						// one whose reopening waits for approval is still closed
						ctx.query.payroll_run({
							name: 'row',
							where: {
								id: { in: renamed.map(({ after }) => after.id) },
								state: { eq: 'CLOSED' }
							},
							limit: 10000,
							as_of: 'approved'
						})
					],
					{ concurrency: 'unbounded' }
				);
				for (const [nth, { row, before, after, names }] of renamed.entries()) {
					if (
						after.kind === 'ON_CYCLE' ||
						before.state === 'CLOSED' ||
						payroll_run.rows.some(({ id }) => id === after.id) ||
						runs.length + reopened.length > 0
					)
						return yield* ctx.refuse('errors.payroll_run_names', { row });
					if ((after.people ?? []).length + after.adhoc.length === 0)
						return yield* ctx.refuse('errors.payroll_run_choose_pays', { row });
					yield* admitted(ctx, row, after, names, records, laws[nth]);
				}
			}
			const sets = changes.map(({ set }, row) =>
				// everyone it pays is gone through again, from the first
				[...reopened, ...renamed].some((one) => one.row === row)
					? { ...set, state: 'PREPARING' as const, calculation: { kind: 'working' as const } }
					: set
			);
			if (runs.length + reopened.length === 0) return sets;
			if (runs.length === 0) return { sets, on_approved: yield* reopening(ctx, reopened) };
			if (reopened.length === 0) return { sets, on_approved: yield* closing(ctx, runs) };
			return yield* ctx.refuse('errors.payroll_run_close_or_reopen', { row: runs[0]?.row ?? 0 });
		},
		effect: function* (changes, ctx) {
			// a write to an entry has its people gone through again: whom HR names themselves, this does
			yield* Effect.forEach(
				changes.filter((change) => change.changed('people')),
				({ after }) =>
					ctx.schedule(
						'payroll_calculation',
						{ run: after.id },
						{ key: `payroll_run:${after.id}`, conflict: 'earliest' }
					),
				{ concurrency: 'unbounded' }
			);
			const closed = changes.flatMap(({ before, after }) =>
				before.state !== 'CLOSED' && after.state === 'CLOSED' ? [after.id] : []
			);
			if (closed.length === 0) return;
			const { payslip: payslips } = yield* queryRows({
				payslip: ctx.query.payslip({
					name: 'row',
					where: { payroll_run_id: { in: closed } },
					limit: 10000
				})
			});
			// the law's own effects, and nothing else: one that fails on the data stops only these. What every close
			// needs beside them is started by the close itself: the drafts that hold anyone it paid are gone through again
			// (`payroll_calculation`), and their leave is looked at again (`payroll_closed`)
			yield* Effect.all(
				[
					applyRegisteredEffects(ctx, 'update', 'payroll_run', changes),
					// a payslip is one once it is paid
					applyRegisteredEffects(
						ctx,
						'create',
						'payslip',
						payslips.map((after) => ({ after }))
					)
				],
				{ concurrency: 'unbounded' }
			);
		}
	},
	delete: {
		// a closed run is locked (`closed_run`): it is reopened first, and until that is agreed to it is still closed
		transform: function* (changes, ctx) {
			const open = changes.flatMap(({ before }) => (before.state === 'CLOSED' ? [] : [before.id]));
			if (open.length === 0) return;
			const payroll_run = yield* ctx.query.payroll_run({
				name: 'row',
				where: { id: { in: open }, state: { eq: 'CLOSED' } },
				limit: 1,
				as_of: 'approved'
			});
			const [waiting] = payroll_run.rows;
			if (waiting !== undefined)
				return yield* ctx.refuse('errors.payroll_run_waiting', {
					row: changes.findIndex(({ before }) => before.id === waiting.id),
					values: { period: waiting.period }
				});
		}
	}
});
