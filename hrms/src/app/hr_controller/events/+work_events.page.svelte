<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import EventPage from '../../../lib/ui/events/event_page.svelte';
	import { CODE_KIND } from '../../../lib/ui/format/code_kind.js';
	import { stintNames } from '../../../lib/ui/person/stint_names.svelte.js';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	let { ctx }: { ctx: AppPageContext<'hr_controller/events', 'work_events'> } = $props();
	const scope = companyScope(ctx);
	const stints = stintNames(ctx, () => scope.id);
	const canCreate = $derived(ctx.with({ create: ['work_event'] }) !== null);
</script>

{#snippet who({ value }: { value: unknown })}{stints.of(value)}{/snippet}

<EventPage
	{ctx}
	{scope}
	title={ctx.t('app.work_events.title')}
	description={ctx.t('app.work_events.description')}
	icon="lucide:cloud-sun"
>
	{#snippet children(companyId)}
		<Table
			landmark="list"
			{ctx}
			of="work_event"
			key={`work_events-${companyId}`}
			where={{ entity_id: { eq: companyId } }}
			order_by={{ from: 'desc' }}
			toolbar={{
				new: canCreate
					? () => ctx.open('work_event', 'new', { values: { entity_id: companyId } })
					: false,
				title: ctx.t('app.work_events.records')
			}}
			columns={[
				{ field: 'catalog_code', kind: CODE_KIND },
				{ field: 'employment_id', cell: who },
				'from',
				'to',
				'location',
				'description'
			]}
		/>
	{/snippet}
</EventPage>
