<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: AppPageContext<'configuration', 'drivers'> } = $props();
</script>

<AppShell
	icon="lucide:user-round"
	title={ctx.t('app.configuration.page_drivers')}
	description={ctx.t('app.configuration.drivers_description')}
>
	<Table
		{ctx}
		landmark="drivers"
		of="drivers"
		order_by={{ employee_code: 'asc' }}
		toolbar={{ title: false }}
		columns={[
			'employee_code',
			'full_name',
			'license_number',
			'license_class',
			'license_expiry',
			'phone',
			'status'
		]}
	/>
</AppShell>
