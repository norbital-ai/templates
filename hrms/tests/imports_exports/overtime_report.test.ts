// The overtime report shows what the payslips paid beside the hours of the run's days: it reads each selected run's saved
// payslips and prices nothing, and reads the days as payroll does.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace, type Caller, type Kit } from '@norbital-ai/fuselage-cli/test';
import type { ReadRequest, ReadRequestBase } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import ExcelJSBrowser from 'exceljs/dist/exceljs.bare.min.js';
import type { Worksheet } from 'exceljs';
import type { Reader } from '../../src/lib/reads.ts';
import { overtimeReportForRuns } from '../../src/data/model/payroll_run/service/exports/overtime_report_download.ts';
import {
	overtimeWorkbookOf,
	type OvertimeSheet
} from '../../src/data/model/payroll_run/service/exports/overtime_report_export.ts';
import type { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import {
	EMPLOYMENT,
	ENTITY,
	PAY_GROUP,
	REST,
	WORK,
	lawWith,
	pack,
	packTerms,
	query,
	uuid,
	workspace
} from '../kit.ts';
import { overtimeKeyed, pay, run, slip } from '../pay_kit.ts';

type Line = PayslipBreakdown['lines'][number];
const line = (over: Partial<Line>): Line => ({
	code: 'OVERTIME',
	label: 'OVERTIME',
	source: 'overtime_catalog',
	subtotal: 'ORDINARY_WAGES',
	party: 'EMPLOYEE',
	direction: 'ADD',
	amount: 0,
	...over
});
const cellsOf = (ws: Worksheet, row: number) =>
	Array.from({ length: ws.columnCount }, (_, index) => ws.getRow(row).getCell(index + 1).value);

const sheet: OvertimeSheet = {
	company: 'Example Holdings',
	currency: 'MYR',
	jurisdiction: 'ZZ',
	period: '2026-10',
	payGroup: 'Monthly',
	attendance: { from: '2026-09-21', to: '2026-10-20' },
	people: [
		{
			code: 'EMP-002',
			name: 'Second Worker',
			department: 'Ops',
			position: 'Tech',
			overtimeHours: 4,
			bankedHours: 1.5,
			lines: [line({ amount: 120.5 })],
			days: [
				{
					date: '2026-10-02',
					dayType: 'WORK',
					holiday: '',
					workedHours: 12,
					overtimeHours: 4,
					bankedHours: 0
				},
				{
					date: '2026-10-05',
					dayType: 'WORK',
					holiday: '',
					workedHours: 8,
					overtimeHours: 0,
					bankedHours: 1.5
				}
			]
		},
		{
			code: 'EMP-001',
			name: 'First Worker',
			department: 'Ops',
			position: 'Lead',
			overtimeHours: 5,
			bankedHours: 0,
			lines: [
				line({ amount: 90 }),
				line({ code: 'REST_DAY_WORK', label: 'REST_DAY_WORK', amount: 150 }),
				// September corrected after it was closed: overtime it still owes, and a premium it takes back
				line({ amount: 30, period: '2026-09' }),
				line({
					code: 'HOLIDAY_WORK',
					label: 'HOLIDAY_WORK',
					amount: 20,
					direction: 'DEDUCT',
					period: '2026-09'
				})
			],
			days: [
				{
					date: '2026-09-25',
					dayType: 'WORK',
					holiday: '',
					workedHours: 11,
					overtimeHours: 3,
					bankedHours: 0
				},
				{
					date: '2026-10-04',
					dayType: 'REST',
					holiday: '',
					workedHours: 2,
					overtimeHours: 2,
					bankedHours: 0
				}
			]
		},
		// a payslip with no overtime line and no such day is not in the report
		{
			code: 'EMP-003',
			name: 'Third Worker',
			department: 'Ops',
			position: 'Tech',
			overtimeHours: 0,
			bankedHours: 0,
			lines: [],
			days: []
		}
	]
};

describe('overtime workbook layout', () => {
	it('writes OT HOURS, a column per overtime item the payslips hold, signed, TOTAL OVERTIME PAY formulas, GRAND TOTAL, Daily details and Line details', async () => {
		const reloaded = new ExcelJSBrowser.Workbook();
		await reloaded.xlsx.load(await overtimeWorkbookOf([sheet]).xlsx.writeBuffer());

		const summary = reloaded.getWorksheet('OCT 2026');
		assert.ok(summary);
		assert.equal(
			summary.getRow(3).getCell(1).value,
			"Attendance cutoff: 2026-09-21 to 2026-10-20 (ZZ). Hours are the roster as it stands today; pay is what the run's payslips hold."
		);
		assert.deepEqual(cellsOf(summary, 5), [
			'EMPLOYEE CODE',
			'NAME',
			'DEPARTMENT',
			'POSITION',
			'OT HOURS',
			'HOLIDAY WORK',
			'OVERTIME',
			'REST DAY WORK',
			'TOTAL OVERTIME PAY',
			'TIME-OFF BANKED (HRS)'
		]);
		// a line for an earlier period adds to its item's column: 90 + 30 of overtime, 20 of holiday work taken back
		assert.deepEqual(cellsOf(summary, 6), [
			'EMP-001',
			'First Worker',
			'Ops',
			'Lead',
			5,
			-20,
			120,
			150,
			{ formula: 'SUM(F6:H6)', result: 250 },
			0
		]);
		assert.deepEqual(cellsOf(summary, 7), [
			'EMP-002',
			'Second Worker',
			'Ops',
			'Tech',
			4,
			0,
			120.5,
			0,
			{ formula: 'SUM(F7:H7)', result: 120.5 },
			1.5
		]);
		assert.equal(summary.getRow(8).getCell(2).value, 'GRAND TOTAL');
		assert.deepEqual(cellsOf(summary, 8).slice(4), [
			{ formula: 'SUM(E6:E7)', result: 9 },
			{ formula: 'SUM(F6:F7)', result: -20 },
			{ formula: 'SUM(G6:G7)', result: 240.5 },
			{ formula: 'SUM(H6:H7)', result: 150 },
			{ formula: 'SUM(I6:I7)', result: 370.5 },
			{ formula: 'SUM(J6:J7)', result: 1.5 }
		]);

		const days = reloaded.getWorksheet('Daily details');
		assert.ok(days);
		assert.deepEqual(
			Array.from({ length: days.rowCount }, (_, index) => cellsOf(days, index + 1)),
			[
				[
					'SHEET',
					'PERIOD',
					'PAY GROUP',
					'ATTENDANCE CUTOFF',
					'EMPLOYEE CODE',
					'NAME',
					'DEPARTMENT',
					'WORK DATE',
					'DAY TYPE',
					'HOLIDAY',
					'WORKED HRS',
					'OVERTIME HRS',
					'TIME-OFF BANKED (HRS)'
				],
				...[
					['EMP-001', 'First Worker', 'Ops', '2026-09-25', 'WORK', '', 11, 3, 0],
					['EMP-001', 'First Worker', 'Ops', '2026-10-04', 'REST', '', 2, 2, 0],
					['EMP-002', 'Second Worker', 'Ops', '2026-10-02', 'WORK', '', 12, 4, 0],
					['EMP-002', 'Second Worker', 'Ops', '2026-10-05', 'WORK', '', 8, 0, 1.5]
				].map((own) => ['OCT 2026', '2026-10', 'Monthly', '2026-09-21 to 2026-10-20', ...own])
			]
		);

		const details = reloaded.getWorksheet('Line details');
		assert.ok(details);
		assert.deepEqual(
			Array.from({ length: details.rowCount }, (_, index) => cellsOf(details, index + 1)),
			[
				[
					'SHEET',
					'PERIOD',
					'PAY GROUP',
					'ATTENDANCE CUTOFF',
					'EMPLOYEE CODE',
					'NAME',
					'DEPARTMENT',
					'LINE PERIOD',
					'CATALOGUE CODE',
					'AMOUNT'
				],
				...[
					['EMP-001', 'First Worker', 'Ops', '2026-10', 'OVERTIME', 90],
					['EMP-001', 'First Worker', 'Ops', '2026-10', 'REST_DAY_WORK', 150],
					['EMP-001', 'First Worker', 'Ops', '2026-09', 'OVERTIME', 30],
					['EMP-001', 'First Worker', 'Ops', '2026-09', 'HOLIDAY_WORK', -20],
					['EMP-002', 'Second Worker', 'Ops', '2026-10', 'OVERTIME', 120.5]
				].map((own) => ['OCT 2026', '2026-10', 'Monthly', '2026-09-21 to 2026-10-20', ...own])
			]
		);
	});

	it('names a sheet by its run: the half of a month, and the pay group where two runs share a period', () => {
		const of = (period: string, payGroup: string): OvertimeSheet => ({
			...sheet,
			period,
			payGroup
		});
		assert.deepEqual(
			overtimeWorkbookOf([
				of('2026-10-1', 'Staff'),
				of('2026-10-2', 'Staff'),
				of('2026-11', 'Staff'),
				of('2026-11', 'Crew')
			]).worksheets.map((ws) => ws.name),
			[
				'OCT 2026 1ST HALF',
				'OCT 2026 2ND HALF',
				'NOV 2026 - Staff',
				'NOV 2026 - Crew',
				'Daily details',
				'Line details'
			]
		);
	});
});

const callerReader =
	(t: Kit, caller: Caller): Reader =>
	<const R extends ReadRequestBase>(request: ReadRequest<R>) =>
		query(t, caller, request).pipe(Effect.catchTag('SchemaError', (error) => Effect.die(error)));

// A pay group whose attendance closes on the 20th: October's run pays 21 September to 20 October.
const NIGHT = uuid(902);
const base = pack(
	'ZX',
	'Asia/Kuala_Lumpur',
	{ ...packTerms(2400), job_title: 'Technician', department: 'Operations' },
	{},
	[
		// two hours beyond a working day
		{ date: '2026-09-21', shift: WORK, hours: 10, overtime: 2 },
		// a day with no overtime keyed until October is closed
		{ date: '2026-09-22', shift: WORK, hours: 8 },
		// a rest day and a public holiday worked
		{ date: '2026-10-04', shift: REST, hours: 10, overtime: 10 },
		{ date: '2026-10-12', shift: WORK, hours: 11, overtime: 3 },
		// past October's cutoff: November's own overtime
		{ date: '2026-10-21', shift: WORK, hours: 13, overtime: 5 }
	],
	[{ date: '2026-10-12', kind: 'PUBLIC_HOLIDAY' }]
);
const [group] = base.pay_group ?? [];
const [dayShift] = base.shift_definition ?? [];
assert.ok(group && dayShift);
const seed = lawWith(
	{
		...base,
		pay_group: [
			{
				...group,
				payment_schedule: {
					frequency: 'MONTHLY',
					business_day: 'PREVIOUS',
					non_working_weekdays: [0, 6],
					short_month: 'LAST_DAY',
					pay_cutoff_day: 21,
					pay_days: [28]
				}
			}
		],
		shift_definition: [
			...(base.shift_definition ?? []),
			// 22:00 to 06:00 in the company's zone, eight hours ahead of UTC
			{
				...dayShift,
				id: NIGHT,
				code: 'NIGHT',
				name: 'NIGHT',
				variant: {
					day_type: 'WORK',
					start_time: '22:00',
					end_time: '06:00',
					ends_next_day: true,
					breaks: []
				}
			}
		],
		roster_entry: [
			...(base.roster_entry ?? []),
			// a night shift worked two hours past its end
			{
				id: uuid(903),
				employment_id: EMPLOYMENT,
				work_date: '2026-10-07',
				shift_definition_id: NIGHT,
				planned_overtime_intervals: [
					{ start: '2026-10-07T22:00:00.000Z', end: '2026-10-08T00:00:00.000Z' }
				],
				actual_worked_intervals: [
					{ start: '2026-10-07T14:00:00.000Z', end: '2026-10-08T00:00:00.000Z' }
				]
			},
			// two and a half hours of overtime banked as time off
			{
				id: uuid(901),
				employment_id: EMPLOYMENT,
				work_date: '2026-10-15',
				shift_definition_id: WORK,
				planned_overtime_intervals: [
					{ start: '2026-10-15T08:00:00.000Z', end: '2026-10-15T10:30:00.000Z' }
				],
				actual_worked_intervals: [
					{ start: '2026-10-15T00:00:00.000Z', end: '2026-10-15T10:30:00.000Z' }
				],
				overtime_as_time_off: true
			}
		]
	},
	{
		leave_catalog: {
			TIME_OFF_IN_LIEU: {
				subtotal: 'PAID_BASIC',
				description: 'Synthetic time-off in lieu for overtime banked as leave.',
				lookup: {
					unit: 'HOUR',
					overtime_as_time_off: true,
					grant_days: 0,
					accrual_basis: 'CALENDAR_YEAR'
				}
			}
		}
	}
);

const overtimeOf = (breakdown: PayslipBreakdown) =>
	breakdown.lines.filter((one) => one.source === 'overtime_catalog');
const day = (date: string, workedHours: number, overtimeHours: number, over = {}) => ({
	date,
	dayType: 'WORK',
	holiday: '',
	workedHours,
	overtimeHours,
	bankedHours: 0,
	...over
});

it.live(
	'reads each run under the hr_controller policy: the pay off its saved payslips, the hours off its days as they stand, and what a closed month still owes under that month',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const read = callerReader(t, yield* t.as(t.member(['hr_controller'])));
			const october = yield* pay(t, '2026-10', PAY_GROUP);
			const paid = overtimeOf((yield* slip(t, '2026-10')).breakdown);
			assert.ok(new Set(paid.map((one) => one.code)).size > 1, 'October pays several items');
			const worked = [
				day('2026-09-21', 10, 2),
				day('2026-10-04', 10, 10, { dayType: 'REST' }),
				// the night shift's hours are its starting day's
				day('2026-10-07', 10, 2),
				day('2026-10-12', 11, 3, { holiday: 'PUBLIC_HOLIDAY' }),
				day('2026-10-15', 8, 0, { bankedHours: 2.5 })
			];
			const closed = {
				company: 'Entity',
				currency: 'MYR',
				jurisdiction: 'ZX',
				period: '2026-10',
				payGroup: 'Monthly',
				attendance: { from: '2026-09-21', to: '2026-10-20' },
				people: [
					{
						code: 'W1',
						name: 'Worker',
						department: 'Operations',
						position: 'Technician',
						overtimeHours: 17,
						bankedHours: 2.5,
						days: worked,
						lines: paid
					}
				]
			};
			assert.deepEqual(yield* overtimeReportForRuns(read, [october.id]), [closed]);

			// overtime found after October is closed is keyed on its own day: November's payslip carries it
			yield* overtimeKeyed(t, '2026-09-22');
			const november = yield* run(t, '2026-11', PAY_GROUP);
			const next = overtimeOf((yield* slip(t, '2026-11')).breakdown);
			const carried = next.filter((one) => one.period === '2026-10');
			assert.equal(carried.length, 1, 'November carries the overtime October still owes');
			assert.ok(next.length > carried.length, 'November has overtime of its own');

			const [person] = closed.people;
			assert.deepEqual(yield* overtimeReportForRuns(read, [november.id, october.id]), [
				// October's hours follow its roster; its pay is still what its payslip paid
				{
					...closed,
					people: [
						{
							...person,
							overtimeHours: 19,
							days: [worked[0], day('2026-09-22', 10, 2), ...worked.slice(1)]
						}
					]
				},
				{
					...closed,
					period: '2026-11',
					attendance: { from: '2026-10-21', to: '2026-11-20' },
					people: [
						{
							...person,
							overtimeHours: 5,
							bankedHours: 0,
							days: [day('2026-10-21', 13, 5)],
							lines: next
						}
					]
				}
			]);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-10-28T02:00:00.000Z' })))
);

it.live('someone moved to another pay group is shown with the days their payslip attended', () => {
	const NEXT = uuid(904);
	const moving = {
		...seed,
		// its attendance is the calendar month: October's last days are left to it
		pay_group: [...seed.pay_group, { ...group, id: NEXT, name: 'Calendar' }],
		contract_terms: [
			...(base.contract_terms ?? []),
			{
				id: uuid(905),
				employment_id: EMPLOYMENT,
				effective_from: '2026-11-01',
				pay_group_id: NEXT
			}
		]
	};
	return Effect.gen(function* () {
		const t = yield* TestWorkspace;
		const read = callerReader(t, yield* t.as(t.member(['hr_controller'])));
		yield* pay(t, '2026-10', PAY_GROUP);
		const november = yield* run(t, '2026-11', NEXT);
		const [sheet] = yield* overtimeReportForRuns(read, [november.id]);
		assert.deepEqual(sheet?.attendance, { from: '2026-11-01', to: '2026-11-30' });
		const [person] = sheet.people;
		assert.deepEqual(person?.days, [day('2026-10-21', 13, 5)]);
		assert.ok(person.overtimeHours > 0 && person.lines.length > 0, JSON.stringify(person));
	}).pipe(Effect.provide(workspace({ seed: moving, now: '2026-10-28T02:00:00.000Z' })));
});
