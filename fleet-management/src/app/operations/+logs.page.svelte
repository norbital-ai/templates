<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell, Cluster, Stack } from '@norbital-ai/ui/layout';
	import { Button, Icon, Table } from '@norbital-ai/ui';
	import { create_toggle_group } from '@norbital-ai/ui/behaviors';

	type KindFilter = 'all' | 'inspection' | 'maintenance' | 'fuel' | 'incident';

	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	let activeKind = $state<KindFilter>('all');

	const filterOptions = $derived<
		readonly { readonly value: KindFilter; readonly label: string; readonly icon: string }[]
	>([
		{ value: 'all', label: t('logs.filter_all'), icon: 'lucide:layers' },
		{
			value: 'inspection',
			label: t('models.vehicle_logs.fields.kind.inspection'),
			icon: 'lucide:clipboard-check'
		},
		{
			value: 'maintenance',
			label: t('models.vehicle_logs.fields.kind.maintenance'),
			icon: 'lucide:wrench'
		},
		{ value: 'fuel', label: t('models.vehicle_logs.fields.kind.fuel'), icon: 'lucide:fuel' },
		{
			value: 'incident',
			label: t('models.vehicle_logs.fields.kind.incident'),
			icon: 'lucide:triangle-alert'
		}
	]);

	const filterGroup = create_toggle_group({
		items: () => filterOptions.map((o) => o.value),
		mode: 'single',
		value: () => [activeKind],
		on_change: (values) => {
			const next = values[0];
			if (
				next === 'all' ||
				next === 'inspection' ||
				next === 'maintenance' ||
				next === 'fuel' ||
				next === 'incident'
			) {
				activeKind = next;
			}
		}
	});
</script>

<AppShell
	icon="lucide:clipboard-list"
	title={t('app.operations.page_logs')}
	description={t('app.operations.logs_description')}
>
	<Stack gap="sm" class="h-full">
		<Cluster align="center" gap="xs">
			<div
				class="inline-flex flex-wrap items-center gap-0.5 rounded-control border border-border bg-muted/40 p-0.5"
				{...filterGroup.root_attrs()}
				aria-label={t('logs.filter_label')}
			>
				{#each filterOptions as opt (opt.value)}
					<Button
						{...filterGroup.item_attrs(opt.value)}
						{@attach filterGroup.item(opt.value)}
						variant={activeKind === opt.value ? 'secondary' : 'ghost'}
						class="h-7 px-2.5 text-xs"
					>
						<Icon name={opt.icon} class="size-3.5" />
						{opt.label}
					</Button>
				{/each}
			</div>
		</Cluster>
		<Table
			{ctx}
			of="vehicle_logs"
			key="fleet-logs"
			{...activeKind === 'all' ? {} : { where: { kind: { eq: activeKind } } }}
			order_by={{ occurred_at: 'desc' }}
			toolbar={{ title: false }}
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
	</Stack>
</AppShell>
