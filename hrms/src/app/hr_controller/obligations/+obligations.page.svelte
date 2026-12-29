<script lang="ts">
	import { canManageHr } from '../../../service/hr_access/+service.js';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { open_record, Table } from '@norbital-ai/ui';
	import EventPage from '../../../lib/ui/events/event_page.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	let { ctx }: { ctx: PageContext } = $props();
	const scope = companyScope(ctx);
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
				new: canManageHr(ctx)
					? () => open_record('obligation', 'new', { values: { entity_id: companyId } })
					: false,
				title: ctx.t('app.obligations.title')
			}}
			columns={['title', 'employee_id', 'due_on', 'state']}
		/>
	{/snippet}
</EventPage>
