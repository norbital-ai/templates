<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { PlainDate, type Id, type ListRow } from '@norbital-ai/fuselage';
	import { AppShell, Cluster, Split, Stack } from '@norbital-ai/ui/layout';
	import {
		toast,
		Badge,
		Board,
		Button,
		EmptyState,
		Icon,
		Map,
		open_record,
		Sheet,
		TimeInput
	} from '@norbital-ai/ui';
	import ImportWorkOrders from './import-work-orders.svelte';

	/** The job or site in focus, on the board and the map. */
	type Focus = {
		readonly model: 'job_assignments' | 'sites';
		readonly id: string;
		readonly site: Id<'sites'>;
		readonly label: string;
	};

	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	/** Today in the workspace zone, rolling over at midnight. */
	const clock = ctx.clock('day');
	/** The day is in the URL, so opening a record (which re-renders the page) keeps it. */
	let day = $state<string>(new URL(location.href).searchParams.get('day') ?? clock.today);
	/** The day as a date; an unreadable one reads as today. */
	const date = $derived(PlainDate.parse(day) ?? clock.today);
	watch(
		() => day,
		() => {
			const url = new URL(location.href);
			if (url.searchParams.get('day') === day) return;
			url.searchParams.set('day', day);
			const state: unknown = history.state;
			history.replaceState(state, '', url);
		},
		{ lazy: false }
	);

	let focus = $state<Focus | null>(null);
	watch(
		() => date,
		() => {
			focus = null;
		}
	);
	/** Focuses a job or site, or clears the focus it had. */
	const toggle = (next: Focus) => {
		focus = focus?.id === next.id ? null : next;
	};

	/** The day's sites, for the map and the cards' site names, and which site each of its jobs is at. */
	const daySites = $derived(
		ctx.query.sites({
			name: 'default',
			where: { job_assignments: { some: { scheduled_for: { eq: date } } } },
			omit: ['job_assignments'],
			limit: 1000
		})
	);
	const dayJobs = $derived(
		ctx.query.job_assignments({
			name: 'day',
			where: { scheduled_for: { eq: date } },
			limit: 1000
		})
	);
	const sites = $derived(daySites.current?.rows ?? []);
	const siteName = $derived(new globalThis.Map(sites.map((site) => [site.id, site.name])));
	const mappedSites = $derived(sites.filter((site) => site.location != null).map(({ id }) => id));

	/** A job whose site is on the map focuses it; any other opens. */
	function selectJob(id: string): void {
		const job = dayJobs.current?.rows.find((row) => row.id === id);
		if (job === undefined || !mappedSites.includes(job.site_id)) open_record('job_assignments', id);
		else
			toggle({
				model: 'job_assignments',
				id,
				site: job.site_id,
				label: job.nature ?? job.title
			});
	}

	function selectSite(id: string): void {
		const site = sites.find((row) => row.id === id);
		if (site !== undefined) toggle({ model: 'sites', id, site: site.id, label: site.name });
	}

	let importing = $state(false);
	watch(
		() => Boolean(daySites.error ?? dayJobs.error),
		(message) => {
			if (!message) return;
			const id = toast.error(t('app.field_ops_controller.sites_failed'));
			return () => toast.dismiss(id);
		}
	);
</script>

{#snippet dayPicker()}
	<Cluster gap="xs" align="center" {@attach ctx.ui.landmarks?.anchor('day')}>
		<label class="sr-only" for="dispatch-day">
			{t('app.field_ops_controller.select_dispatch_date')}
		</label>
		<TimeInput
			id="dispatch-day"
			{ctx}
			value={day}
			on_change={(next: string | null) => (day = next ?? clock.today)}
		/>
		<Button variant="ghost" onclick={() => (day = clock.today)}>
			{t('app.field_ops_controller.today')}
		</Button>
	</Cluster>
{/snippet}

{#snippet focusControls()}
	{#if focus !== null}
		<Badge variant="info" class="max-w-44 truncate">{focus.label}</Badge>
		<Button variant="outline" onclick={() => focus !== null && open_record(focus.model, focus.id)}>
			{t('app.field_ops_controller.focus_open')}
		</Button>
		<Button variant="ghost" onclick={() => (focus = null)}>
			{t('app.field_ops_controller.focus_show_all')}
		</Button>
	{/if}
{/snippet}

{#snippet card({ row }: { row: ListRow<'job_assignments'> })}
	<Stack gap="xs" class={focus?.id === row.id ? 'rounded-control ring-2 ring-brand' : undefined}>
		<p class="line-clamp-2 text-sm leading-snug font-medium">
			{#if (row.open_findings ?? 0) > 0}
				<span
					role="img"
					aria-label={t('component.suspicion_open')}
					class="inline-flex align-middle"
				>
					<Icon name="lucide:shield-alert" class="inline size-3.5 text-warning" />
				</span>
			{/if}
			{row.nature ?? row.title}
		</p>
		<p class="line-clamp-2 text-meta">{siteName.get(row.site_id) ?? '—'}</p>
		{#if row.assignee_user_id == null}
			<p class="text-meta text-warning">
				<Icon name="lucide:user-x" class="inline size-3.5" />
				{t('component.no_contractor')}
			</p>
		{/if}
	</Stack>
{/snippet}

<AppShell
	icon="lucide:building-2"
	title={t('app.field_ops_controller.header_title')}
	description={t('app.field_ops_controller.header_description')}
>
	{#snippet actions()}{@render dayPicker()}{/snippet}
	<Stack gap="sm" size="fill">
		<Split
			ratio="wide"
			collapse="switch"
			switch_labels={[t('app.field_ops_controller.tab_dispatch'), t('component.section_map')]}
			gap="md"
			size="fill"
		>
			{#snippet start()}
				<Board
					{ctx}
					landmark="board"
					of="job_assignments"
					by="status"
					key="dispatch"
					columns={2}
					where={{
						scheduled_for: { eq: date },
						...(focus?.model === 'sites' ? { site_id: { eq: focus.site } } : {})
					}}
					order_by={{ dispatched_at: 'asc' }}
					on_open={selectJob}
					toolbar={{
						...(focus?.model === 'sites' ? { trailing: focusControls } : {}),
						actions: [
							{
								icon: 'lucide:shield-alert',
								name: t('app.field_ops_controller.run_suspicion_review'),
								description: t('app.field_ops_controller.suspicion_review_description'),
								run: () => ctx.run('review_job_assignment_suspicion', {})
							},
							{
								icon: 'lucide:upload',
								landmark: 'import',
								name: t('app.field_ops_controller.import_assignments'),
								run: () => {
									importing = true;
								}
							}
						]
					}}
					lanes={['pending', 'completed']}
					{card}
				/>
			{/snippet}
			{#snippet end()}
				{#if mappedSites.length > 0}
					<Map
						{ctx}
						landmark="map"
						of="sites"
						at="location"
						label="name"
						where={{ id: { in: focus === null ? mappedSites : [focus.site] } }}
						on_open={selectSite}
						toolbar={{ new: false, trailing: focusControls }}
					/>
				{:else}
					<EmptyState variant="inset" title={t('app.field_ops_controller.map_empty', { date })} />
				{/if}
			{/snippet}
		</Split>
	</Stack>
</AppShell>

<Sheet
	open={importing}
	on_open_change={(shown) => (importing = shown)}
	title={t('app.field_ops_controller.import_assignments')}
>
	{#if importing}<ImportWorkOrders {ctx} />{/if}
</Sheet>
