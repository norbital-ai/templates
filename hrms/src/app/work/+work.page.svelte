<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { EmptyState, TimeInput } from '@norbital-ai/ui';
	import { observe_once } from '@norbital-ai/ui/effect';
	import { DateTime, Effect } from 'effect';
	import CompanyScope from '../../lib/ui/scopes/company_picker.svelte';
	import { companyScope } from '../../lib/ui/scopes/company_scope.svelte.js';
	import { isHr } from '../../lib/ui/scopes/hr_viewer.js';
	import MonthBoard from './month_board.svelte';
	let { ctx }: { ctx: PageContext } = $props();
	// HR and managers choose any company they read and see its whole board; supervisors and team leaders see their own company's schedule
	const board = isHr(ctx)
		? { kind: 'scoped' as const, scope: companyScope(ctx) }
		: {
				kind: 'own' as const,
				entities: ctx.query({
					entity: {
						output: 'self_service',
						fields: ['name', 'settings_code', 'time_zone'],
						order_by: { name: 'asc' },
						limit: 50
					}
				})
			};
	const company = $derived(
		board.kind === 'scoped' ? board.scope.company : (board.entities.current?.entity.rows[0] ?? null)
	);
	const clock = ctx.clock('day');
	const opened = ctx.clock().today;
	const today = $derived(clock.today);
	// Do not display the previous company's board across a transfer or exit while permission is rechecked.
	const renewal = observe_once(() => {
		const date = today;
		return board.kind === 'own' && date !== opened ? ctx.refresh().pipe(Effect.as(date)) : null;
	});
	let month = $state<string>(String(opened).slice(0, 7));
	const from = $derived(`${month}-01`);
	const to = $derived(
		DateTime.formatIsoDateUtc(DateTime.endOf(DateTime.makeUnsafe(from), 'month'))
	);
</script>

<AppShell
	title={ctx.t('app.work.title')}
	description={ctx.t('v2.work_help')}
	icon="lucide:calendar-clock"
>
	{#snippet actions()}<div class="w-44" {@attach ctx.ui.landmarks?.anchor('month')}>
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
		{#if board.kind === 'scoped'}<CompanyScope
				{ctx}
				scope={board.scope}
				landmark="company"
			/>{/if}{/snippet}
	{#if board.kind === 'own' && board.entities.error != null}
		<p class="text-sm text-destructive" role="alert">{board.entities.error.message}</p>
	{:else if board.kind === 'own' && today !== opened && renewal.current !== today}
		{#if renewal.error}
			<p role="alert" class="text-sm text-destructive">{renewal.error.message}</p>
		{/if}
	{:else if company !== null}
		{#key company.id}
			<MonthBoard
				{ctx}
				{company}
				{from}
				{to}
				today={String(today)}
				scheduleMode={board.kind === 'own'}
			/>
		{/key}
	{:else if board.kind === 'scoped' || board.entities.current !== undefined}
		<div data-tour-prerequisite>
			<EmptyState title={ctx.t('roster.no_company')} hint={ctx.t('roster.no_company_hint')} />
		</div>
	{/if}
</AppShell>
