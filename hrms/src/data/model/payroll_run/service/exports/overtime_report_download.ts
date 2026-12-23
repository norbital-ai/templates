import { Effect, Schema } from 'effect';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import type { JsonObject } from '../../../../../lib/contracts.js';
import { monthEndOf } from '../../../../../lib/foundation.js';
import { everyRow, idOf, objectValue, type AnyReader } from '../../../../../lib/reads.js';
import { employerOn } from '../../../entity/service/company.js';
import { lawRead, lawsOf } from '../../../jurisdiction/service/law.js';
import {
	attended,
	contractsPaid,
	stretchOf,
	workEventsIn
} from '../../../roster_entry/service/attendance.js';
import { attendanceOf, cyclesIn, payDateOf, type PayWindow } from '../pay_cycle.js';
import { lawData, withStints } from '../run_loader.js';
import {
	evaluateEmployeeOvertime,
	overtimeWorkbookOf,
	type OvertimePerson,
	type OvertimeSheet
} from './overtime_report_export.js';
import { downloadWorkbook } from './xlsx_sheet.js';

type ReportTarget = {
	readonly entityId: Id<'entity'>;
	readonly payGroupId: Id<'pay_group'>;
	readonly payGroupName: string;
	readonly schedule: JsonObject;
	readonly period: string;
	readonly salary: PayWindow;
	readonly attendance: PayWindow;
	readonly payDate: string;
};

/** A pay group whose cycles have no day to pay on: every weekday is non-working and its pay day moves off them. */
class NoPayDay extends Schema.TaggedError<NoPayDay>()('NoPayDay', { group: Schema.String }) {}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const loadEntityContext = Effect.fn('payroll.overtimeEntityContext')(function* (
	read: AnyReader,
	entityId: Id<'entity'>,
	targets: readonly ReportTarget[]
) {
	const windows = targets.flatMap(({ attendance, salary }) => [attendance, salary]);
	const minFromDate = PlainDate.unsafe(windows.map(({ from }) => from).toSorted()[0] ?? '');
	const maxToDate = PlainDate.unsafe(
		windows
			.map(({ to }) => to)
			.toSorted()
			.reverse()[0] ?? ''
	);
	const own = { entity_id: { eq: entityId } } as const;
	// what is dated by the day is read for the report's window only: its holidays, the events over it, and the stints in
	// it. A company's changes and shifts are read whole: a change before the window is still in force in it
	const company = yield* everyRow(read, {
		entity: { where: { id: { eq: entityId } }, limit: 1 },
		entity_change: { where: own, limit: 10000 },
		shift_definition: { where: own, limit: 10000 },
		shift_pattern: { where: own, limit: 10000 },
		holiday: { where: { ...own, date: { gte: minFromDate, lte: maxToDate } }, limit: 10000 },
		work_event: {
			where: {
				...own,
				from: { lte: maxToDate },
				or: [{ to: { is_null: true } }, { to: { gte: minFromDate } }]
			},
			limit: 10000
		},
		employment: {
			where: { ...own, effective_range: { overlaps: { from: minFromDate, to: maxToDate } } },
			limit: 10000
		}
	});
	const entity = company.entity[0];
	if (entity === undefined)
		return yield* Effect.fail(new Error('The selected company could not be read.'));
	const jurisdictionCode = text(entity.settings_code);
	const laws = lawsOf(yield* everyRow(read, lawRead([jurisdictionCode])));

	const byEmployment = {
		where: { employment_id: { in: company.employment.map((row) => row.id) } },
		limit: 10000
	} as const;
	const staff =
		company.employment.length === 0
			? {}
			: yield* everyRow(read, {
					contract_terms: byEmployment,
					statutory_parameters: byEmployment,
					employee_profile: {
						where: { id: { in: [...new Set(company.employment.map((row) => row.employee_id))] } },
						limit: 10000,
						employment: {
							fields: ['id', 'employee_id', 'effective_range', 'entity_id', 'service_started_on'],
							limit: 10000,
							entity_id: { fields: ['settings_code'] }
						}
					},
					roster_entry: {
						where: { ...byEmployment.where, work_date: { gte: minFromDate, lte: maxToDate } },
						fields: [
							'id',
							'employment_id',
							'work_date',
							'shift_definition_id',
							'actual_worked_intervals',
							'planned_overtime_intervals',
							'overtime_as_time_off'
						],
						limit: 10000
					},
					leave_catalog_entry: {
						where: {
							...own,
							leave_catalog_entry_day: {
								some: { incurred_on: { gte: minFromDate, lte: maxToDate } }
							}
						},
						limit: 10000,
						leave_catalog_entry_day: {
							fields: ['id', 'leave_entry_id', 'incurred_on', 'part'],
							limit: 10000
						}
					}
				});
	return {
		entityName: text(entity.name),
		jurisdictionCode,
		laws,
		stitched: withStints({ ...company, ...staff })
	};
});

