<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, SteadyLabel, Table, format, use_act } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { unlinked } from '../../service/market/+service.ts';

	let { ctx }: { ctx: PageContext } = $props();

	const mayManage = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) || ctx.policies.includes('portfolio_manage')
	);
	const mine = ctx.query.report_subscription({
		name: 'row',
		where: { user: { eq: { var: 'actor.id' } } },
		limit: 1
	});
	const subscription = $derived(mine.current?.rows[0] ?? null);
	const save = use_act(ctx);
	const toggle = () => {
		if (subscription !== null) {
			save.run(ctx.delete.report_subscription([{ target: subscription }]));
			return;
		}
		if (ctx.actor?.kind !== 'member') return;
		save.run(ctx.create.report_subscription([{ user: ctx.actor.id }]));
	};
</script>

{#snippet subscribe()}
	{#if mine.error}
		<span role="alert" class="text-xs text-destructive">{mine.error.message}</span>
	{:else}
		<Button
			variant="outline"
			disabled={mine.current === undefined || save.pending || ctx.actor?.kind !== 'member'}
			onclick={toggle}
			{@attach ctx.ui.landmarks?.anchor('subscribe')}
		>
			<SteadyLabel
				text={ctx.t(subscription === null ? 'component.subscribe' : 'component.unsubscribe')}
				other={ctx.t(subscription === null ? 'component.unsubscribe' : 'component.subscribe')}
			/>
		</Button>
	{/if}
{/snippet}

{#snippet plainMarkdown({ value }: { value: string | null | undefined })}
	{#if value != null}
		{@const text = unlinked(value).replace(/\*\*/g, '')}
		<span class="block max-w-md truncate" title={text}>{text}</span>
	{/if}
{/snippet}

{#snippet dayChangeCell({
	row,
	value
}: {
	row: { readonly base_currency?: string };
	value: string | null | undefined;
})}
	{#if value == null}
		<span class="text-muted-foreground">—</span>
	{:else}
		{@const num = Number(value)}
		{@const formatted = format({ kind: 'money' }, value, {
			locale: ctx.locale,
			...(row.base_currency === undefined ? {} : { currency: row.base_currency })
		})}
		<span
			class={[
				'tabular-nums',
				!Number.isFinite(num) || num === 0
					? 'text-muted-foreground'
					: num < 0
						? 'text-destructive'
						: 'text-success'
			]}
		>
			{Number.isFinite(num) && num > 0 ? `+${formatted}` : formatted}
		</span>
	{/if}
{/snippet}

<AppShell
	title={ctx.t('component.reports.title')}
	description={ctx.t('component.reports.description')}
	icon="lucide:newspaper"
>
	<Table
		{ctx}
		landmark="reports"
		of="report"
		order_by={{ for_date: 'desc' }}
		columns={[
			'for_date',
			{ field: 'headline', cell: plainMarkdown },
			{ field: 'net_assets', kind: { kind: 'money', currency: 'base_currency' } },
			{ field: 'day_change', align: 'end', cell: dayChangeCell },
			{ field: 'market_view', cell: plainMarkdown }
		]}
		toolbar={{
			title: false,
			new: false,
			trailing: subscribe,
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
