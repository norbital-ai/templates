<script lang="ts">
	/** Workplace case files of one legal entity: requests, incidents and changes its version lists. */
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import type { Row } from '@norbital-ai/fuselage';
	import { Table } from '@norbital-ai/ui';
	import EventPage from '../../../lib/ui/events/event_page.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	import { stintNames } from '../../../lib/ui/person/stint_names.svelte.js';
	import { listedKindNames } from '../../../lib/ui/format/listed_kind_names.svelte.js';
	let { ctx }: { ctx: AppPageContext<'hr_controller/events', 'cases'> } = $props();
	const canCreate = $derived(ctx.with({ create: ['workplace_case_catalog_entry'] }) !== null);

	const scope = companyScope(ctx);
	const stints = stintNames(ctx, () => scope.id);
	const t = ctx.t;
	const caseName = listedKindNames(ctx, 'case_kinds', () =>
		scope.entities.map((row) => row.settings_code)
	);
</script>

{#snippet who({ value }: { value: unknown })}{stints.of(value)}{/snippet}

{#snippet caseCell({
	value
}: {
	value: Row<'workplace_case_catalog_entry'>['catalog_code'] | undefined;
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
			where={{ employment_id: { is: { entity_id: { eq: companyId } } } }}
			order_by={{ opened_on: 'desc' }}
			toolbar={{
				title: t('app.cases.title'),
				new: canCreate ? () => ctx.open('workplace_case_catalog_entry', 'new') : false,
				context: { entity_id: companyId }
			}}
			columns={[
				{ field: 'employment_id', cell: who },
				{ field: 'catalog_code', cell: caseCell },
				'opened_on',
				'closed_on'
			]}
		/>
	{/snippet}
</EventPage>
