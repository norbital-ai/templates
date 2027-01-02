<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Instant, PlainDate } from '@norbital-ai/fuselage';
	import {
		EmptyState,
		EventCalendar,
		Icon,
		Popover,
		Show,
		Surface,
		type CalendarEvent
	} from '@norbital-ai/ui';
	import { Bound, Grid, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: PageContext<'sales'> } = $props();
	const t = ctx.t;
	const day = ctx.clock('day');
	const WINDOW_LIMIT = 200;
	const METRIC_LIMIT = 50;

	type MetricKey = 'clients' | 'leads' | 'open_tasks' | 'overdue';

	let anchor = $state(new Date(`${day.today}T12:00:00`));
	const shown = $derived({
		from: new Date(anchor.getFullYear(), anchor.getMonth(), -6),
		to: new Date(anchor.getFullYear(), anchor.getMonth() + 1, 8)
	});
	const dateOf = (at: Date) =>
		PlainDate.unsafe(
			`${String(at.getFullYear()).padStart(4, '0')}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
		);

	const entries = $derived(
		// end dates are exclusive: an entry shows when it starts before the window ends and ends after it starts
		ctx.query.calendar_entries({
			name: 'calendar',
			where: {
				or: [
					{
						start_at: { lt: Instant.unsafe(shown.to.toISOString()) },
						end_at: { gt: Instant.unsafe(shown.from.toISOString()) }
					},
					{ start_on: { lt: dateOf(shown.to) }, end_on: { gt: dateOf(shown.from) } }
				]
			},
			limit: WINDOW_LIMIT
		})
	);
	const dueTasks = $derived(
		ctx.query.tasks({
			name: 'due',
			where: {
				status: { eq: 'open' },
				due_on: { gte: dateOf(shown.from), lt: dateOf(shown.to) }
			},
			limit: WINDOW_LIMIT
		})
	);
	const windowError = $derived(entries.error ?? dueTasks.error);

	const clientCount = ctx.query.companies({
		name: 'card',
		where: { stage: { eq: 'client' } },
		aggregate: { count: true }
	});
	const leadCount = ctx.query.companies({
		name: 'card',
		where: { stage: { in: ['lead', 'qualified'] } },
		aggregate: { count: true }
	});
	const openTaskCount = ctx.query.tasks({
		name: 'due',
		where: { status: { eq: 'open' } },
		aggregate: { count: true }
	});
	const overdueCount = $derived(
		ctx.query.tasks({
			name: 'due',
			where: { status: { eq: 'open' }, due_on: { lt: day.today } },
			aggregate: { count: true }
		})
	);

	let openMetric = $state<MetricKey | null>(null);

	const popoverClients = $derived(
		openMetric === 'clients'
			? ctx.query.companies({
					name: 'card',
					where: { stage: { eq: 'client' } },
					order_by: { name: 'asc' },
					limit: METRIC_LIMIT
				})
			: null
	);
	const popoverLeads = $derived(
		openMetric === 'leads'
			? ctx.query.companies({
					name: 'card',
					where: { stage: { in: ['lead', 'qualified'] } },
					order_by: { name: 'asc' },
					limit: METRIC_LIMIT
				})
			: null
	);
	const popoverOpenTasks = $derived(
		openMetric === 'open_tasks'
			? ctx.query.tasks({
					name: 'due',
					where: { status: { eq: 'open' } },
					order_by: { due_on: 'asc' },
					limit: METRIC_LIMIT
				})
			: null
	);
	const popoverOverdue = $derived(
		openMetric === 'overdue'
			? ctx.query.tasks({
					name: 'due',
					where: { status: { eq: 'open' }, due_on: { lt: day.today } },
					order_by: { due_on: 'asc' },
					limit: METRIC_LIMIT
				})
			: null
	);

	const metricsError = $derived(
		clientCount.error ?? leadCount.error ?? openTaskCount.error ?? overdueCount.error
	);
	const metricsReady = $derived(
		clientCount.current !== undefined &&
			leadCount.current !== undefined &&
			openTaskCount.current !== undefined &&
			overdueCount.current !== undefined
	);

	const events = $derived.by(() => {
		const result: CalendarEvent[] = [];
		for (const entry of entries.current?.rows ?? []) {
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
		for (const task of dueTasks.current?.rows ?? []) {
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
	const incomplete = $derived(entries.current?.next != null || dueTasks.current?.next != null);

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
			key: 'clients' as const,
			label: t('dashboard.clients'),
			value: clientCount.current?.count ?? 0,
			loading: popoverClients !== null && popoverClients.current === undefined,
			items: companyItems(popoverClients?.current?.rows ?? [])
		},
		{
			key: 'leads' as const,
			label: t('dashboard.leads'),
			value: leadCount.current?.count ?? 0,
			loading: popoverLeads !== null && popoverLeads.current === undefined,
			items: companyItems(popoverLeads?.current?.rows ?? [])
		},
		{
			key: 'open_tasks' as const,
			label: t('dashboard.open_tasks'),
			value: openTaskCount.current?.count ?? 0,
			loading: popoverOpenTasks !== null && popoverOpenTasks.current === undefined,
			items: taskItems(popoverOpenTasks?.current?.rows ?? [])
		},
		{
			key: 'overdue' as const,
			label: t('dashboard.overdue'),
			value: overdueCount.current?.count ?? 0,
			loading: popoverOverdue !== null && popoverOverdue.current === undefined,
			items: taskItems(popoverOverdue?.current?.rows ?? [])
		}
	]);

	const open = (key: string) => {
		const [model, id] = key.split('/');
		if ((model === 'calendar_entries' || model === 'tasks') && id) ctx.open(model, id);
	};
</script>

<Scroll name={t('dashboard.title')} size="fill" inset>
	<Stack gap="lg">
		{#if metricsError}
			<EmptyState tone="danger" title={t('dashboard.error')} hint={metricsError.message} />
		{:else}
			<Grid
				as="dl"
				minimum="compact"
				gap="md"
				data-metrics
				aria-busy={!metricsReady}
				aria-label={t('dashboard.title')}
			>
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
									class="w-full cursor-pointer rounded-md border bg-card text-left transition-colors hover:border-foreground/20 hover:bg-muted/40 active:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
								>
									<Stack gap="xs">
										<dt>
											<Inline justify="between" align="center" gap="sm" class="text-meta">
												<span>{stat.label}</span>
												<Icon name="lucide:chevron-down" class="size-3.5 opacity-60" />
											</Inline>
										</dt>
										<dd class="text-metric tabular-nums">
											{metricsReady ? stat.value : '—'}
										</dd>
									</Stack>
								</Bound>
							{/snippet}
						</Popover.Trigger>
						<Popover.Content align="start" class="w-[min(20rem,calc(100dvw-1rem))]">
							<Bound pad="sm">
								<Stack gap="xs" divided>
									<Inline justify="between" align="center">
										<span class="text-label">{stat.label}</span>
										<span class="text-meta tabular-nums">{stat.value}</span>
									</Inline>
									{#if stat.loading}
										<p role="status" aria-busy="true" class="text-meta">{t('dashboard.loading')}</p>
									{:else if stat.items.length === 0}
										<p class="text-meta">{t('dashboard.none')}</p>
									{:else}
										<Scroll name="metric-items" max="compact" layout="stack" gap="none">
											{#each stat.items as item (item.id)}
												<Bound
													as="button"
													type="button"
													pad="xs"
													class="w-full cursor-pointer rounded-md text-left text-sm transition-colors hover:bg-muted active:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
													onclick={() => {
														openMetric = null;
														ctx.open(item.model, item.id);
													}}
												>
													<Inline justify="between" align="center" gap="sm">
														<Stack gap="none" class="min-w-0">
															<span class="truncate font-medium">{item.title}</span>
															{#if item.meta}
																<span class="truncate text-meta">{item.meta}</span>
															{/if}
														</Stack>
														{#if item.date}
															<span class="shrink-0 text-meta tabular-nums">
																<Show {ctx} kind={{ kind: 'date' }} value={item.date} />
															</span>
														{/if}
													</Inline>
												</Bound>
											{/each}
										</Scroll>
									{/if}
								</Stack>
							</Bound>
						</Popover.Content>
					</Popover.Root>
				{/each}
			</Grid>
		{/if}

		{#if windowError}
			<Surface tone="subtle" padding="sm" radius="control">
				<p role="alert" class="text-sm text-destructive">
					{t('dashboard.error')}: {windowError.message}
				</p>
			</Surface>
		{:else if incomplete}
			<p role="status" class="text-meta">{t('reports.incomplete')}</p>
		{/if}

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
</Scroll>
