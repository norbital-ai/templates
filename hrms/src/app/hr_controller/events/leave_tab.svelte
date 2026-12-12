<script lang="ts">
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Table, Sheet } from '@norbital-ai/ui';
	import {
		LEAVE_APART,
		LEAVE_SPAN,
		leaveDates,
		leaveDatesOf
	} from '../../../lib/ui/leave_dates.js';
	import { CODE_KIND } from '../../../lib/ui/format/code_kind.js';
	import LeaveEntryForm from '../../../lib/ui/person/leave_entry_form.svelte';
	import type { CompanyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	import type { stintNames } from '../../../lib/ui/person/stint_names.svelte.js';
	import type { pageLaws } from '../../../lib/ui/law.svelte.js';
	import { parseLeaveSheet } from '../../../data/model/entry/service/entry_workbook.js';
	import {
		employmentQuery,
		entryImport,
		windowOf
	} from '../../../lib/ui/workbook/entry_import.svelte.js';

	let {
		ctx,
		scope,
		stints,
		laws,
		companyId
	}: {
		ctx: PageContext;
		scope: CompanyScope;
		stints: ReturnType<typeof stintNames>;
		laws: ReturnType<typeof pageLaws>;
		companyId: Id<'entity'>;
	} = $props();
	let creating = $state(false);

	const apart = $derived(
		ctx.query({
			leave_catalog_entry: {
				where: { entity_id: { eq: companyId }, ...LEAVE_APART },
				...LEAVE_SPAN
			}
		})
	);
	const datesApart = $derived(
		apart.current === undefined ? null : leaveDatesOf(ctx, apart.current.leave_catalog_entry.rows)
	);

	const importLeave = entryImport(ctx, scope, laws, {
		action: 'leave_catalog_entry.create',
		label: () => ctx.t('app.leave.title'),
		load: (id) => ctx.query({ employment: employmentQuery(id) }),
		held: (window) => {
			const days = { gte: window.from, lte: window.to };
			return ctx.query({
				leave_catalog_entry: {
					where: {
						employment_id: { in: window.stints },
						leave_catalog_entry_day: { some: { incurred_on: days } }
					},
					fields: ['employment_id', 'catalog_code'],
					limit: 10000,
					leave_catalog_entry_day: {
						where: { incurred_on: days },
						fields: ['incurred_on', 'part'],
						limit: 10000
					}
				}
			});
		},
		build: (grids, party, held) => {
			const parsed = parseLeaveSheet(grids, {
				...party,
				existing: (held?.leave_catalog_entry.rows ?? []).map((row) => ({
					employment_id: row.employment_id,
					catalog_code: row.catalog_code,
					days: (row.leave_catalog_entry_day ?? []).map((child) => ({
						date: String(child.incurred_on),
						part: child.part
					}))
				}))
			});
			return {
				warnings: parsed.warnings,
				window: windowOf(
					parsed.rows.map((row) => ({
						employment_id: row.employment_id,
						days: row.days.map((day) => day.date)
					}))
				),
				rows: parsed.rows.map((row) => ({
					entity_id: row.entity_id,
					employment_id: row.employment_id,
					catalog_code: row.catalog_code,
					leave_catalog_entry_day: row.days.map((day) => ({
						incurred_on: PlainDate.unsafe(day.date),
						part: day.part
					}))
				}))
			};
		}
	});
</script>

{#snippet who({ value }: { value: unknown })}{stints.of(value)}{/snippet}

{#snippet dates({
	row,
	value
}: {
	row: { readonly id: string };
	value: readonly { readonly [field: string]: unknown }[] | undefined;
})}{#if datesApart !== null}{datesApart.get(row.id) ?? leaveDates(ctx, value ?? [])}{/if}{/snippet}

<Table
	landmark="list"
	{ctx}
	of="leave_catalog_entry"
	key="leave-requests"
	where={{ entity_id: { eq: companyId } }}
	order_by={{ created_at: 'desc' }}
	toolbar={{
		new: canManageHr(ctx) ? () => (creating = true) : false,
		title: ctx.t('v2.leave_requests'),
		description: ctx.t('v2.leave_help'),
		actions: !canManageHr(ctx) ? [] : [importLeave(ctx.t('import.leave'))]
	}}
	columns={[
		{ field: 'employment_id', cell: who },
		{ field: 'catalog_code', kind: CODE_KIND },
		{ field: 'leave_catalog_entry_day', label: ctx.t('leave.dates'), cell: dates }
	]}
/>
{#if creating}
	<Sheet
		open
		on_open_change={(open) => !open && (creating = false)}
		title={ctx.t('v2.leave_requests')}
	>
		<LeaveEntryForm {ctx} entityId={companyId} onDone={() => (creating = false)} />
	</Sheet>
{/if}
