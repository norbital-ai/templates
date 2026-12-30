<script lang="ts">
	/** The legal entities this workspace operates. A company's holidays are imported on its own Holidays tab. */
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';
	let { ctx }: { ctx: AppPageContext<'hr_controller/entities', 'entities'> } = $props();
</script>

<AppShell
	icon="lucide:building-2"
	title={ctx.t('app.hr_controller.entities_title')}
	description={ctx.t('app.hr_controller.entities_description')}
>
	<Table
		landmark="list"
		{ctx}
		of="entity"
		key="entity"
		toolbar={{ title: ctx.t('app.hr_controller.entities_title') }}
		order_by={{ name: 'asc' }}
		columns={['name', 'settings_code', 'confidential']}
	/>
</AppShell>
