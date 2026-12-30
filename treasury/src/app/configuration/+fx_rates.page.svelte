<script lang="ts">
	/**
	 * The exchange rates: the official daily ones, synced from MAS once a connection is set (Sync now in the actions
	 * menu), and the ones Treasury enters for a day or currency the feed does not publish.
	 */
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: AppPageContext<'configuration', 'fx_rates'> } = $props();
	const t = ctx.t;
	const enterCtx = $derived(ctx.for('treasury'));
</script>

<AppShell
	icon="lucide:arrow-left-right"
	title={t('app.month_end.fx')}
	description={t('app.configuration.fx_description')}
>
	<Table
		{ctx}
		landmark="rates"
		of="fx_rate"
		order_by={{ rate_date: 'desc' }}
		columns={['currency', 'rate_date', 'usd_per_unit', 'preliminary']}
		toolbar={{
			title: false,
			new: false,
			...(enterCtx !== null
				? {
						actions: [
							{
								icon: 'lucide:plus',
								name: t('app.fx_rates.manual_entry'),
								run: () => enterCtx.open('fx_rate', 'new')
							}
						]
					}
				: {})
		}}
	/>
</AppShell>
