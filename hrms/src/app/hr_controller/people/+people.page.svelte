<script lang="ts">
	/**
	 * Workforce health for one legal entity (headcount in force today and twelve months of turnover and hire rate,
	 * derived from its stints' first and last days, never stored) and one profile per person employed there.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell, Columns, Scroll, Split, Stack } from '@norbital-ai/ui/layout';
	import { DescriptionHint, Chart, EmptyState, Table, Tabs } from '@norbital-ai/ui';
	import CompanyScope from '../../../lib/ui/scopes/company_picker.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	import { fork } from '@norbital-ai/ui/effect';
	import { BigDecimal, DateTime, Effect } from 'effect';
	import { importDataRequest } from '../../../lib/ui/workbook/data_request_import.js';
	let { ctx }: { ctx: PageContext } = $props();

	const clock = ctx.clock('day');
	const scope = companyScope(ctx);
	const today = $derived(String(clock.today));
	const stints = $derived.by(() =>
		scope.id == null
			? null
			: ctx.query({
					employment: {
						where: { entity_id: { eq: scope.id } },
						fields: ['employee_id', 'effective_range'],
						limit: 10000
					}
				})
	);
	// a hire is a stint's first day and a leaver its last; an open stint runs to the end of time
	const ranges = $derived(
		(stints?.current?.employment.rows ?? []).map((row) => ({
			employee: row.employee_id,
			start: String(row.effective_range.from),
			end: String(row.effective_range.to ?? '9999-12-31'),
			exit: row.effective_range.to != null
		}))
	);
	const current = $derived(
		new Set(ranges.filter((r) => r.start <= today && r.end >= today).map((r) => r.employee)).size
	);
	const TURNOVER = $derived(ctx.t('app.people.chart_turnover_rate'));
	const HIRES = $derived(ctx.t('app.people.chart_hire_rate'));
	// a rate in percent, one decimal: the chart's axis reads 4.2, not 0.042
	const rate = (count: number, average: number) =>
		average > 0
			? BigDecimal.toNumberUnsafe(
					BigDecimal.scale(
						BigDecimal.round(BigDecimal.fromNumberUnsafe((count / average) * 100), {
							scale: 1,
							mode: 'half-ceil'
						}),
						1
					)
				)
			: 0;
	/** The last twelve payroll months: leavers and hires over the month's average headcount. */
	const trend = $derived.by(() => {
		const thisMonth = DateTime.startOf(DateTime.makeUnsafe(today), 'month');
		return Array.from({ length: 12 }, (_, offset) => {
			const first = DateTime.add(thisMonth, { months: offset - 11 });
			const start = DateTime.formatIsoDateUtc(first);
			const end = DateTime.formatIsoDateUtc(DateTime.endOf(first, 'month'));
			const key = start.slice(0, 7);
			const opening = ranges.filter((r) => r.start < start && r.end >= start).length;
			const closing = ranges.filter((r) => r.start <= end && r.end >= end).length;
			const average = (opening + closing) / 2;
			const leavers = ranges.filter((r) => r.exit && r.end >= start && r.end <= end).length;
			const hires = ranges.filter((r) => r.start >= start && r.start <= end).length;
			return {
				month: key,
				[TURNOVER]: rate(leavers, average),
				[HIRES]: rate(hires, average)
			};
		});
	});
	const turnover = $derived(trend.reduce((sum, m) => sum + Number(m[TURNOVER]), 0) / trend.length);
	let importing = $state(false);
	function importRequest() {
		importing = true;
		fork(importDataRequest(ctx).pipe(Effect.ensuring(Effect.sync(() => (importing = false)))));
	}
	const orgQuery = ctx.query({
		sys_team: { fields: ['id', 'name', 'parent', 'policies'], limit: 1000 },
		sys_user: { fields: ['id', 'name', 'email', 'team'], limit: 10000 }
	});
	type OrgNode = {
		readonly id: string;
		readonly name: string;
		readonly policies: readonly string[];
		readonly members: readonly { readonly id: string; readonly name: string }[];
		readonly depth: number;
	};
	const orgTree = $derived.by((): readonly OrgNode[] => {
		const teams = orgQuery.current?.sys_team.rows ?? [];
		const users = orgQuery.current?.sys_user.rows ?? [];
		if (teams.length === 0) return [];
		const membersByTeam = new Map<string, { readonly id: string; readonly name: string }[]>();
		for (const u of users) {
			if (u.team == null) continue;
			const list = membersByTeam.get(u.team) ?? [];
			list.push({ id: u.id, name: u.name || u.email || u.id });
			membersByTeam.set(u.team, list);
		}
		const childrenByParent = new Map<string | null, (typeof teams)[number][]>();
		const byId = new Set(teams.map((t) => t.id));
		for (const team of teams) {
			const parentKey = team.parent != null && byId.has(team.parent) ? team.parent : null;
			const list = childrenByParent.get(parentKey) ?? [];
			list.push(team);
			childrenByParent.set(parentKey, list);
		}
		const flat: OrgNode[] = [];
		const visited = new Set<string>();
		const visit = (parent: string | null, depth: number) => {
			const kids = [...(childrenByParent.get(parent) ?? [])].sort((a, b) =>
				a.name.localeCompare(b.name)
			);
			for (const team of kids) {
				if (visited.has(team.id)) continue;
				visited.add(team.id);
				flat.push({
					id: team.id,
					name: team.name,
					policies: team.policies,
					members: (membersByTeam.get(team.id) ?? []).toSorted((a, b) =>
						a.name.localeCompare(b.name)
					),
					depth
				});
				visit(team.id, depth + 1);
			}
		};
		visit(null, 0);
		return flat;
	});
