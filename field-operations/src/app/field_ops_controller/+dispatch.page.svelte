<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { PlainDate, type Id, type ListRow } from '@norbital-ai/fuselage';
	import { AppShell, Bound, Cluster, Split, Stack } from '@norbital-ai/ui/layout';
	import {
		toast,
		Badge,
		Board,
		Button,
		format,
		Icon,
		Map,
		Sheet,
		Surface,
		TimeInput
	} from '@norbital-ai/ui';

	type Focus = {
		readonly model: 'job_assignments' | 'sites';
		readonly id: string;
		readonly site: Id<'sites'>;
		readonly label: string;
	};

	let { ctx }: { ctx: AppPageContext<'field_ops_controller', 'dispatch'> } = $props();
	const t = ctx.t;
	const clock = ctx.clock('day');
	let day = $state<string>(new URL(location.href).searchParams.get('day') ?? clock.today);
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
	let pane = $state<0 | 1>(0);
	watch(
		() => date,
		() => {
			focus = null;
		}
	);
	const toggle = (next: Focus) => {
		focus = focus?.id === next.id ? null : next;
	};
	const formattedDate = $derived(
		format({ kind: 'date' }, date, { locale: ctx.locale }) || String(date)
	);

	const daySites = $derived(
		ctx.query.sites({
			name: 'default',
			where: { job_assignments: { some: { scheduled_for: { eq: date } } } },
			omit: ['job_assignments'],
			limit: 200
		})
	);
	const sites = $derived(daySites.current?.rows ?? []);
	const siteById = $derived(new globalThis.Map(sites.map((site) => [site.id, site])));

	const knownJobs = new globalThis.Map<
		string,
		{ readonly site: Id<'sites'>; readonly label: string }
	>();
	function trackJob(row: ListRow<'job_assignments'>) {
		return () => {
			const entry = { site: row.site_id, label: ctx.text(row, 'nature') ?? ctx.text(row, 'title') };
			knownJobs.set(row.id, entry);
			return () => {
				if (knownJobs.get(row.id) === entry) knownJobs.delete(row.id);
			};
		};
	}

	function selectJob(id: string): void {
		const job = knownJobs.get(id);
		const site = job === undefined ? undefined : siteById.get(job.site);
		if (job === undefined || site?.location == null) ctx.open('job_assignments', id);
		else toggle({ model: 'job_assignments', id, site: job.site, label: job.label });
	}

	function selectSite(id: string): void {
		const site = sites.find((row) => row.id === id);
		if (site !== undefined) toggle({ model: 'sites', id, site: site.id, label: site.name });
	}

	let importing = $state(false);
	watch(
		() => Boolean(daySites.error),
		(hasError) => {
			if (!hasError) return;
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

{#snippet card({ row }: { row: ListRow<'job_assignments'> })}
	<Stack
		gap="xs"
		class={focus?.id === row.id ? 'rounded-control ring-2 ring-brand' : undefined}
		{@attach trackJob(row)}
	>
		<p class="min-w-0 truncate text-sm font-medium">
			{ctx.text(row, 'nature') ?? ctx.text(row, 'title')}
		</p>
		<p class="min-w-0 truncate text-meta">{siteById.get(row.site_id)?.name ?? '—'}</p>
		{#if (row.open_findings ?? 0) > 0 || row.assignee_user_id == null}
			<Cluster gap="xs" align="center">
				{#if (row.open_findings ?? 0) > 0}
					<Badge variant="warning">
						<Icon name="lucide:shield-alert" class="size-3" />
						{t('app.field_ops_controller.open_findings_count', { count: row.open_findings ?? 0 })}
					</Badge>
				{/if}
				{#if row.assignee_user_id == null}
					<Badge variant="warning">
						<Icon name="lucide:user-x" class="size-3" />
						{t('component.unassigned')}
					</Badge>
				{/if}
			</Cluster>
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
		{#if day !== clock.today || focus !== null}
			<Bound>
				<Stack gap="xs">
					{#if day !== clock.today}
						<Surface tone="subtle" padding="xs" radius="control">
							<Cluster justify="between" align="center" gap="xs">
								<Badge variant="info">
									<Icon name="lucide:calendar" class="size-3" />
									{t('app.field_ops_controller.viewing_date', { date: formattedDate })}
								</Badge>
								<Button variant="ghost" onclick={() => (day = clock.today)}>
									{t('app.field_ops_controller.today')}
								</Button>
							</Cluster>
						</Surface>
					{/if}
					{#if focus !== null}
						<Surface tone="subtle" padding="xs" radius="control">
							<Cluster justify="between" align="center" gap="xs">
								<Badge variant="info" class="max-w-44 truncate">{focus.label}</Badge>
								<Cluster gap="xs" align="center">
									<Button
										variant="outline"
										onclick={() => focus !== null && ctx.open(focus.model, focus.id)}
									>
										{t('app.field_ops_controller.focus_open')}
									</Button>
									<Button
										variant="outline"
										class="@[40rem]:hidden"
										onclick={() => (pane = pane === 0 ? 1 : 0)}
									>
										<Icon name={pane === 0 ? 'lucide:map-pin' : 'lucide:kanban'} class="size-3.5" />
										{pane === 0
											? t('app.field_ops_controller.focus_show_map')
											: t('app.field_ops_controller.focus_show_board')}
									</Button>
									<Button variant="ghost" onclick={() => (focus = null)}>
										{t('app.field_ops_controller.focus_show_all')}
									</Button>
								</Cluster>
							</Cluster>
						</Surface>
					{/if}
				</Stack>
			</Bound>
		{/if}
		<Split
			bind:active={pane}
			ratio="wide"
			collapse="switch"
			switch_labels={[t('app.field_ops_controller.tab_dispatch'), t('component.section_map')]}
			switch_badges={[focus?.model === 'sites' && pane === 1, focus !== null && pane === 0]}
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
				<Map
					{ctx}
					landmark="map"
					of="sites"
					at="location"
					label="name"
					where={focus !== null
						? { id: { eq: focus.site }, location: { is_null: false } }
						: {
								location: { is_null: false },
								job_assignments: { some: { scheduled_for: { eq: date } } }
							}}
					on_open={selectSite}
					toolbar={{ new: false }}
				/>
			{/snippet}
		</Split>
	</Stack>
</AppShell>

<Sheet
	open={importing}
	on_open_change={(shown) => (importing = shown)}
	title={t('app.field_ops_controller.import_assignments')}
>
	{#if importing}
		{#await import('./import-work-orders.svelte') then { default: ImportWorkOrders }}
			<ImportWorkOrders {ctx} />
		{/await}
	{/if}
</Sheet>
