<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import Quantity from '../../lib/ui/quantity.svelte';
	import { displayUnit } from '../../service/quantities/+service.js';

	let { ctx }: { ctx: AppPageContext<'trade_configuration', 'selling_limits'> } = $props();
</script>

{#snippet quantityCell({ value }: { value: string | null | undefined })}
	<Quantity {ctx} {value} unit={displayUnit('t', ctx.locale)} />
{/snippet}
<AppShell
	description={ctx.t('settings.selling_limits.description')}
	icon="lucide:gauge"
	title={ctx.t('section.selling_limits')}
	variant="page"
>
	<Table
		{ctx}
		of="selling_limits"
		columns={[
			'team',
			{
				field: 'daily_quantity',
				label: ctx.t('models.selling_limits.fields.daily_quantity'),
				cell: quantityCell
			}
		]}
		toolbar={{ title: false, description: ctx.t('component.selling_limits_hint') }}
	/>
</AppShell>