const buildTargetSheet = (
	entityName: string,
	jurisdictionCode: string,
	law: ReturnType<ReturnType<typeof lawsOf>>,
	data: Readonly<Record<string, readonly JsonObject[]>>,
	target: ReportTarget
): OvertimeSheet => {
	if (law === undefined)
		throw new Error(`No jurisdiction rules in force for ${jurisdictionCode} on ${target.payDate}.`);
	const resolved = lawData(law);
	const { settings } = law;

	const employer: JsonObject = {
		...employerOn((data.entity ?? [])[0] ?? {}, data.entity_change ?? [], target.salary.to),
		payment_schedule: target.schedule
	};
	const contracts = contractsPaid(data.employment ?? [], target.salary, target.payGroupId);
	const currency = text(settings.currency);
	const catalog = (resolved.overtime_catalog ?? []).map((row) => String(row.code ?? '')).toSorted();
	if (contracts.length === 0)
		return {
			company: entityName,
			currency,
			jurisdiction: jurisdictionCode,
			period: target.period,
			payGroup: target.payGroupName,
			attendance: target.attendance,
			catalog,
			people: []
		};

	const { employeeOf, answeringBy, workDays, holidayNamesByEmployee } = attended(data, contracts, {
		attendance: target.attendance,
		closes: target.salary.to,
		employer,
		zone: String(settings.timezone)
	});
	const profiles = new Map((data.employee_profile ?? []).map((row) => [String(row.id), row]));
	const people: OvertimePerson[] = [];
	for (const contract of contracts) {
		const employeeId = String(contract.employee_id);
		const employee = profiles.get(employeeId);
		if (employee === undefined) continue;
		const contractsOfEmployee = answeringBy.get(employeeId) ?? [];
		const days = contractsOfEmployee.flatMap((row) => workDays.get(stretchOf(row)) ?? []);
		if (days.length === 0) continue;

		// an event for one person is theirs under every stint of theirs; one for no one is everyone's
		const workEvents = workEventsIn(
			(data.work_event ?? []).filter(
				(row) =>
					row.employment_id == null || employeeOf.get(String(row.employment_id)) === employeeId
			),
			resolved.work_event_catalog
		);

		const { exit, ...version } = contract;
		const range = objectValue(contract.effective_range);
		const evaluated = evaluateEmployeeOvertime({
			settings,
			allowance: resolved.allowance_catalog ?? [],
			overtime: resolved.overtime_catalog ?? [],
			employee,
			employment: {
				...version,
				effective_range: { ...range, to: exit === true ? (range.to ?? null) : null }
			},
			employer,
			coverage: target.salary,
			period: target.period,
			payDate: target.payDate,
			days,
			workEvents,
			holidayNames: holidayNamesByEmployee.get(employeeId) ?? new Map()
		});
		if (evaluated.lines.length === 0 && evaluated.bankedHours === 0) continue;

		const terms = objectValue(contract.terms);
		people.push({
			code: text(contract.employee_number),
			name: text(employee.name),
			department: text(terms.department),
			position: text(terms.job_title),
			...evaluated
		});
	}

	return {
		company: entityName,
		currency,
		jurisdiction: jurisdictionCode,
		period: target.period,
		payGroup: target.payGroupName,
		attendance: target.attendance,
		catalog,
		people: people.toSorted((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
	};
};

const evaluateTargets = Effect.fn('payroll.overtimeEvaluateTargets')(function* (
	read: AnyReader,
	targets: readonly ReportTarget[]
) {
	const sheets: OvertimeSheet[] = [];
	if (targets.length === 0) return sheets;
	// every company's reads cross together, one wave at a time
	const contexts = yield* Effect.forEach(
		Map.groupBy(targets, (target) => target.entityId),
		([entityId, entityTargets]) =>
			loadEntityContext(read, entityId, entityTargets).pipe(
				Effect.map((context) => ({ context, entityTargets }))
			),
		{ concurrency: 'unbounded' }
	);
	for (const { context, entityTargets } of contexts) {
		for (const target of entityTargets) {
			const sheet = yield* Effect.try({
				try: () =>
					buildTargetSheet(
						context.entityName,
						context.jurisdictionCode,
						context.laws(context.jurisdictionCode, target.payDate),
						context.stitched,
						target
					),
				catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
			});
			sheets.push(sheet);
		}
	}
	return sheets;
});

/** Builds the month's overtime sheets for every pay group of one company, following each pay group's attendance cutoff. */
export const overtimeReportForMonth = Effect.fn('payroll.overtimeReportForMonth')(function* (
	read: AnyReader,
	entityId: Id<'entity'>,
	month: string
) {
	const { pay_group: groups } = yield* everyRow(read, {
		pay_group: {
			where: { entity_id: { eq: entityId } },
			fields: ['name', 'payment_schedule'],
			limit: 1000
		}
	});
	if (groups.length === 0)
		return yield* Effect.fail(new Error('No pay group is configured for this company.'));

	const fallbackStart = `${month}-01`;
	const fallbackEnd = monthEndOf(month);
	const targets: ReportTarget[] = [];
	for (const group of groups) {
		const schedule = objectValue(group.payment_schedule);
		const cycles = cyclesIn(schedule, month);
		const resolved =
			cycles.length > 0
				? cycles.map((cycle) => ({
						period: cycle.key,
						salary: { from: cycle.from, to: cycle.to },
						attendance: attendanceOf(schedule, cycle),
						payDate: payDateOf(schedule, cycle.key)
					}))
				: [
						{
							period: month,
							salary: { from: fallbackStart, to: fallbackEnd },
							attendance: attendanceOf(schedule, { from: fallbackStart, to: fallbackEnd }),
							payDate: fallbackEnd
						}
					];
		for (const { payDate, ...item } of resolved) {
			if (payDate === undefined)
				return yield* Effect.fail(new NoPayDay({ group: text(group.name) }));
			targets.push({
				entityId,
				payGroupId: group.id,
				payGroupName: text(group.name),
				schedule,
				payDate,
				...item
			});
		}
	}
	targets.sort(
		(a, b) => a.period.localeCompare(b.period) || a.payGroupName.localeCompare(b.payGroupName)
	);
	return yield* evaluateTargets(read, targets);
});

/** Builds the overtime sheets for the selected payroll runs, following each run's pay group attendance cutoff. */
export const overtimeReportForRuns = Effect.fn('payroll.overtimeReportForRuns')(function* (
	read: AnyReader,
	ids: readonly Id<'payroll_run'>[]
) {
	const { payroll_run: runs } = yield* everyRow(read, {
		payroll_run: {
			where: { id: { in: [...ids] } },
			fields: ['entity_id', 'pay_group_id', 'period', 'salary_coverage', 'pay_date'],
			limit: 1000,
			pay_group_id: { fields: ['name', 'payment_schedule'] }
		}
	});
	if (runs.length !== new Set(ids).size)
		return yield* Effect.fail(
			new Error(
				'Some selected payroll runs could not be read; the overtime report was not exported.'
			)
		);

	const targets: ReportTarget[] = runs
		.toSorted((a, b) => String(a.period).localeCompare(String(b.period)))
		.map((run) => {
			const schedule = objectValue(run.pay_group_id?.payment_schedule);
			const coverage = objectValue(run.salary_coverage);
			const salary: PayWindow = { from: text(coverage.from), to: text(coverage.to) };
			return {
				entityId: idOf('entity', run.entity_id),
				payGroupId: idOf('pay_group', run.pay_group_id?.id),
				payGroupName: text(run.pay_group_id?.name),
				schedule,
				period: text(run.period),
				salary,
				attendance: attendanceOf(schedule, salary),
				payDate: text(run.pay_date) || salary.to
			};
		});
	return yield* evaluateTargets(read, targets);
});

const downloadSheets = (sheets: readonly OvertimeSheet[]) =>
	Effect.tryPromise({
		try: async () => {
			const first = sheets[0];
			if (first === undefined) return;
			const last = sheets.at(-1);
			const range =
				last === undefined || last.period === first.period
					? first.period
					: `${first.period} to ${last.period}`;
			await downloadWorkbook(
				overtimeWorkbookOf(sheets),
				`Overtime report ${first.company} ${range}`.trim() + '.xlsx'
			);
		},
		catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
	});

/** Exports the company's overtime hours & bandings report for a month (following pay-group attendance cutoff). */
export const exportMonthOvertimeReport = (
	ctx: Pick<PageContext, 'query' | 't'>,
	entityId: Id<'entity'>,
	month: string
) =>
	overtimeReportForMonth(ctx.query, entityId, month).pipe(
		// the report's other failures are plain errors, which a `NoPayDay` is one of to the type checker
		Effect.catchIf(
			(error): error is NoPayDay => error instanceof NoPayDay,
			({ group }) => Effect.fail(new Error(ctx.t('errors.pay_group_no_pay_day', { group })))
		),
		Effect.flatMap(downloadSheets)
	);

/** Exports the overtime hours & bandings report for the selected payroll runs. */
export const exportRunOvertimeReport = (
	ctx: Pick<PageContext, 'query'>,
	ids: readonly Id<'payroll_run'>[]
) => overtimeReportForRuns(ctx.query, ids).pipe(Effect.flatMap(downloadSheets));
