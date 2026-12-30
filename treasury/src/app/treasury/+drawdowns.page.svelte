<script lang="ts">
	/**
	 * The financing lines, and beside them every bank advice, unmatched and unread ones included, counted until it is
	 * submitted to its line or a person has closed the line.
	 */
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table, Tabs } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { WAITING_ADVICES } from '../../service/attention/+service.ts';
	let { ctx }: { ctx: AppPageContext<'treasury', 'drawdowns'> } = $props();
	const t = ctx.t;
	const pending = ctx.query.bank_document({
		name: 'default',
		where: WAITING_ADVICES,
		aggregate: { count: true }
	});
	const pendingCount = $derived(pending.current?.count ?? 0);
</script>

{#snippet linesTab()}
	<Table
		{ctx}
		landmark="lines"
		of="drawdown"
		initial_filter={{
			status: { in: ['earmarked', 'applied', 'active'] },
			is_archived: { eq: false }
		}}
		order_by={{ due_date: 'asc' }}
		columns={['bank_reference', 'facility', 'supplier', 'product', 'status', 'amount', 'due_date']}
		toolbar={{ title: false }}
	/>
{/snippet}

{#snippet advicesTab()}
	<Table
		{ctx}
		of="bank_document"
		order_by={{ created_at: 'desc' }}
		columns={['advice_reference', 'bank', 'doc_type', 'advice_date', 'drawdown', 'read_status']}
		toolbar={{ title: false }}
	/>
{/snippet}

<AppShell
	icon="lucide:hand-coins"
	title={t('app.drawdowns.title')}
	description={t('app.drawdowns.description')}
	variant="full"
>
	<Tabs
		landmark="tabs"
		tabs={[
			{
				name: 'lines',
				title: t('app.drawdowns.tab_lines'),
				icon: 'lucide:hand-coins',
				body: linesTab
			},
			{
				name: 'advices',
				title: t('app.advices.title'),
				icon: 'lucide:file-scan',
				...(pendingCount > 0 ? { count: pendingCount } : {}),
				body: advicesTab
			}
		]}
	/>
</AppShell>
