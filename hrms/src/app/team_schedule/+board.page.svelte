<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { EmptyState, TimeInput } from '@norbital-ai/ui';
	import { DateTime } from 'effect';
	import MonthBoard from '../../lib/ui/roster/month_board.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const today = ctx.clock().today;
	let month = $state<string>(String(today).slice(0, 7));
	const from = $derived(`${month}-01`);
	const to = $derived(
		DateTime.formatIsoDateUtc(DateTime.endOf(DateTime.makeUnsafe(from), 'month'))
	);

	// Scoped strictly to the signed-in member's own non-confidential company via the narrow `self_service` output.
	const entities = ctx.query({
		entity: {
			output: 'self_service',
			fields: ['name', 'settings_code', 'time_zone'],
			order_by: { name: 'asc' },
			limit: 50
		}
	});
	const company = $derived(entities.current?.entity.rows[0] ?? null);
</script>

<AppShell
	title={ctx.t('app.team_schedule.title')}
	description={ctx.t('app.team_schedule.description')}
	icon="lucide:calendar-clock"
>
	{#snippet actions()}
		<div class="w-44">
			<TimeInput
				{ctx}
				of="date"
				precision="month"
				value={`${month}-01`}
				on_change={(date: string | null) => {
					if (date != null) month = date.slice(0, 7);
				}}
			/>
		</div>
	{/snippet}
	{#if entities.error != null}
		<p class="text-sm text-destructive" role="alert">{entities.error.message}</p>
	{:else if company !== null}
		<MonthBoard {ctx} {company} {from} {to} today={String(today)} scheduleMode />
	{:else if entities.current !== undefined}
		<EmptyState title={ctx.t('roster.no_company')} hint={ctx.t('roster.no_company_hint')} />
	{/if}
</AppShell>
