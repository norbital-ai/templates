<script lang="ts">
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	/**
	 * The legal entities this workspace operates, their holiday calendar, and the one-file holiday import:
	 * a workbook with one sheet per entity. Existing days are skipped; imported days land unpublished.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	import { PlainDate, type ActInput } from '@norbital-ai/fuselage';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';
	import {
		parseEntityHolidaySheets,
		skipHeldHolidays
	} from '../../../data/model/entity/service/holiday_workbook.js';
	import {
		runWorkbookImport,
		workbookImportError,
		WorkbookImportError,
		type WorkbookGrids
	} from '../../../lib/ui/workbook/workbook_import.js';
	import { importDataRequest } from '../../../lib/ui/workbook/data_request_import.js';
	let { ctx }: { ctx: PageContext } = $props();

	const unread = (model: string) =>
		new WorkbookImportError({
			message: `Too many ${model} records to check this file against. Nothing was imported.`,
			detail: []
		});

	/** The sheets' holidays less the days their companies hold: read when a file is picked, for its companies and dates. */
	const holidayRows = (grids: WorkbookGrids) =>
		Effect.gen(function* () {
			const { entity } = yield* ctx.query({ entity: { fields: ['name'], limit: 10000 } });
			if (entity.next !== null) return yield* Effect.fail(unread('entity'));
			const parsed = parseEntityHolidaySheets(grids, entity.rows);
			if ('error' in parsed)
				return yield* Effect.fail(
					new WorkbookImportError({ message: parsed.error, detail: parsed.detail ?? [] })
				);
			const none = new WorkbookImportError({ message: ctx.t('import.no_holidays'), detail: [] });
			if (parsed.rows.length === 0) return yield* Effect.fail(none);
			const { holiday } = yield* ctx.query({
				holiday: {
					where: {
						entity_id: { in: [...new Set(parsed.rows.map((row) => row.entity_id))] },
						date: { in: [...new Set(parsed.rows.map((row) => PlainDate.unsafe(row.date)))] }
					},
					fields: ['entity_id', 'date'],
					limit: 10000
				}
			});
			if (holiday.next !== null) return yield* Effect.fail(unread('holiday'));
			const { insert } = skipHeldHolidays(parsed.rows, holiday.rows);
			if (insert.length === 0) return yield* Effect.fail(none);
			return insert.map((row) => ({
				entity_id: row.entity_id,
				date: PlainDate.unsafe(row.date),
				name: row.name,
				kind: row.kind,
				...(row.replaces == null ? {} : { replaces: PlainDate.unsafe(row.replaces) })
			})) satisfies ActInput<'holiday.create'>;
		}).pipe(Effect.mapError(workbookImportError));
</script>

<AppShell
	icon="lucide:building-2"
	title={ctx.t('app.hr_controller.entities_title')}
	description={ctx.t('app.hr_controller.entities_description')}
>
	<Table
		landmark="list"
		{ctx}
		of="entity"
		key="entity"
		toolbar={{
			title: ctx.t('app.hr_controller.entities_title'),
			actions: !canManageHr(ctx)
				? []
				: [
						{
							run: () => importDataRequest(ctx),
							icon: 'lucide:file-up',
							name: ctx.t('data_request.import'),
							description: ctx.t('data_request.import_description')
						},
						{
							run: () =>
								runWorkbookImport(ctx, {
									action: 'holiday.create',
									recordLabel: ctx.t('app.settings.holidays').toLowerCase(),
									buildPayload: holidayRows,
									importedCount: (payload) => payload.length
								}),
							icon: 'lucide:file-spreadsheet',
							name: ctx.t('import.holidays'),
							description: ctx.t('holiday_calendar.import_spreadsheet_description')
						}
					]
		}}
		order_by={{ name: 'asc' }}
		columns={['name', 'settings_code', 'confidential']}
	/>
</AppShell>
