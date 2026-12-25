<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Instant, PlainDate } from '@norbital-ai/fuselage';
	import {
		EmptyState,
		EventCalendar,
		Icon,
		Popover,
		Show,
		open_record,
		type CalendarEvent
	} from '@norbital-ai/ui';
	import { Bound, Grid, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	const day = ctx.clock('day');
	/** The most events one calendar window shows; more is said, never dropped silently. */
	const WINDOW_LIMIT = 1000;
	/** Each metric lists its first rows; its value counts them all. */
	const METRIC_LIMIT = 50;

	/** The day the viewer navigated to; the calendar opens on today. */
	let anchor = $state(new Date(`${day.today}T12:00:00`));
	/** Every day a view around `anchor` can show: its month's grid, and a week either side for a week crossing it. */
	const shown = $derived({
		from: new Date(anchor.getFullYear(), anchor.getMonth(), -6),
		to: new Date(anchor.getFullYear(), anchor.getMonth() + 1, 8)
	});
	const dateOf = (at: Date) =>
		PlainDate.unsafe(
			`${String(at.getFullYear()).padStart(4, '0')}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
		);
	const read = $derived(
		ctx.query({
			// end dates are exclusive: an entry shows when it starts before the window ends and ends after it starts
			calendar_entries: {
				where: {
					or: [
						{
							start_at: { lt: Instant.unsafe(shown.to.toISOString()) },
							end_at: { gt: Instant.unsafe(shown.from.toISOString()) }
						},
						{ start_on: { lt: dateOf(shown.to) }, end_on: { gt: dateOf(shown.from) } }
					]
				},
				fields: ['subject', 'event_status', 'start_at', 'end_at', 'start_on', 'end_on'],
				limit: WINDOW_LIMIT
			},
			tasks: {
				where: {
					status: { eq: 'open' },
					due_on: { gte: dateOf(shown.from), lt: dateOf(shown.to) }
				},
				fields: ['subject', 'due_on'],
				limit: WINDOW_LIMIT
			}
		})
	);
	// One read per metric: each filters in its own query and counts every match in `total`.
	const clients = ctx.query({
		companies: {
			where: { stage: { eq: 'client' } },
			fields: ['name'],
			order_by: { name: 'asc' },
			limit: METRIC_LIMIT
		}
	});
	const leads = ctx.query({
		companies: {
			where: { stage: { in: ['lead', 'qualified'] } },
			fields: ['name'],
			order_by: { name: 'asc' },
			limit: METRIC_LIMIT
		}
	});
	const openTasks = ctx.query({
		tasks: {
			where: { status: { eq: 'open' } },
			fields: ['subject', 'due_on'],
			company: { fields: ['name'] },
			order_by: { due_on: 'asc' },
			limit: METRIC_LIMIT
		}
	});
	const overdueTasks = $derived(
		ctx.query({
			tasks: {
				where: { status: { eq: 'open' }, due_on: { lt: day.today } },
				fields: ['subject', 'due_on'],
				company: { fields: ['name'] },
				order_by: { due_on: 'asc' },
				limit: METRIC_LIMIT
			}
		})
	);
	const metricsError = $derived(
		[clients.error, leads.error, openTasks.error, overdueTasks.error].find(
			(error) => error !== undefined
		)
	);
	const metricsLoading = $derived.by(() => {
		// the calendar is drawn once the figures are here, and asked with them
		void read.current;
		return [clients.current, leads.current, openTasks.current, overdueTasks.current].some(
			(answer) => answer === undefined
		);
	});
	const events = $derived.by(() => {
		const result: CalendarEvent[] = [];
		for (const entry of read.current?.calendar_entries.rows ?? []) {
			const allDay = entry.start_on != null;
			const start = allDay
				? new Date(`${entry.start_on}T00:00`)
				: entry.start_at == null
					? null
					: new Date(entry.start_at);
			const end = allDay
				? entry.end_on == null
					? null
					: new Date(`${entry.end_on}T00:00`)
				: entry.end_at == null
					? null
					: new Date(entry.end_at);
			if (
				start === null ||
				end === null ||
				!Number.isFinite(start.getTime()) ||
				!Number.isFinite(end.getTime())
			)
				continue;
			result.push({
				id: `calendar_entries/${entry.id}`,
				start,
				end,
				all_day: allDay,
				title:
					entry.event_status === 'cancelled'
						? `${entry.subject} · ${t('calendar.cancelled')}`
						: entry.subject,
				editable: false,
				locked_reason: t('calendar.source_only'),
				...(entry.event_status === 'cancelled' ? { color: 'var(--muted-foreground)' } : {})
			});
		}
		for (const task of read.current?.tasks.rows ?? []) {
			const start = new Date(`${task.due_on}T00:00`);
			const end = new Date(start);
			end.setDate(end.getDate() + 1);
			result.push({
				id: `tasks/${task.id}`,
				start,
				end,
				all_day: true,
				title: task.subject,
				editable: false,
				color: 'var(--chart-2)'
			});
		}
		return result;
	});
	const incomplete = $derived(
		read.current?.calendar_entries.next != null || read.current?.tasks.next != null
	);

	type PopoverItem = {
		readonly id: string;
		readonly model: 'companies' | 'tasks';
		readonly title: string;
		readonly meta?: string;
		readonly date?: string;
	};
	const companyItems = (rows: readonly { readonly id: string; readonly name: string }[]) =>
		rows.map((c): PopoverItem => ({ id: c.id, model: 'companies', title: c.name }));
	const taskItems = (
		rows: readonly {
			readonly id: string;
			readonly subject: string;
			readonly due_on: string;
			readonly company: { readonly name: string } | null;
		}[]
	) =>
		rows.map((task): PopoverItem => ({
			id: task.id,
			model: 'tasks',
			title: task.subject,
			date: task.due_on,
			...(task.company?.name ? { meta: task.company.name } : {})
		}));
	const stats = $derived([
		{
			key: 'clients',
			label: t('dashboard.clients'),
			value: clients.current?.companies.total ?? 0,
			items: companyItems(clients.current?.companies.rows ?? [])
		},
		{
			key: 'leads',
			label: t('dashboard.leads'),
			value: leads.current?.companies.total ?? 0,
			items: companyItems(leads.current?.companies.rows ?? [])
		},
		{
			key: 'open_tasks',
			label: t('dashboard.open_tasks'),
			value: openTasks.current?.tasks.total ?? 0,
			items: taskItems(openTasks.current?.tasks.rows ?? [])
		},
		{
			key: 'overdue',
			label: t('dashboard.overdue'),
			value: overdueTasks.current?.tasks.total ?? 0,
			items: taskItems(overdueTasks.current?.tasks.rows ?? [])
		}
	]);

	let openMetric = $state<string | null>(null);
	const open = (key: string) => {
		const [model, id] = key.split('/');
		if (model && id) open_record(model, id);
	};
</script>

<Scroll name={t('dashboard.title')} size="fill" inset>
	{#if metricsError}<EmptyState title={t('dashboard.error')} hint={metricsError.message} />
	{:else if metricsLoading}
		<Stack gap="lg" role="status" aria-busy="true" aria-label={t('dashboard.loading')}>
			<Grid minimum="compact" gap="md" data-metrics>
				{#each [0, 1, 2, 3] as index (index)}
					<div
						class="h-20 max-md:h-16 animate-pulse rounded-md border bg-card motion-reduce:animate-none"
					></div>
				{/each}
			</Grid>
			<Bound size="viewport">
				<div
					class="h-full w-full animate-pulse rounded-md border bg-card motion-reduce:animate-none"
				></div>
			</Bound>
		</Stack>
	{:else}
		<Stack gap="lg">
			<Grid as="dl" minimum="compact" gap="md">
				{#each stats as stat (stat.key)}
					<Popover.Root
						open={openMetric === stat.key}
						on_open_change={(next) => (openMetric = next ? stat.key : null)}
					>
						<Popover.Trigger>
							{#snippet child({ props })}
								<Bound
									{...props}
									as="button"
									type="button"
									pad="md"
									class="w-full cursor-pointer rounded-md border bg-card text-left transition-colors hover:border-foreground/20 hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
								>
									<Stack gap="xs">
										<dt>
											<Inline justify="between" align="center" gap="sm" class="text-meta">
												<span>{stat.label}</span>
												<Icon name="lucide:chevron-down" class="size-3.5 opacity-60" />
											</Inline>
										</dt>
										<dd class="text-metric">{stat.value}</dd>
									</Stack>
								</Bound>
							{/snippet}
						</Popover.Trigger>
						<Popover.Content align="start" class="min-w-72 p-2">
							<Stack gap="xs">
								<Inline justify="between" align="center" class="border-b px-2 pb-1.5">
									<span class="text-label">{stat.label}</span>
									<span class="text-meta tabular-nums">{stat.value}</span>
								</Inline>
								{#if stat.items.length === 0}
									<p class="px-2 py-2 text-meta">{t('dashboard.none')}</p>
								{:else}
									<Scroll name="metric-items" max="compact" layout="stack" gap="none">
										{#each stat.items as item (item.id)}
											<button
												type="button"
												class="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-muted"
												onclick={() => {
													openMetric = null;
													open_record(item.model, item.id);
												}}
											>
												<div class="min-w-0 flex-1">
													<p class="truncate font-medium">{item.title}</p>
													{#if item.meta}<p class="truncate text-meta">
															{item.meta}
														</p>{/if}
												</div>
												{#if item.date}
													<span class="shrink-0 text-meta tabular-nums">
														<Show {ctx} kind={{ kind: 'date' }} value={item.date} />
													</span>
												{/if}
											</button>
										{/each}
									</Scroll>
								{/if}
							</Stack>
						</Popover.Content>
					</Popover.Root>
				{/each}
			</Grid>
			{#if read.error}<p role="alert" class="text-sm text-destructive">
					{t('dashboard.error')}: {read.error.message}
				</p>{:else if incomplete}<p role="status" class="text-meta">
					{t('reports.incomplete')}
				</p>{/if}
			<Bound size="viewport" {@attach ctx.ui.landmarks?.anchor('calendar')}>
				<EventCalendar
					{ctx}
					{events}
					view="month"
					views={['day', 'week', 'month']}
					readonly
					on_date_change={(next) => (anchor = next)}
					on_event_click={(event) => open(String(event.id))}
				/>
			</Bound>
		</Stack>
	{/if}
</Scroll>
