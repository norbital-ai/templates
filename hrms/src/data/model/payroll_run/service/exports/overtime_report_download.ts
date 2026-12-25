import { Clock, Effect, Schema } from 'effect';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { inForce } from '../../../../../lib/dated.js';
import { dayIn, jsonObject } from '../../../../../lib/foundation.js';
import { everyRow, idsOf, objectValue, type AnyReader } from '../../../../../lib/reads.js';
import { termsChange } from '../../../employee_profile/service/person.js';
import { employerOn } from '../../../entity/service/company.js';
import { attended, contractsPaid, stretchOf } from '../../../roster_entry/service/attendance.js';
import { attendanceOf, type PayWindow } from '../pay_cycle.js';
import { PayslipBreakdown } from '../payslip_breakdown.js';
import { withStints } from '../run_loader.js';
import {
	hoursOf,
	overtimeWorkbookOf,
	type OvertimePerson,
	type OvertimeSheet
} from './overtime_report_export.js';
import { downloadWorkbook } from './xlsx_sheet.js';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The selected runs' overtime, a sheet a run. The pay is what each saved payslip holds: its overtime lines, under its
 * stint as it stood at the period's end. Nothing is priced again. The hours are the days the payslip attended, as
 * payroll reads a day (`attended`), on the records as they stand now.
 *
 * A run's own loaders are not called: they take a server read, read everything a calculation needs of a person (every
 * closed payslip, the ledger, every entry), and what turns that into a month's days is inside the calculation that
 * prices it. This reads what `attended` needs to tell a day's hours and no more: an absence has none, so no leave.
 */
