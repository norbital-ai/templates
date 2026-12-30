<script lang="ts">
	import type { AppPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import { SegmentedControl, Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: AppPageContext<'operations', 'logs'> } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);

	const KINDS = ['inspection', 'maintenance', 'fuel', 'incident'] as const;
	let kind = $state<(typeof KINDS)[number] | 'all'>('all');
	const kindOptions = $derived([
		{ value: 'all' as const, label: t('logs.filter_all') },
		...KINDS.map((value) => ({ value, label: t(`models.vehicle_logs.fields.kind.${value}`) }))
	]);
</script>

{#snippet kindFilter()}
	<SegmentedControl
		label={t('logs.filter_label')}
		options={kindOptions}
		value={kind}
		on_change={(next) => (kind = next)}
	/>
{/snippet}

<AppShell
	icon="lucide:clipboard-list"
	title={t('app.operations.page_logs')}
	description={t('app.operations.logs_description')}
>
	<Table
		{ctx}
		landmark="logs"
		of="vehicle_logs"
		key="fleet-logs"
		{...kind === 'all' ? {} : { where: { kind: { eq: kind } } }}
		order_by={{ occurred_at: 'desc' }}
		toolbar={{ title: false, controls: kindFilter }}
		columns={[
			'log_number',
			'occurred_at',
			'kind',
			'vehicle_id',
			'driver_id',
			'status',
			'odometer_km',
			'cost',
			'details',
			'summary'
		]}
	/>
</AppShell>
