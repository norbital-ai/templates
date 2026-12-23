<script lang="ts">
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	/** Workplace case files of one legal entity: requests, incidents and changes its version lists. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { PlainDate, type Row } from '@norbital-ai/fuselage';
	import { open_record, Table } from '@norbital-ai/ui';
	import EventPage from '../../../lib/ui/events/event_page.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	import { stintNames } from '../../../lib/ui/person/stint_names.svelte.js';
	import { listedKindNames } from '../../../lib/ui/format/listed_kind_names.svelte.js';
	import { pageLaws } from '../../../lib/ui/law.svelte.js';
	import { parseCaseSheet } from '../../../data/model/entry/service/entry_workbook.js';
	import {
		employmentQuery,
		entryImport,
		windowOf
	} from '../../../lib/ui/workbook/entry_import.svelte.js';
	let { ctx }: { ctx: PageContext } = $props();

	const scope = companyScope(ctx);
	const laws = pageLaws(ctx, () => scope.entities.map((row) => row.settings_code));
	const stints = stintNames(ctx, () => scope.id);
	const t = ctx.t;
	const caseName = listedKindNames(ctx, 'case_kinds', () =>
		scope.entities.map((row) => row.settings_code)
	);

	const importCases = entryImport(ctx, scope, laws, {
		action: 'workplace_case_catalog_entry.create',
		label: () => t('app.cases.title'),
		load: (companyId) => ctx.query({ employment: employmentQuery(companyId) }),
		held: (window) =>
			ctx.query({
				workplace_case_catalog_entry: {
					where: {
						employment_id: { in: window.stints },
						opened_on: { gte: window.from, lte: window.to }
					},
					fields: ['entity_id', 'employment_id', 'kind', 'opened_on'],
					limit: 10000
				}
			}),
		build: (grids, party, held) => {
			const parsed = parseCaseSheet(grids, {
				...party,
				entities: scope.entities,
				existing: held?.workplace_case_catalog_entry.rows ?? []
			});
			return {
				warnings: parsed.warnings,
				window: windowOf(
					parsed.rows.map((row) => ({ employment_id: row.employment_id, days: [row.opened_on] }))
				),
				rows: parsed.rows.map(({ opened_on, scheduled_on, closed_on, ...row }) => ({
					...row,
					opened_on: PlainDate.unsafe(opened_on),
					...(scheduled_on == null ? {} : { scheduled_on: PlainDate.unsafe(scheduled_on) }),
					...(closed_on == null ? {} : { closed_on: PlainDate.unsafe(closed_on) })
				}))
			};
		}
	});
</script>

{#snippet who({ value }: { value: unknown })}{stints.of(value)}{/snippet}

{#snippet caseCell({
	value
}: {
	value: Row<'workplace_case_catalog_entry'>['kind'] | undefined;
})}{caseName(value ?? '')}{/snippet}

<EventPage
	{ctx}
	{scope}
	icon="lucide:folder-open"
	title={t('app.cases.title')}
	description={t('app.cases.description')}
>
	{#snippet children(companyId)}
		<Table
			landmark="list"
			{ctx}
			of="workplace_case_catalog_entry"
			key={`workplace_case_catalog_entry-${companyId}`}
			where={{ entity_id: { eq: companyId } }}
			order_by={{ opened_on: 'desc' }}
			toolbar={{
				title: t('app.cases.title'),
				new: canManageHr(ctx)
					? () =>
							open_record('workplace_case_catalog_entry', 'new', {
								values: { entity_id: companyId }
							})
					: false,
				actions: !canManageHr(ctx) ? [] : [importCases(t('import.cases'))]
			}}
			columns={[
				{ field: 'employment_id', cell: who },
				{ field: 'kind', cell: caseCell },
				'opened_on',
				'closed_on'
			]}
		/>
	{/snippet}
</EventPage>
