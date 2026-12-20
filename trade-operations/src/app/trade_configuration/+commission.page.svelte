<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: PageContext } = $props();
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
</script>

<AppShell
	description={ctx.t('settings.commission.description')}
	icon="lucide:percent"
	title={ctx.t('section.commission')}
	variant="page"
>
	<Table
		{ctx}
		of="commission_rules"
		columns={[
			'effective_on',
			'currency',
			'basis_unit',
			'fixed_rate',
			'spread_pct',
			'eligibility_expression',
			'amount_expression',
			'active'
		]}
		toolbar={{
			title: false,
			description: ctx.t('component.commission_rules_hint')
		}}
	/>
</AppShell>
