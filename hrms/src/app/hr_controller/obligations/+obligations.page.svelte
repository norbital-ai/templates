<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import EventPage from '../../../lib/ui/events/event_page.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	let { ctx }: { ctx: AppPageContext<'hr_controller/obligations', 'obligations'> } = $props();
	const scope = companyScope(ctx);
	const canCreate = $derived(ctx.with({ create: ['obligation'] }) !== null);
</script>

<EventPage
	{ctx}
	{scope}
	title={ctx.t('app.obligations.title')}
	description={ctx.t('app.obligations.description')}
	icon="lucide:clipboard-check"
>
	{#snippet children(companyId)}
		<Table
			landmark="list"
			{ctx}
			of="obligation"
			key="obligations"
			where={{ entity_id: { eq: companyId } }}
			order_by={{ due_on: 'asc' }}
			initial_filter={{ state: { eq: 'OPEN' } }}
			toolbar={{
				new: canCreate
					? () => ctx.open('obligation', 'new', { values: { entity_id: companyId } })
					: false,
				title: ctx.t('app.obligations.title')
			}}
			columns={['title', 'employee_id', 'due_on', 'state']}
		/>
	{/snippet}
</EventPage>
