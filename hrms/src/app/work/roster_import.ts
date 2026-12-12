import { Effect } from 'effect';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import ExcelJSBrowser from 'exceljs/dist/exceljs.bare.min.js';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { monthEndOf } from '../../lib/foundation.js';
import { downloadWorkbook } from '../../data/model/payroll_run/service/exports/xlsx_sheet.js';
import {
	planRosterUpload,
	rosterMonth,
	rosterSheets,
	type RosterDay,
	type RosterEmployee,
	type RosterShift,
	type RosterStored
} from '../../data/model/roster_entry/service/roster_workbook.js';
import {
	WorkbookImportError,
	runWorkbookImportSteps,
	workbookImportError
} from '../../lib/ui/workbook/workbook_import.js';

/**
 * Reads one roster workbook for the scoped entity and writes what it changes as one atomic import: a refusal lists every
 * row the server refuses and writes nothing.
 */
export const runRosterImport = (
	ctx: Pick<PageContext, 't' | 'act' | 'query'>,
	options: {
		readonly entity_id: Id<'entity'>;
		readonly entity_name: string;
		readonly settings_code: string;
		readonly scheduleMode?: boolean;
	}
) =>
	runWorkbookImportSteps(ctx, {
		recordLabel: ctx.t('models.roster_entry.label').toLowerCase(),
		buildPayload: (grids) =>
			Effect.gen(function* () {
				const month = yield* Effect.try({
					try: () => rosterMonth(grids),
					catch: workbookImportError
				});
				const day = `${month}-01`;
				const scheduleMode = options.scheduleMode === true;
				const scope = yield* ctx.query({
					employment: {
						...(scheduleMode ? { output: 'schedule' as const } : {}),
						where: { entity_id: { eq: options.entity_id } },
						fields: ['employee_number', 'entity_id', 'effective_range'],
						limit: 10000
					},
					shift_definition: {
						...(scheduleMode ? { output: 'kiosk' as const } : {}),
						where: { entity_id: { eq: options.entity_id } },
						fields: ['code', 'entity_id', 'effective_range', 'variant'],
						limit: 10000
					},
					entity: {
						...(scheduleMode ? { output: 'self_service' as const } : {}),
						where: { id: { eq: options.entity_id } },
						fields: ['time_zone'],
						limit: 1
					},
					jurisdiction: {
						...(scheduleMode ? { output: 'kiosk' as const } : {}),
						where: { code: { eq: options.settings_code } },
						fields: ['timezone'],
						limit: 1
					}
				});
				const zone = scope.entity.rows[0]?.time_zone ?? scope.jurisdiction.rows[0]?.timezone;
				if (zone == null)
					return yield* Effect.fail(
						workbookImportError(
							"Neither the company nor its jurisdiction gives the month's time zone."
						)
					);
				const entries =
					scope.employment.rows.length === 0
						? []
						: (yield* ctx.query({
								roster_entry: {
									...(scheduleMode ? { output: 'schedule' as const } : {}),
									where: {
										employment_id: {
											in: scope.employment.rows.map((row) => row.id)
										},
										work_date: { gte: PlainDate.unsafe(day), lte: monthEndOf(month) }
									},
									fields: [
										'employment_id',
										'work_date',
										'shift_definition_id',
										'planned_overtime_intervals',
										'overtime_as_time_off',
										'actual_worked_intervals',
										...(scheduleMode ? [] : (['consent'] as const))
									],
									limit: 10000
								}
							})).roster_entry.rows;
				const employees: RosterEmployee[] = scope.employment.rows.map((row) => ({
					id: row.id,
					number: row.employee_number,
					entity_id: row.entity_id,
					from: row.effective_range.from,
					to: row.effective_range.to
				}));
				const shifts: RosterShift[] = scope.shift_definition.rows.map((row) => ({
					id: row.id,
					entity_id: row.entity_id,
					code: row.code,
					from: row.effective_range?.from ?? null,
					to: row.effective_range?.to ?? null,
					timed:
						row.variant.start_time != null && row.variant.end_time != null
							? {
									start_time: row.variant.start_time,
									end_time: row.variant.end_time,
									ends_next_day: row.variant.ends_next_day === true
								}
							: null
				}));
				const stored: RosterStored[] = entries.map((entry) => ({
					employment_id: entry.employment_id,
					work_date: entry.work_date,
					shift_definition_id: entry.shift_definition_id,
					planned_overtime_intervals: entry.planned_overtime_intervals ?? null,
					overtime_as_time_off: entry.overtime_as_time_off,
					actual_worked_intervals: (entry.actual_worked_intervals ?? []).flatMap((interval) =>
						interval.end == null ? [] : [{ start: interval.start, end: interval.end }]
					),
					consent: 'consent' in entry ? (entry.consent ?? null) : null
				}));
				return yield* Effect.try({
					try: () =>
						planRosterUpload(grids, {
							entity_name: options.entity_name,
							zone,
							employees,
							shifts,
							entries: stored
						}),
					catch: workbookImportError
				});
			}).pipe(Effect.mapError(workbookImportError)),
		submit: (plan) => {
			const rows =
				options.scheduleMode === true
					? plan.rows.map(
							({ actual_worked_intervals: _drop, consent: _restricted, ...rest }) => rest
						)
					: plan.rows;
			// the server judges the whole file through the write itself, then writes all of it or nothing (or holds it for approval)
			return ctx.act({ 'roster_entry.import': { rows, on_conflict: 'update' } }).pipe(
				Effect.map((outcome) => ({
					imported: rows.length,
					// held for approval, every day the file writes waits for it, and none applies until approved
					...(outcome.kind === 'pending_approval' ? { held: plan.days } : {}),
					overwritten: plan.overwritten,
					warnings: plan.warnings
				})),
				Effect.catchTag('ActRefused', (refused) =>
					Effect.fail(
						new WorkbookImportError({
							message: ctx.t('roster.import_refused'),
							detail: refused.message.split('\n')
						})
					)
				),
				Effect.catchTag('ActUnknown', () =>
					Effect.fail(
						new WorkbookImportError({ message: ctx.t('roster.import_interrupted'), detail: [] })
					)
				)
			);
		}
	});

/** The month as its two sheets: what the board shows, ready to fill in and import. */
export const downloadRosterWorkbook = async (
	month: string,
	rows: readonly RosterDay[],
	zone: string
) => {
	const workbook = new ExcelJSBrowser.Workbook();
	for (const [name, cells] of rosterSheets(rows, zone)) {
		const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
		sheet.addRows(cells.map((row) => [...row]));
		sheet.getRow(1).font = { bold: true };
		sheet.columns.forEach((column) => {
			column.width = 18;
			// text, so Excel leaves `08:30` and `2026-06-03` exactly as they are written
			column.numFmt = '@';
		});
	}
	await downloadWorkbook(workbook, `roster-${month}.xlsx`);
};
