<script lang="ts">
	/**
	 * Workforce health for one legal entity (headcount in force today and twelve months of turnover and hire rate,
	 * derived from the first and last days of its stints held in those months, never stored) and one profile per person
	 * employed there.
	 */
	import { PlainDate, type FileRef } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell, Bound, Columns, Scroll, Split, Stack } from '@norbital-ai/ui/layout';
	import { DescriptionHint, Chart, EmptyState, Table, Tabs } from '@norbital-ai/ui';
	import CompanyScope from '../../../lib/ui/scopes/company_picker.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	import { BigDecimal, DateTime } from 'effect';
	import ProfileAvatar from '../../../data/model/employee_profile/profile_avatar.svelte';
	import { profilePhoto } from '../../../data/model/employee_profile/profile_photo.js';
	let { ctx }: { ctx: AppPageContext<'hr_controller/people', 'people'> } = $props();
	const canCreate = $derived(ctx.with({ create: ['employee_profile'] }) !== null);

	const clock = ctx.clock('day');
	const scope = companyScope(ctx);
	/** The last twelve payroll months, this one last. */
	const months = $derived.by(() => {
		const thisMonth = DateTime.startOf(DateTime.makeUnsafe(clock.today), 'month');
		return Array.from({ length: 12 }, (_, offset) => {
			const first = DateTime.add(thisMonth, { months: offset - 11 });
			return {
				start: PlainDate.unsafe(DateTime.formatIsoDateUtc(first)),
				end: PlainDate.unsafe(DateTime.formatIsoDateUtc(DateTime.endOf(first, 'month')))
			};
		});
	});
	// only the stints held at some time in those months: every one a headcount, a hire or a leaver there counts
	const stints = $derived.by(() => {
		const from = months[0]?.start;
		const to = months.at(-1)?.end;
		return scope.id == null || from === undefined || to === undefined
			? null
			: ctx.query.employment({
					name: 'kiosk',
					where: { entity_id: { eq: scope.id }, effective_range: { overlaps: { from, to } } },
					omit: ['entity_id', 'employee_number'],
					// fuselage-check:allow page-read-limit -- every stint of the twelve months counts as a headcount, a hire or a leaver
					limit: 10000
				});
	});
	const error = $derived(
		stints?.error?.message ??
			(stints?.current?.next != null ? ctx.t('app.people.stints_cut') : undefined)
	);
	// a hire is a stint's first day and a leaver its last; an open stint runs to the end of time
	const ranges = $derived(
		(stints?.current?.rows ?? []).map((row) => ({
			employee: row.employee_id,
			start: String(row.effective_range.from),
			end: String(row.effective_range.to ?? '9999-12-31'),
			exit: row.effective_range.to != null
		}))
	);
	const today = $derived(String(clock.today));
	const percents = $derived(
		new Intl.NumberFormat(ctx.locale, { style: 'percent', maximumFractionDigits: 1 })
	);
	const current = $derived(
		stints?.current === undefined
			? undefined
			: new Set(ranges.filter((r) => r.start <= today && r.end >= today).map((r) => r.employee))
					.size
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
	/** Leavers and hires over each month's average headcount; null until the stints have answered. */
	const trend = $derived.by(() => {
		if (stints?.current === undefined) return null;
		return months.map(({ start, end }) => {
			const opening = ranges.filter((r) => r.start < start && r.end >= start).length;
			const closing = ranges.filter((r) => r.start <= end && r.end >= end).length;
			const average = (opening + closing) / 2;
			const leavers = ranges.filter((r) => r.exit && r.end >= start && r.end <= end).length;
			const hires = ranges.filter((r) => r.start >= start && r.start <= end).length;
			return {
				month: start.slice(0, 7),
				[TURNOVER]: rate(leavers, average),
				[HIRES]: rate(hires, average)
			};
		});
	});
	const turnover = $derived(
		trend === null ? null : trend.reduce((sum, m) => sum + Number(m[TURNOVER]), 0) / trend.length
	);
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
			{#if !scope.unknown}{@render empty(ctx.t('app.people.empty_overview'))}{/if}
		{:else if error != null}
			<p class="text-sm text-destructive" role="alert">{error}</p>
		{:else}
			<!-- fuselage-check:allow banned-layout-class -- a 1px hairline between the cards; the gap scale has none -->
			<Columns count={2} gap="none" class="gap-px rounded-lg border bg-border">
				<Stack gap="none" class="bg-card p-4">
					<p class="text-xs font-medium text-muted-foreground">{ctx.t('app.people.current')}</p>
					<p class="text-metric tabular-nums" data-headcount>{current ?? '—'}</p>
				</Stack>
				<Stack gap="none" class="bg-card p-4">
					<p class="text-xs font-medium text-muted-foreground">
						{ctx.t('app.people.turnover_12m')}
					</p>
					<p class="text-metric tabular-nums">
						{turnover === null ? '—' : percents.format(turnover / 100)}
					</p>
				</Stack>
			</Columns>
		{/if}
	</Stack>
{/snippet}

{#snippet chart()}
	{#if scope.id == null}
		{#if !scope.unknown}{@render empty(ctx.t('app.people.empty_trend'))}{/if}
	{:else if error != null}
		<p class="text-sm text-destructive" role="alert">{error}</p>
	{:else}
		<div class="min-w-0 rounded-lg border bg-card p-4">
			<div class="flex items-center gap-1 pb-2">
				<h2 class="text-sm font-medium">{ctx.t('app.people.chart_title')}</h2>
				<DescriptionHint text={ctx.t('app.people.chart_description')} />
			</div>
			<Bound height="18rem">
				<Chart {ctx} of={trend ?? []} x="month" y={[TURNOVER, HIRES]} kind="line" />
			</Bound>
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

{#snippet photoCell({
	row
}: {
	row: {
		readonly name?: string;
		readonly face_photo?: FileRef | null;
		readonly face_enrollment_status?: string | null;
	};
})}<ProfileAvatar {ctx} name={row.name ?? ''} photo={profilePhoto(row)} />{/snippet}

{#snippet profiles()}
	{#if scope.id == null}
		{#if !scope.unknown}{@render empty(ctx.t('app.people.empty_profiles'))}{/if}
	{:else}
		{#key scope.id}
			<Table
				landmark="list"
				{ctx}
				of="employee_profile"
				key={`people-${scope.id}`}
				toolbar={{
					title: ctx.t('app.people.profiles_title'),
					new: canCreate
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
				columns={[
					// a phone's card is headed by its first column
					'name',
					{ field: 'face_photo', label: ctx.t('person.photo'), width: 64, cell: photoCell },
					'email',
					'phone',
					'face_enrollment_status',
					'particulars_confirmed_on'
				]}
			/>
		{/key}
	{/if}
{/snippet}

<AppShell
	icon="lucide:users"
	title={ctx.t('app.people.title')}
	description={ctx.t('app.people.description')}
	variant="full"
>
	{#snippet actions()}<CompanyScope {ctx} {scope} landmark="company" />{/snippet}
	<Tabs
		landmark="tabs"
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
			}
		]}
	/>
</AppShell>
