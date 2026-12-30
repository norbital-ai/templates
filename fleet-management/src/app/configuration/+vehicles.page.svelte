<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: AppPageContext<'configuration', 'vehicles'> } = $props();
</script>

<AppShell
	icon="lucide:truck"
	title={ctx.t('app.configuration.page_vehicles')}
	description={ctx.t('app.configuration.vehicles_description')}
>
	<Table
		{ctx}
		landmark="vehicles"
		of="vehicles"
		order_by={{ registration_no: 'asc' }}
		toolbar={{ title: false }}
		columns={[
			'registration_no',
			'vehicle_name',
			'transponder_id',
			'status',
			'driver_id',
			'current_speed_kmh',
			'odometer_km',
			'next_service_km',
			'fuel_pct',
			'last_ping_at'
		]}
	/>
</AppShell>
