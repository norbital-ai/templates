<script lang="ts">
	/** One report per day, written by the agent; open a row for the full report. Readers subscribe themselves here. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Table, use_act } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: PageContext } = $props();

	const mayManage = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) || ctx.policies.includes('portfolio_manage')
	);
	/** The reader's own subscription row, if any: the one button's state. */
	const mine = ctx.query({
		report_subscription: { where: { user: { eq: { var: 'actor.id' } } }, limit: 1 }
	});
	const subscription = $derived(mine.current?.report_subscription.rows[0] ?? null);
	/** The query is live: the button follows the row once the write commits. */
	const save = use_act(ctx);
	const toggle = () =>
		subscription === null
			? save.run(ctx.act({ 'report_subscription.create': [{}] }))
			: save.run(ctx.act({ 'report_subscription.delete': [{ target: subscription }] }));
</script>

{#snippet subscribe()}
	{#if mine.error}
		<span role="alert" class="text-xs text-destructive">{mine.error.message}</span>
	{:else if mine.current}
		<Button
			variant="outline"
			disabled={save.pending}
			onclick={toggle}
			{@attach ctx.ui.landmarks?.anchor('subscribe')}
		>
			{ctx.t(subscription === null ? 'component.subscribe' : 'component.unsubscribe')}
		</Button>
	{/if}
{/snippet}

<AppShell
	title={ctx.t('component.reports.title')}
	description={ctx.t('component.reports.description')}
	icon="lucide:newspaper"
	actions={subscribe}
>
	<Table
		{ctx}
		landmark="reports"
		of="report"
		order_by={{ for_date: 'desc' }}
		columns={['for_date', 'headline', 'net_assets', 'day_change', 'market_view']}
		toolbar={{
			title: false,
			new: false,
			...(mayManage
				? {
						actions: [
							{
								icon: 'lucide:sparkles',
								name: ctx.t('component.run_report'),
								description: ctx.t('component.run_report_description'),
								run: () => ctx.run('portfolio_agent', {})
							}
						]
					}
				: {})
		}}
	/>
</AppShell>
