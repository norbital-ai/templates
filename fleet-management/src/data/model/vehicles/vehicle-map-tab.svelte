<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { EmptyState, Map } from '@norbital-ai/ui';

	let {
		ctx,
		record
	}: {
		ctx: ModelPageContext<'vehicles'>;
		record: Exclude<ModelRecordView<'vehicles'>, { mode: 'create' }>['record'];
	} = $props();

	const activeRouteQuery = $derived(
		ctx.query.routes({
			name: 'row',
			where: { vehicle_id: { eq: record.id }, status: { in: ['dispatched', 'en_route'] } },
			order_by: { planned_departure: 'desc' },
			limit: 1
		})
	);

	const overlays = $derived.by(() => {
		const route = activeRouteQuery.current?.rows[0];
		if (route === undefined) return [];
		return [
			{
				lat: route.destination_location.lat,
				lng: route.destination_location.lng,
				text: `${record.registration_no} -> ${route.destination_name}`,
				...(record.last_location !== null ? { from: record.last_location } : {})
			}
		];
	});
</script>

{#if record.last_location === null}
	<EmptyState variant="inset" title={ctx.t('vehicle.no_gps_fix')} />
{:else}
	<Map
		{ctx}
		of="vehicles"
		at="last_location"
		label="registration_no"
		status="status"
		fields={['vehicle_name', 'heading_deg']}
		labels="always"
		{overlays}
		where={{ id: { eq: record.id } }}
		toolbar={{ title: false, new: false }}
	/>
{/if}
