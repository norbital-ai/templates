import { model, PlainDate } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import { jsonObject } from '../../../lib/foundation.js';
import { attendanceOf, cycleOf, cycleStarted, payDateOf } from './service/pay_cycle.js';
import { idOf, idsOf, restOf } from '../../../lib/reads.js';

import {
	runPostings,
	syncLatePosted,
	undone
} from '../employee_profile/employee_balance/service/service.js';
import { ledgerKey } from '../employee_profile/employee_balance/service/core.js';
import { amendedRun, RECOVERY } from './service/amended.js';
import { loadRun } from './service/run_calculation.js';
import { lawsAt } from '../jurisdiction/service/law.js';
import { tap, validateRegistered } from '../jurisdiction/service/registrations.js';
import { refusing } from './service/amendments.js';

const FORMAT_DECIMAL = new Intl.NumberFormat('en', {
	useGrouping: false,
	maximumFractionDigits: 20
});
const FORMAT_MONEY = new Intl.NumberFormat('en', {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
	useGrouping: false
});
/** A run is finalized paid only once approved: a provisional PAID write still holds its people. */
const isFinalPaid = (entry: { readonly state: string; readonly $approval?: unknown }) =>
	entry.state === 'PAID' && entry.$approval == null;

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
		state: {
			kind: 'state',
			initial: 'UNPAID',
			states: {
				UNPAID: { to: ['PAID'] },
				PAID: { to: [] }
			}
		}
	},
	constraints: {
		one_cycle_run: { unique: ['pay_group_id', 'period'], where: { kind: { eq: 'ON_CYCLE' } } },
		// a paid run is locked: correct the record where it was recorded, the next run carries the difference
		paid_run: { locked: { state: { eq: 'PAID' } } }
	},
	outputs: {
		default: {
			fields: 'all',
			payslips: { fields: 'all' },
			entity_id: { fields: 'all' },
			pay_group_id: { fields: 'all' }
		}
	},
	create: {
		// the rows a run prices and seals are linked through their `payroll_run_id`, as are the amended periods it carried
		fields: ['entity_id', 'pay_group_id', 'period', 'kind', 'salary_coverage', 'pay_date'],
		payslips: {
			fields: [
				'employee_id',
				'employment_id',
				'entity_id',
				'basic_earnings',
				'gross_earnings',
				'net_pay',
				'total_deductions',
				'employer_cost',
				'period',
				'ordinary_wages',
				'employee_statutory',
				'tax_withheld'
			]
		},
		leave: { fields: [] },
		leave_day: { fields: [] },
		claim: { fields: [] },
		adhoc: { fields: [] },
		repayment: { fields: [] },
		case: { fields: [] },
		roster_entry: { fields: [] },
		amendments: { fields: [] },
		// a company with one pay group needs none named
		filled: { fields: ['pay_group_id', 'salary_coverage', 'pay_date'] },
		transform: function* (changes, ctx) {
			// the approving decision asks again only for what the run posts: its payslips stand
			if (ctx.approving)
				return {
					sets: changes.map(({ set }) => set),
					on_approved: yield* runPostings(
						ctx.query,
						changes.map(({ after: run }) => ({ id: run.id, pay_date: String(run.pay_date) }))
					).pipe(refusing(ctx))
				};
			const input = changes.map(({ after }) => after);
			const entityIds = [...new Set(input.map((row) => row.entity_id))];
			// open and closed amendment rows of these companies: open ones are carried, closed ones record which run carried
			// which period. They outgrow a page, and a row left unread drops its period out of the chain
			const amendmentRows = {
				where: { pay_group_id: { is: { entity_id: { in: entityIds } } } },
				fields: ['employee_id', 'pay_group_id', 'period', 'payroll_run_id'],
				limit: 10000
			} as const;
			const known = yield* ctx.query({
				pay_group: {
					where: { entity_id: { in: entityIds } },
					fields: ['entity_id', 'name', 'payment_schedule'],
					limit: 10000
				},
				// a company's law is the jurisdiction it names, as it stands on the run's pay date
				entity: { where: { id: { in: entityIds } }, fields: ['settings_code'], limit: 10000 },
				// year-to-date only moves forward; a paid period worked out again is read off its own run. Every run of
				// the company (on-cycle and off-cycle): on-cycle history feeds replays and back pay, while any unpaid run
				// in the pay group blocks starting the next on-cycle or off-cycle carrier run.
				payroll_run: {
					where: { entity_id: { in: entityIds } },
					fields: [
						'entity_id',
						'pay_group_id',
						'period',
						'kind',
						'salary_coverage',
						'run_number',
						'pay_date',
						'state'
					],
					limit: 10000
				},
				pay_amendment: amendmentRows,
				// the tasks already raised for what someone who has left still owes these companies
				obligation: {
					where: { entity_id: { in: entityIds }, occurrence_key: { like: 'recovery:%' } },
					fields: ['occurrence_key', 'state', 'cases'],
					limit: 10000
				},
				// what HR named that another run already paid or carried
				adhoc_catalog_entry: {
					where: {
						id: { in: input.flatMap((row) => row.adhoc.map((entry) => entry.id)) },
						payroll_run_id: { is_null: false }
					},
					fields: ['id'],
					limit: 10000
				},
				claim_catalog_entry: {
					where: {
						id: { in: input.flatMap((row) => row.claim.map((entry) => entry.id)) },
						payroll_run_id: { is_null: false }
					},
					fields: ['id'],
					limit: 10000
				}
			});
			const amendments = [
				...known.pay_amendment.rows,
				...(yield* restOf(known.pay_amendment, (after) =>
					ctx
						.query({ pay_amendment: { ...amendmentRows, after } })
						.pipe(Effect.map((got) => got.pay_amendment))
				))
			];
			const attached = new Set(
				[...known.adhoc_catalog_entry.rows, ...known.claim_catalog_entry.rows].map(({ id }) => id)
			);
			// an amended period HR named that is no longer open was carried by another run
			const open = new Set(
				amendments.filter((entry) => entry.payroll_run_id == null).map(({ id }) => id)
			);
			const runs = [];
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
					return row.pay_group_id == null
						? yield* ctx.refuse('errors.payroll_run_choose_group', {
								row: index,
								field: 'pay_group_id'
							})
						: yield* ctx.refuse('errors.payroll_run_group_other_company', {
								row: index,
								field: 'pay_group_id'
							});
				const schedule = jsonObject(group.payment_schedule);
				const cycle = cycleOf(schedule, row.period);
				if (cycle === undefined)
					return yield* ctx.refuse('errors.payroll_run_not_a_cycle', {
						row: index,
						field: 'period',
						values: { period: row.period, group: group.name }
					});
				const offCycle = row.kind === 'OFF_CYCLE';
				if (!offCycle && !cycleStarted(cycle, ctx.today))
					return yield* ctx.refuse('errors.payroll_run_cycle_not_started', {
						row: index,
						field: 'period',
						values: { period: row.period, from: cycle.from }
					});
				const prior = known.payroll_run.rows.filter((entry) => entry.pay_group_id === group.id);
				// year-to-date only moves forward: a skipped cycle cannot run behind a later one
				const later = prior.find((entry) => entry.kind === 'ON_CYCLE' && entry.period > row.period);
				if (!offCycle && later !== undefined)
					return yield* ctx.refuse('errors.payroll_run_later_ran', {
						row: index,
						field: 'period',
						values: { later: later.period, period: row.period }
					});
				// back-pay, balances and amendments only read finalised PAID runs: close or delete any unpaid run (on-cycle
				// or off-cycle) in this pay group before starting the next on-cycle run or off-cycle amendment carrier
				const unpaidPrior =
					prior.find(
						(entry) =>
							!isFinalPaid(entry) && !(entry.kind === 'ON_CYCLE' && entry.period === row.period)
					) ?? runs.find((entry) => entry.row.pay_group_id === group.id)?.row;
				if (!offCycle && unpaidPrior !== undefined)
					return yield* ctx.refuse('errors.payroll_run_prior_unpaid', {
						row: index,
						field: 'period',
						values: { prior: String(unpaidPrior.period), period: row.period }
					});
				// a group's schedule may change after it ran: no day of salary is paid by two of its cycles
				const paid = prior.find(
					(entry) =>
						entry.kind === 'ON_CYCLE' &&
						entry.period !== row.period &&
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
				const pay_date = offCycle ? ctx.today : payDateOf(schedule, row.period);
				if (pay_date === undefined)
					return yield* ctx.refuse('errors.pay_group_no_pay_day', {
						row: index,
						field: 'pay_group_id',
						values: { group: group.name }
					});
				// the rows HR named for an off-cycle run, linked under their layer's name
				const pays = new Set([...row.adhoc, ...row.claim].map((entry) => entry.id));
				// the open amendment rows HR named for an off-cycle run: it carries their people's earlier periods
				const carries = new Set(row.amendments.map((entry) => entry.id));
				if (offCycle && pays.size === 0 && carries.size === 0)
					return yield* ctx.refuse('errors.payroll_run_choose_pays', { row: index });
				// an off-cycle run is either a standalone payout (adhoc/claim) or an amendment carrier, never both:
				// mixing them would price the payout entry both inside the replayed period and as an off-cycle own line
				if (offCycle && pays.size > 0 && carries.size > 0)
					return yield* ctx.refuse('errors.payroll_run_mix_off_cycle', { row: index });
				// a row another run sealed (or an earlier row in this batch named) is not paid twice
				if ([...pays].some((id) => attached.has(id)) || [...carries].some((id) => !open.has(id)))
					return yield* ctx.refuse('errors.payroll_run_already_attached', { row: index });
				if (offCycle && carries.size > 0 && unpaidPrior !== undefined)
					return yield* ctx.refuse('errors.payroll_run_prior_unpaid', {
						row: index,
						field: 'period',
						values: { prior: String(unpaidPrior.period), period: row.period }
					});
				const futureCarry = amendments.find(
					(entry) => carries.has(entry.id) && entry.period > row.period
				);
				if (offCycle && futureCarry !== undefined)
					return yield* ctx.refuse('errors.payroll_run_later_ran', {
						row: index,
						field: 'period',
						values: { later: futureCarry.period, period: row.period }
					});
				const orphanCarry = amendments.find(
					(entry) =>
						carries.has(entry.id) &&
						!known.payroll_run.rows.some(
							(priorRun) =>
								priorRun.kind === 'ON_CYCLE' &&
								isFinalPaid(priorRun) &&
								priorRun.pay_group_id === entry.pay_group_id &&
								priorRun.period === entry.period
						)
				);
				if (offCycle && orphanCarry !== undefined)
					return yield* ctx.refuse('errors.payroll_run_already_attached', { row: index });
				for (const id of pays) attached.add(id);
				for (const id of carries) open.delete(id);
				const deferredSince = offCycle
					? undefined
					: prior
							.filter((entry) => entry.kind === 'ON_CYCLE' && entry.period < row.period)
							.map(
								(entry) =>
									attendanceOf(schedule, {
										from: String(entry.salary_coverage.from),
										to: String(entry.salary_coverage.to)
									}).from
							)
							.toSorted()[0];
				runs.push({
					id: row.id,
					row: {
						entity_id: row.entity_id,
						pay_group_id: group.id,
						period: row.period,
						kind: offCycle ? ('OFF_CYCLE' as const) : ('ON_CYCLE' as const),
						salary_coverage: { from: PlainDate.unsafe(cycle.from), to: PlainDate.unsafe(cycle.to) },
						pay_date
					},
					code: String(
						known.entity.rows.find((entry) => entry.id === row.entity_id)?.settings_code
					),
					frame: offCycle
						? { attendance: cycle, pays, carries }
						: {
								attendance: attendanceOf(schedule, cycle),
								...(deferredSince === undefined ? {} : { deferredSince })
							}
				});
			}
			// fixed once the loop is done: the reads below close over it
			const planned = [...runs];
			const rows = planned.map(({ row }) => row);
			// each run's one read and what it carries, every run at once, beside the registered rules' reads; the first run's
			// refusal, in the write's order, is the one said
			const admit = Effect.forEach(
				planned,
				({ id, row, code, frame }, index) =>
					Effect.gen(function* () {
						const data = yield* loadRun(ctx.query, jsonObject(row), frame, code).pipe(
							refusing(ctx)
						);
						if (data.law_settings?.[0] === undefined)
							return yield* ctx.refuse('errors.payroll_run_no_law', {
								row: index,
								values: { code, date: row.pay_date }
							});
						const result = yield* amendedRun(
							ctx.query,
							{ id: id, row: jsonObject(row), frame, data },
							{
								runs: known.payroll_run.rows
									.filter((entry) => entry.kind === 'ON_CYCLE')
									.map((entry) => jsonObject(entry)),
								groups: known.pay_group.rows.map((entry) => jsonObject(entry)),
								amendments: amendments.map((entry) => jsonObject(entry)),
								entities: known.entity.rows.map((entry) => jsonObject(entry)),
								recovered: new Set(
									known.obligation.rows
										.filter((task) => task.state === 'FULFILLED')
										.flatMap((task) =>
											task.occurrence_key.startsWith('recovery:RUN:')
												? (task.cases ?? []).map((c) => c.occurrence_key)
												: [task.occurrence_key]
										)
								)
							}
						).pipe(refusing(ctx));
						// a stint ends the employment only at an exit, with its last stretch: one that runs on, or ends later, is
						// paid by a later run. Someone no later run pays owes what could not be taken: HR recovers it.
						const coveredTo = row.salary_coverage.to;
						const leaves = (employee: string) =>
							![
								...new Map(
									(data.employment ?? [])
										.filter((contract) => String(contract.employee_id) === employee)
										.map((contract) => [String(contract.id), contract])
								).values()
							].some((contract) => {
								const to = jsonObject(contract.effective_range).to;
								return contract.exit !== true || to == null || String(to) > coveredTo;
							});
						const leaving = result.deferred.filter(leaves);
						// the periods the next run works out again: this run's own where a recovery outran the pay, and each one
						// priced on a row a request holds. Nobody's last payslip waits for a next run.
						const again = [
							...new Map(
								[
									...result.deferred.map((employee) => ({
										employee,
										pay_group: String(row.pay_group_id),
										period: row.period
									})),
									...result.inFlight
								]
									.filter(({ employee }) => !leaves(employee))
									.map((held) => [`${held.employee}/${held.pay_group}/${held.period}`, held])
							).values()
						];
						// an off-cycle run seals what it pays: an entry with no payslip here would never be paid
						const paid = new Set(result.payslips.map((slip) => slip.employment_id));
						if (
							frame.pays !== undefined &&
							[...(data.adhoc_catalog_entry ?? []), ...(data.claim_catalog_entry ?? [])].some(
								(entry) => !paid.has(String(entry.employment_id))
							)
						)
							return yield* ctx.refuse('errors.payroll_run_not_in_group');
						if (frame.pays !== undefined) {
							// someone still employed it pays too little is left for their next on-cycle run. Someone who has left has
							// no such run: the payslip ends at zero and one task names what they owe.
							if (result.deferred.some((employee) => !leaving.includes(employee)))
								return yield* ctx.refuse('errors.payroll_run_carry_takes_back');
							// nothing negative posts to a balance, so a deduction that outruns the run waits for the next on-cycle run
							if (result.payslips.some((slip) => slip.net_pay < 0))
								return yield* ctx.refuse('errors.payroll_run_below_zero');
						}
						return { id, row, frame, data, result, leaving, again };
					}).pipe(Effect.exit),
				{ concurrency: 'unbounded' }
			).pipe(Effect.flatMap((exits) => Effect.all(exits)));
			// a rule's refusal still comes first, as when the rules read before the runs
			const [, admitted] = yield* Effect.all(
				[
					validateRegistered(
						ctx.query,
						'payroll_run',
						'create',
						rows.map((row) => jsonObject(row))
					).pipe(refusing(ctx)),
					Effect.exit(admit)
				],
				{ concurrency: 'unbounded' }
			);
			const worked = yield* admitted;
			// batch safety: no two runs created in the same write may seal the same entry/amendment or pay the same employee twice
			if (worked.length > 1) {
				const seenLinks = new Set<string>();
				const seenEmployees = new Set<string>();
				for (const { result } of worked) {
					for (const [layer, ids] of Object.entries(result.attaches)) {
						for (const itemId of ids) {
							const key = `${layer}/${itemId}`;
							if (seenLinks.has(key))
								return yield* ctx.refuse('errors.payroll_run_already_attached');
							seenLinks.add(key);
						}
					}
					for (const amendId of result.taken) {
						const key = `pay_amendment/${amendId}`;
						if (seenLinks.has(key)) return yield* ctx.refuse('errors.payroll_run_already_attached');
						seenLinks.add(key);
					}
					for (const slip of result.payslips) {
						if (seenEmployees.has(slip.employee_id))
							return yield* ctx.refuse('errors.payroll_run_already_attached');
						seenEmployees.add(slip.employee_id);
					}
				}
			}
			const calculated = [];
			const deferred = [];
			const owing = [];
			// each run's payslips as they are written and posted
			const made = worked.map((entry) => ({
				...entry,
				payslips: entry.result.payslips.map((slip) => ({
					employee_id: idOf('employee_profile', slip.employee_id),
					employment_id: idOf('employment', slip.employment_id),
					entity_id: idOf('entity', slip.entity_id),
					basic_earnings: FORMAT_DECIMAL.format(slip.basic_earnings),
					gross_earnings: FORMAT_DECIMAL.format(slip.gross_earnings),
					net_pay: FORMAT_DECIMAL.format(slip.net_pay),
					total_deductions: FORMAT_DECIMAL.format(slip.total_deductions),
					employer_cost: FORMAT_DECIMAL.format(slip.employer_cost),
					period: slip.period,
					ordinary_wages: FORMAT_DECIMAL.format(slip.ordinary_wages),
					employee_statutory: BigDecimal.format(
						BigDecimal.fromNumberUnsafe(slip.employee_statutory)
					),
					tax_withheld: FORMAT_DECIMAL.format(slip.tax_withheld),
					breakdown: slip.breakdown
				}))
			}));
			const attaches = (layer: string) =>
				worked.flatMap(({ result }) => result.attaches[layer] ?? []);
			// a month of rosters runs past Fuselage's 1,000 values a list: one read, the list in chunks
			const anyOf = <T extends string>(list: readonly T[]) => ({
				or: Array.from({ length: Math.ceil(list.length / 1000) || 1 }, (_, at) => ({
					id: { in: list.slice(at * 1000, at * 1000 + 1000) }
				}))
			});
			// the rows the runs seal, linked at the revision read: a large workforce's month of them is more than one page, and
			// a row left unread would stay unsealed and be paid again
			const seals = {
				leave_catalog_entry: {
					where: anyOf(attaches('leave').map((entry) => idOf('leave_catalog_entry', entry))),
					fields: ['revision'],
					limit: 10000
				},
				leave_catalog_entry_day: {
					where: anyOf(
						attaches('leave_day').map((entry) => idOf('leave_catalog_entry_day', entry))
					),
					fields: ['revision'],
					limit: 10000
				},
				claim_catalog_entry: {
					where: anyOf(attaches('claim').map((entry) => idOf('claim_catalog_entry', entry))),
					fields: ['revision'],
					limit: 10000
				},
				adhoc_catalog_entry: {
					where: anyOf(attaches('adhoc').map((entry) => idOf('adhoc_catalog_entry', entry))),
					fields: ['revision'],
					limit: 10000
				},
				loan_catalog_entry_repayment: {
					where: anyOf(
						attaches('repayment').map((entry) => idOf('loan_catalog_entry_repayment', entry))
					),
					fields: ['revision'],
					limit: 10000
				},
				workplace_case_catalog_entry: {
					where: anyOf(
						attaches('case').map((entry) => idOf('workplace_case_catalog_entry', entry))
					),
					fields: ['revision'],
					limit: 10000
				},
				roster_entry: {
					where: anyOf(attaches('roster_entry').map((entry) => idOf('roster_entry', entry))),
					fields: ['revision'],
					limit: 10000
				},
				pay_amendment: {
					where: anyOf(
						worked
							.flatMap(({ result }) => result.taken)
							.map((entry) => idOf('pay_amendment', entry))
					),
					fields: ['revision'],
					limit: 10000
				}
			} as const;
			// the people the runs pay: an unpaid run that holds any of them stops these
			const paidHere = idsOf(
				'employee_profile',
				worked.flatMap(({ result }) => result.payslips.map((slip) => slip.employee_id))
			);
			// what the runs post goes on the laws they were priced on, which this invocation has read
			const laws = yield* lawsAt(
				ctx.query,
				planned.map(({ code }) => code)
			).pipe(refusing(ctx));
			// one read for every run, beside those postings: where the people an off-cycle run pays work, and the rows each
			// run seals, linked at the revision read (a row changed since is a conflict)
			const [sealed, posted] = yield* Effect.all(
				[
					ctx.query({
						employment: {
							where: {
								employee_id: {
									in: worked.flatMap(({ frame, result }) =>
										frame.pays === undefined
											? []
											: result.payslips.map((slip) => idOf('employee_profile', slip.employee_id))
									)
								}
							},
							fields: ['employee_id', 'entity_id', 'effective_range'],
							limit: 10000
						},
						...seals,
						payroll_run: {
							where: { payslips: { some: { employee_id: { in: paidHere } } } },
							fields: ['id', 'kind', 'period', 'state'],
							payslips: { where: { employee_id: { in: paidHere } }, fields: ['employee_id'] },
							limit: 10000
						}
					}),
					// the runs' own refusals below still come first
					Effect.exit(
						runPostings(
							ctx.query,
							made.map(({ id, row, payslips }) => ({
								id,
								pay_date: row.pay_date,
								payslips: payslips.map(jsonObject)
							})),
							laws
						).pipe(refusing(ctx))
					)
				],
				{ concurrency: 'unbounded' }
			);
			const paged = yield* Effect.all(
				{
					leave_catalog_entry: restOf(sealed.leave_catalog_entry, (after) =>
						ctx
							.query({ leave_catalog_entry: { ...seals.leave_catalog_entry, after } })
							.pipe(Effect.map((got) => got.leave_catalog_entry))
					),
					leave_catalog_entry_day: restOf(sealed.leave_catalog_entry_day, (after) =>
						ctx
							.query({ leave_catalog_entry_day: { ...seals.leave_catalog_entry_day, after } })
							.pipe(Effect.map((got) => got.leave_catalog_entry_day))
					),
					claim_catalog_entry: restOf(sealed.claim_catalog_entry, (after) =>
						ctx
							.query({ claim_catalog_entry: { ...seals.claim_catalog_entry, after } })
							.pipe(Effect.map((got) => got.claim_catalog_entry))
					),
					adhoc_catalog_entry: restOf(sealed.adhoc_catalog_entry, (after) =>
						ctx
							.query({ adhoc_catalog_entry: { ...seals.adhoc_catalog_entry, after } })
							.pipe(Effect.map((got) => got.adhoc_catalog_entry))
					),
					loan_catalog_entry_repayment: restOf(sealed.loan_catalog_entry_repayment, (after) =>
						ctx
							.query({
								loan_catalog_entry_repayment: { ...seals.loan_catalog_entry_repayment, after }
							})
							.pipe(Effect.map((got) => got.loan_catalog_entry_repayment))
					),
					workplace_case_catalog_entry: restOf(sealed.workplace_case_catalog_entry, (after) =>
						ctx
							.query({
								workplace_case_catalog_entry: { ...seals.workplace_case_catalog_entry, after }
							})
							.pipe(Effect.map((got) => got.workplace_case_catalog_entry))
					),
					roster_entry: restOf(sealed.roster_entry, (after) =>
						ctx
							.query({ roster_entry: { ...seals.roster_entry, after } })
							.pipe(Effect.map((got) => got.roster_entry))
					),
					pay_amendment: restOf(sealed.pay_amendment, (after) =>
						ctx
							.query({ pay_amendment: { ...seals.pay_amendment, after } })
							.pipe(Effect.map((got) => got.pay_amendment))
					)
				},
				{ concurrency: 'unbounded' }
			);
			/** Every row of a sealed layer: its first page and the pages after it. */
			const every = <R>(first: { readonly rows: readonly R[] }, rest: readonly R[]) => [
				...first.rows,
				...rest
			];
			/** A run's own rows of one layer, each at the revision read. */
			const linked = <R extends { readonly id: string; readonly revision: number }>(
				rows: readonly R[],
				wanted: readonly string[]
			) => {
				const own = new Set(wanted);
				return rows.filter((row) => own.has(row.id)).map(({ id, revision }) => ({ id, revision }));
			};
			for (const [index, { id, row, frame, result, leaving, again, payslips }] of made.entries()) {
				// ON_CYCLE blocks on any unpaid/provisional-PAID OFF_CYCLE run for its employees (even across groups/companies);
				// an OFF_CYCLE amendment carrier blocks on ANY unpaid/provisional-PAID run for its employees across groups/companies.
				const isCarrier = frame.carries !== undefined && frame.carries.size > 0;
				const isOnCycle = frame.pays === undefined;
				if (isOnCycle || isCarrier) {
					const empIds = new Set(result.payslips.map((slip) => slip.employee_id));
					const unpaidForEmp = sealed.payroll_run.rows.find(
						(other) =>
							!isFinalPaid(other) &&
							(isCarrier || other.kind === 'OFF_CYCLE') &&
							other.payslips.some((slip) => empIds.has(slip.employee_id))
					);
					if (unpaidForEmp !== undefined)
						return yield* ctx.refuse('errors.payroll_run_prior_unpaid', {
							row: index,
							field: 'period',
							values: { prior: unpaidForEmp.period, period: row.period }
						});
				}
				if (frame.pays !== undefined) {
					// the month's totals hold both companies: on-cycle, each stands alone. A payslip that only carries earlier
					// periods adds nothing to this month: someone who moved company is paid what the old one owes them
					const { from, to } = row.salary_coverage;
					const paid = new Set(
						result.payslips
							.filter((slip) => slip.breakdown.lines.some((line) => line.period === undefined))
							.map((slip) => slip.employee_id)
					);
					const both = sealed.employment.rows.some(
						({ employee_id, entity_id, effective_range: range }) =>
							paid.has(employee_id) &&
							entity_id !== row.entity_id &&
							range.from <= to &&
							(range.to == null || range.to >= from)
					);
					if (both) return yield* ctx.refuse('errors.payroll_run_moved_company');
				}
				const ids = (layer: string) => result.attaches[layer] ?? [];
				calculated.push({
					...row,
					payslips,
					leave: linked(every(sealed.leave_catalog_entry, paged.leave_catalog_entry), ids('leave')),
					leave_day: linked(
						every(sealed.leave_catalog_entry_day, paged.leave_catalog_entry_day),
						ids('leave_day')
					),
					claim: linked(every(sealed.claim_catalog_entry, paged.claim_catalog_entry), ids('claim')),
					adhoc: linked(every(sealed.adhoc_catalog_entry, paged.adhoc_catalog_entry), ids('adhoc')),
					repayment: linked(
						every(sealed.loan_catalog_entry_repayment, paged.loan_catalog_entry_repayment),
						ids('repayment')
					),
					case: linked(
						every(sealed.workplace_case_catalog_entry, paged.workplace_case_catalog_entry),
						ids('case')
					),
					roster_entry: linked(every(sealed.roster_entry, paged.roster_entry), ids('roster_entry')),
					amendments: linked(every(sealed.pay_amendment, paged.pay_amendment), result.taken)
				});
				// Someone who has left and still owes: no later run pays them, so the rest is HR's to recover. One task says so;
				// fulfilling it settles the recovery. An off-cycle run may carry for the same person more than once.
				const recoveries = [];
				for (const employee of leaving) {
					const slip = result.payslips.find((entry) => entry.employee_id === employee);
					const owed = slip?.breakdown.lines.find((line) => line.code === RECOVERY)?.amount;
					if (slip === undefined || owed === undefined) continue;
					const occurrence_key = `recovery:${slip.employment_id}:${row.period}${frame.pays === undefined ? '' : `:${id}`}`;
					if (known.obligation.rows.some((task) => task.occurrence_key === occurrence_key))
						continue;
					recoveries.push({
						amount: owed,
						entity_id: row.entity_id,
						employee_id: idOf('employee_profile', employee),
						employment_id: idOf('employment', slip.employment_id),
						title: `Recover ${FORMAT_MONEY.format(owed)} outside payroll: the last payslip (${row.period}) ended at zero and no later run pays this person`,
						occurrence_key
					});
				}
				if (recoveries.length === 1 && recoveries[0]) {
					const { amount: _owed, ...single } = recoveries[0];
					owing.push(single);
				} else if (recoveries.length > 1) {
					owing.push({
						entity_id: row.entity_id,
						title: `Recover outside payroll · ${row.period} · ${recoveries.length} final payslips`,
						occurrence_key: `recovery:RUN:${id}`,
						cases: recoveries.map(({ entity_id: _entity, ...item }) => item)
					});
				}
				// a run made again after it was deleted finds the row its first making left: one open row a person and period
				deferred.push(
					...again
						.filter(
							({ employee, pay_group, period }) =>
								!amendments.some(
									(held) =>
										held.payroll_run_id == null &&
										held.employee_id === employee &&
										held.pay_group_id === pay_group &&
										held.period === period
								)
						)
						.map(({ employee, pay_group, period }) => ({
							employee_id: idOf('employee_profile', employee),
							pay_group_id: idOf('pay_group', pay_group),
							period
						}))
				);
			}
			return {
				sets: calculated,
				on_approved: {
					...(yield* posted),
					...(deferred.length === 0 ? {} : { pay_amendment: { create: deferred } }),
					...(owing.length === 0 ? {} : { obligation: { create: owing } })
				}
			};
		},
		effect: function* (changes, ctx) {
			yield* Effect.all(
				[
					tap(
						ctx,
						'create',
						'payroll_run',
						changes.map(({ after }) => ({ after }))
					),
					// leave a run posts into a year before this one can change what carried since
					syncLatePosted(
						ctx,
						changes.map(({ after }) => `payroll_run:${after.id}`)
					)
				],
				{ concurrency: 'unbounded' }
			);
		}
	},
	update: {
		fields: ['state'],
		transform: function* (changes, ctx) {
			const paying = changes
				.map((change, index) => ({ change, index }))
				.filter(({ change }) => change.before.state !== 'PAID' && change.after.state === 'PAID');
			if (paying.length > 0) {
				const payingIds = new Set(paying.map(({ change }) => change.after.id));
				const groupIds = [...new Set(paying.map(({ change }) => change.after.pay_group_id))];
				const { payroll_run: unpaidRuns } = yield* ctx.query({
					payroll_run: {
						where: {
							pay_group_id: { in: groupIds }
						},
						fields: ['id', 'pay_group_id', 'period', 'kind', 'run_number', 'state'],
						limit: 10000
					}
				});
				for (const { change, index } of paying) {
					const targetRunNumber = unpaidRuns.rows.find(
						(entry) => entry.id === change.after.id
					)?.run_number;
					const earlierUnpaid = unpaidRuns.rows.find(
						(entry) =>
							entry.pay_group_id === change.after.pay_group_id &&
							!payingIds.has(entry.id) &&
							!isFinalPaid(entry) &&
							(entry.period < change.after.period ||
								(change.after.kind === 'OFF_CYCLE' &&
									entry.kind === 'ON_CYCLE' &&
									entry.period === change.after.period) ||
								(targetRunNumber !== undefined &&
									entry.period === change.after.period &&
									entry.run_number < targetRunNumber))
					);
					if (earlierUnpaid !== undefined)
						return yield* ctx.refuse('errors.payroll_run_pay_prior_first', {
							row: index,
							field: 'state',
							values: { prior: earlierUnpaid.period, period: change.after.period }
						});
				}
			}
			const warnings = yield* validateRegistered(
				ctx.query,
				'payroll_run',
				'update',
				changes.map((change) => jsonObject(change.after))
			).pipe(refusing(ctx));
			if (paying.length > 0 && warnings.length > 0) {
				const payingRows = new Set(paying.map(({ index }) => index));
				const blocking = warnings.find((warning) => payingRows.has(warning.index));
				if (blocking !== undefined)
					return yield* ctx.refuse('errors.payroll_run_validation_failed', {
						row: blocking.index,
						field: 'state',
						values: { detail: blocking.message }
					});
			}
			return changes.map((change) => change.set);
		},
		effect: function* (changes, ctx) {
			const paid = changes.flatMap(({ before, after }) =>
				before.state !== 'PAID' && after.state === 'PAID' ? [after.id] : []
			);
			// service bands and anniversaries move on no event of their own: a paid run looks again at whom it paid
			const [, { payslip }] = yield* Effect.all(
				[
					tap(ctx, 'update', 'payroll_run', changes),
					ctx.query({
						payslip: {
							where: { payroll_run_id: { in: paid } },
							fields: ['employee_id'],
							limit: 10000
						}
					})
				],
				{ concurrency: 'unbounded' }
			);
			if (payslip.rows.length === 0) return;
			const employees = [...new Set(payslip.rows.map((row) => row.employee_id))];
			yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
		}
	},
	// a paid run is locked (`paid_run`)
	delete: {
		transform: function* (changes, ctx) {
			const ids = changes.map(({ before }) => before.id);
			// what the run posted comes back off the balance with it
			const back = undone(
				ctx.query,
				ids.map((id) => `payroll_run:${id}`)
			).pipe(refusing(ctx));
			if (ctx.approving) return { on_approved: yield* back };
			// a later run's year-to-date already counts this one, for anyone paid in both, in any company of the same totals:
			// the deleted runs' numbers and people, then one of their payslips in a run made after them
			const counted = Effect.gen(function* () {
				const { payslip: own, payroll_run: deleted } = yield* ctx.query({
					payslip: {
						where: { payroll_run_id: { in: ids } },
						fields: ['employee_id'],
						limit: 10000
					},
					payroll_run: { where: { id: { in: ids } }, fields: ['run_number'], limit: 10000 }
				});
				if (own.rows.length === 0 || deleted.rows.length === 0) return false;
				const first = Math.min(...deleted.rows.map((row) => row.run_number));
				const { payslip: shared } = yield* ctx.query({
					payslip: {
						where: {
							employee_id: { in: [...new Set(own.rows.map((row) => row.employee_id))] },
							payroll_run_id: { is: { run_number: { gt: first } } }
						},
						fields: ['payroll_run_id'],
						// a deleted run made after the first is not a later one: past all their own payslips, one is
						limit: own.rows.length + 1
					}
				});
				return shared.rows.some((row) => !ids.includes(row.payroll_run_id));
			});
			const [refused, undoing] = yield* Effect.all([counted, Effect.exit(back)], {
				concurrency: 'unbounded'
			});
			if (refused) return yield* ctx.refuse('errors.payroll_run_counted_later');
			return { on_approved: yield* undoing };
		},
		effect: function* (changes, ctx) {
			yield* Effect.all(
				[
					syncLatePosted(
						ctx,
						changes.map(({ before }) => `payroll_run:${before.id}`)
					),
					// keyed by the runs it cleans up after: a retried effect queues it once
					ctx.schedule(
						'payroll_run_cleanup',
						{
							runs: changes.map(({ before }) => ({
								id: before.id,
								entity_id: before.entity_id,
								pay_group_id: before.pay_group_id,
								period: before.period,
								kind: before.kind
							}))
						},
						{
							key: `payroll_run_cleanup:${changes
								.map(({ before }) => before.id)
								.toSorted()
								.join(',')}`
						}
					)
				],
				{ concurrency: 'unbounded' }
			);
		}
	}
});