export const overtimeReportForRuns = Effect.fn('payroll.overtimeReportForRuns')(function* (
	read: AnyReader,
	ids: readonly Id<'payroll_run'>[]
) {
	const {
		payroll_run: runs,
		payslip: slips,
		jurisdiction: laws
	} = yield* everyRow(read, {
		payroll_run: {
			where: { id: { in: [...ids] } },
			fields: ['period', 'entity_id', 'pay_group_id', 'salary_coverage'],
			limit: 1000,
			entity_id: { fields: ['name', 'settings_code'] },
			pay_group_id: { fields: ['name', 'payment_schedule'] }
		},
		payslip: {
			where: { payroll_run_id: { in: [...ids] } },
			fields: ['payroll_run_id', 'employee_id', 'employment_id', 'breakdown'],
			limit: 100,
			employment_id: {
				fields: ['employee_number', 'employee_id'],
				employee_id: { fields: ['name'] },
				terms: { fields: ['effective_from', 'clears', 'job_title', 'department'] }
			}
		},
		jurisdiction: { fields: ['code', 'currency'], limit: 1000 }
	});
	if (runs.length !== new Set(ids).size)
		return yield* Effect.fail(
			new Error(
				'Some selected payroll runs could not be read; the overtime report was not exported.'
			)
		);
	const paid = yield* Effect.forEach(slips, (slip) => {
		const breakdown = Schema.decodeUnknownOption(PayslipBreakdown)(slip.breakdown);
		return slip.employment_id == null || breakdown._tag === 'None'
			? Effect.fail(
					new Error(
						'A payslip is missing its employment or saved breakdown; the overtime report was not exported.'
					)
				)
			: Effect.succeed({ slip, stint: slip.employment_id, breakdown: breakdown.value });
	});
	const months = runs
		.toSorted((a, b) => String(a.period).localeCompare(String(b.period)))
		.map((run) => {
			const schedule = objectValue(run.pay_group_id?.payment_schedule);
			const coverage = objectValue(run.salary_coverage);
			const salary: PayWindow = { from: text(coverage.from), to: text(coverage.to) };
			return { run, schedule, salary, attendance: attendanceOf(schedule, salary) };
		});

	const windows = months.flatMap(({ attendance, salary }) => [attendance, salary]);
	const dates = [
		...windows.flatMap(({ from, to }) => [from, to]),
		...paid.flatMap(({ breakdown }) => Object.values(breakdown.attended_from ?? {}))
	].toSorted();
	const days = { gte: PlainDate.unsafe(dates[0] ?? ''), lte: PlainDate.unsafe(dates.at(-1) ?? '') };
	const entities = runs.flatMap((run) => run.entity_id?.id ?? []);
	const employees = slips.map((slip) => slip.employee_id);
	const companies = { in: idsOf('entity', entities) };
	const who = { in: idsOf('employee_profile', employees) };
	const theirs = { employment_id: { is: { employee_id: who } } };
	const records = withStints(
		yield* everyRow(read, {
			entity: { where: { id: companies }, limit: 1000 },
			entity_change: { where: { entity_id: companies }, limit: 10000 },
			shift_definition: { where: { entity_id: companies }, limit: 10000 },
			shift_pattern: { where: { entity_id: companies }, limit: 10000 },
			holiday: {
				where: { entity_id: companies, or: [{ date: days }, { replaces: days }] },
				limit: 10000
			},
			employment: { where: { employee_id: who }, limit: 10000 },
			contract_terms: { where: theirs, limit: 10000 },
			employee_profile: {
				where: { id: who },
				fields: ['id'],
				limit: 10000,
				employment: {
					fields: ['id', 'employee_id', 'effective_range', 'entity_id', 'service_started_on'],
					limit: 10000,
					entity_id: { fields: ['settings_code'] }
				}
			},
			// a run reads what is approved
			roster_entry: {
				as_of: 'approved',
				where: { ...theirs, work_date: days },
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
			}
		})
	);

	const lawOf = new Map(laws.map((row) => [row.code, row]));
	const byRun = Map.groupBy(paid, ({ slip }) => slip.payroll_run_id);
	const sheets: OvertimeSheet[] = [];
	for (const { run, schedule, salary, attendance } of months) {
		const company = String(run.entity_id?.id);
		const entity = (records.entity ?? []).find((row) => String(row.id) === company) ?? {};
		const group = String(run.pay_group_id?.id);
		const law = lawOf.get(run.entity_id?.settings_code ?? '');
		// the stints the run reads: those that name its pay group on some day
		const named = new Set(
			(records.employment ?? []).flatMap((row) =>
				String(row.pay_group_id) === group ? [String(row.id)] : []
			)
		);
		const employment = (records.employment ?? []).filter((row) => named.has(String(row.id)));
		const own = byRun.get(run.id) ?? [];
		const startOf = new Map(
			own.flatMap(({ breakdown }) => Object.entries(breakdown.attended_from ?? {}))
		);
		const { answeringBy, workDays, holidayNamesByEmployee } = attended(
			{
				...records,
				employment,
				holiday: (records.holiday ?? []).filter((row) => String(row.entity_id) === company)
			},
			contractsPaid(employment, salary, group),
			{
				from: (stint) => startOf.get(stint) ?? attendance.from,
				to: attendance.to,
				closes: salary.to,
				// the company as it stands on the salary period's last day, on the run's pay group's schedule
				employer: {
					...employerOn(
						entity,
						(records.entity_change ?? []).filter((row) => String(row.entity_id) === company),
						salary.to
					),
					payment_schedule: schedule
				},
				zone: text(entity.time_zone),
				today: dayIn(yield* Clock.currentTimeMillis, text(entity.time_zone))
			}
		);
		const people: OvertimePerson[] = [];
		for (const { slip, stint, breakdown } of own) {
			const agreed = inForce(
				stint.terms.map((row) => termsChange(jsonObject(row))),
				salary.to
			).state;
			const person = String(slip.employee_id);
			people.push({
				code: text(stint.employee_number),
				name: text(stint.employee_id?.name),
				department: text(agreed.department),
				position: text(agreed.job_title),
				...hoursOf(
					(answeringBy.get(person) ?? []).flatMap((row) => workDays.get(stretchOf(row)) ?? []),
					holidayNamesByEmployee.get(person) ?? new Map()
				),
				// the payslip says which of its lines are overtime: those the overtime catalogue posted
				lines: breakdown.lines.filter((line) => line.source === 'overtime_catalog')
			});
		}
		sheets.push({
			company: text(run.entity_id?.name),
			currency: text(law?.currency),
			jurisdiction: text(run.entity_id?.settings_code),
			period: text(run.period),
			payGroup: text(run.pay_group_id?.name),
			attendance,
			people
		});
	}
	return sheets;
});

/** Reads the selected runs' payslips and days and downloads their overtime report: one workbook, a sheet each. */
export const exportRunOvertimeReport = (
	ctx: Pick<PageContext, 'query'>,
	ids: readonly Id<'payroll_run'>[]
) =>
	overtimeReportForRuns(ctx.query, ids).pipe(
		Effect.flatMap((sheets) =>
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
			})
		)
	);