</script>

{#snippet empty(message: string)}
	<EmptyState title={message} />
{/snippet}

{#snippet summary()}
	<Stack as="section" gap="md" aria-label={ctx.t('app.people.workforce')}>
		<div>
			<div class="flex items-center gap-1">
				<h2 class="text-heading">{ctx.t('app.people.workforce')}</h2>
				<DescriptionHint text={ctx.t('app.people.workforce_description')} />
			</div>
		</div>
		{#if scope.id == null}
			{@render empty(ctx.t('app.people.empty_overview'))}
		{:else}
			<!-- repository-health:allow UI27 -- a 1px hairline between the cards; the gap scale has none -->
			<Columns count={2} gap="none" class="gap-px rounded-lg border bg-border">
				<Stack gap="none" class="bg-card p-4">
					<p class="text-xs font-medium text-muted-foreground">{ctx.t('app.people.current')}</p>
					<p class="text-metric" data-headcount>{current}</p>
				</Stack>
				<Stack gap="none" class="bg-card p-4">
					<p class="text-xs font-medium text-muted-foreground">
						{ctx.t('app.people.turnover_12m')}
					</p>
					<p class="text-metric">
						{new Intl.NumberFormat(ctx.locale, {
							style: 'percent',
							maximumFractionDigits: 1
						}).format(turnover / 100)}
					</p>
				</Stack>
			</Columns>
		{/if}
	</Stack>
{/snippet}

{#snippet chart()}
	{#if scope.id == null}
		{@render empty(ctx.t('app.people.empty_trend'))}
	{:else}
		<div class="min-w-0 rounded-lg border bg-card p-4">
			<div class="mb-2 flex items-center gap-1">
				<h2 class="text-sm font-medium">{ctx.t('app.people.chart_title')}</h2>
				<DescriptionHint text={ctx.t('app.people.chart_description')} />
			</div>
			<Chart {ctx} of={trend} x="month" y={[TURNOVER, HIRES]} kind="line" />
		</div>
	{/if}
{/snippet}

{#snippet overview()}
	<Scroll name={ctx.t('component.tab_overview')} size="fill" inset>
		<Split
			ratio="third"
			collapse="stack"
			collapse_at="narrow"
			gap="lg"
			start={summary}
			end={chart}
		/>
	</Scroll>
{/snippet}

{#snippet profiles()}
	{#if scope.id == null}
		{@render empty(ctx.t('app.people.empty_profiles'))}
	{:else}
		{#key scope.id}
			<Table
				{ctx}
				of="employee_profile"
				key={`people-${scope.id}`}
				toolbar={{
					title: ctx.t('app.people.profiles_title'),
					new: true,
					actions: [
						{
							run: importRequest,
							icon: 'lucide:file-up',
							name: ctx.t('data_request.import'),
							description: ctx.t('data_request.import_description'),
							disabled: () => (importing ? ctx.t('component.loading') : null)
						}
					]
				}}
				where={{
					employment: {
						some: { entity_id: { eq: scope.id } }
					}
				}}
				initial_filter={{
					employment: { some: { effective_range: { contains: clock.today } } }
				}}
				order_by={{ name: 'asc' }}
				columns={['name', 'email', 'phone', 'face_enrollment_status']}
			/>
		{/key}
	{/if}
{/snippet}

{#snippet organization()}
	<Scroll name={ctx.t('app.people.tab_organization')} size="fill" inset>
		<Stack gap="md">
			<div class="flex items-center gap-1">
				<h2 class="text-heading">{ctx.t('app.people.org_title')}</h2>
				<DescriptionHint text={ctx.t('app.people.org_description')} />
			</div>
			{#if orgTree.length === 0}
				{@render empty(ctx.t('app.people.org_empty'))}
			{:else}
				<Stack gap="sm">
					{#each orgTree as node (node.id)}
						<div
							class="rounded-lg border bg-card p-3"
							style={`margin-left: ${Math.min(node.depth, 6) * 1.5}rem`}
						>
							<div class="flex flex-wrap items-center justify-between gap-2">
								<span class="font-medium">{node.name}</span>
								<span class="text-xs text-muted-foreground">
									{ctx.t('app.people.org_members', { count: node.members.length })}
								</span>
							</div>
							{#if node.policies.length > 0}
								<p class="mt-1 text-xs text-muted-foreground">{node.policies.join(' · ')}</p>
							{/if}
							{#if node.members.length > 0}
								<p class="mt-1 text-xs">
									{node.members.map((m) => m.name).join(', ')}
								</p>
							{/if}
						</div>
					{/each}
				</Stack>
			{/if}
		</Stack>
	</Scroll>
{/snippet}

<AppShell
	icon="lucide:users"
	title={ctx.t('app.people.title')}
	description={ctx.t('app.people.description')}
	variant="full"
>
	{#snippet actions()}<CompanyScope {ctx} {scope} />{/snippet}
	<Tabs
		tabs={[
			{
				name: 'profiles',
				title: ctx.t('app.people.tab_profiles'),
				icon: 'lucide:users',
				body: profiles
			},
			{
				name: 'overview',
				title: ctx.t('component.tab_overview'),
				icon: 'lucide:chart-no-axes-combined',
				body: overview
			},
			{
				name: 'organization',
				title: ctx.t('app.people.tab_organization'),
				icon: 'lucide:network',
				body: organization
			}
		]}
	/>
</AppShell>
