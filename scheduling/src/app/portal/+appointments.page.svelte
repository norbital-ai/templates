<script lang="ts">
	import {
		Alert,
		Badge,
		Button,
		use_act,
		EmptyState,
		format,
		PhoneVerify,
		StateBadge,
		SteadyLabel,
		TableSkeleton
	} from '@norbital-ai/ui';
	import { AppShell, Center, Cluster, Grid, Scroll, Stack, Surface } from '@norbital-ai/ui/layout';
	import {
		everyPage,
		type AppPageContext,
		type PublicPageContext
	} from '@norbital-ai/fuselage/page';
	import { epochMs } from '../../service/pool/+service.ts';

	let { ctx }: { ctx: AppPageContext<'portal', 'appointments'> } = $props();
	const t = (...args: Parameters<PublicPageContext['t']>) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const access = $derived(
		ctx.match({
			customer: ['admin', 'customer'],
			visitor: ['portal_visitor']
		})
	);
	const customerCtx = $derived(access.kind === 'customer' ? access.ctx : null);
	const statusWord = (value: 'in_progress' | 'completed') =>
		ctx.t(`models.appointments.fields.status.${value}`);

	const next = $derived(
		customerCtx
			? everyPage((after) =>
					customerCtx.query.appointments({
						name: 'customer',
						where: { status: { in: ['scheduled', 'in_progress'] } },
						limit: 50,
						after,
						omit: ['booking.customer']
					})
				)
			: null
	);
	const notices = $derived(
		customerCtx
			? customerCtx.query.customer_notices({
					name: 'customer',
					order_by: { created_at: 'desc' },
					limit: 10,
					omit: ['customer', 'appointment']
				})
			: null
	);
	const history = $derived(
		customerCtx
			? customerCtx.query.appointments({
					name: 'customer',
					where: { status: { eq: 'completed' } },
					order_by: { completed_at: 'desc' },
					limit: 10,
					omit: ['provider', 'booking.customer']
				})
			: null
	);
	const settings = $derived(
		customerCtx ? customerCtx.query.scheduling_settings({ name: 'customer', limit: 1 }) : null
	);
	const failure = $derived(next?.error ?? notices?.error ?? history?.error ?? settings?.error);
	const upcoming = $derived(
		[...(next?.current ?? [])].sort((a, b) => epochMs(a.slot.start) - epochMs(b.slot.start))
	);
	const completed = $derived(history?.current?.rows ?? []);
	const rules = $derived(settings?.current?.rows[0]);
	const clock = $derived(ctx.clock('minute'));
	const eligible = $derived(
		rules && rules.rating_prompt !== 'off'
			? completed.find(
					(a) =>
						a.completed_at !== null &&
						epochMs(clock.now) >= epochMs(a.completed_at) + rules.rating_delay_hours * 3600000
				)
			: undefined
	);
	const hasOtherCompleted = $derived(
		completed.length > (rules?.rating_prompt === 'top' && eligible !== undefined ? 1 : 0)
	);
	const save = use_act(ctx);
	let selection = $state<{ id: string; score: number } | null>(null);
</script>

{#snippet latest(page: { readonly rows: readonly unknown[]; readonly total: number })}
	{#if page.total > page.rows.length}
		<p class="text-meta text-muted-foreground">
			{t('app.latest_shown', { shown: page.rows.length, total: page.total })}
		</p>
	{/if}
{/snippet}

{#snippet prompt(a: (typeof completed)[number])}
	<Surface tone="subtle" padding="md" radius="control">
		<Stack gap="sm">
			<p class="text-label">
				{a.booking?.service?.name} · {format({ kind: 'instant' }, a.slot.start, {
					locale: ctx.locale,
					zone
				})}
			</p>
			{#if a.rating === null}
				<p class="text-body">{t('app.portal.rate')}</p>
				<Stack gap="xs">
					<Grid
						tracks="repeat(5, minmax(0, 1fr))"
						gap="xs"
						role="radiogroup"
						aria-label={t('app.portal.rating_label')}
					>
						{#each [1, 2, 3, 4, 5] as score (score)}
							{@const picked = selection?.id === a.id && selection.score === score}
							<button
								type="button"
								role="radio"
								aria-checked={picked}
								disabled={save.pending}
								class={[
									'inline-flex min-h-11 items-center justify-center rounded-control border text-sm font-medium tabular-nums transition-[color,background-color,border-color,transform] active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50',
									picked
										? 'border-brand bg-brand text-brand-foreground'
										: 'border-border-control bg-surface-card text-content-primary hover:border-brand hover:bg-surface-hover active:bg-surface-active'
								]}
								onclick={() => {
									selection = { id: a.id, score };
								}}
							>
								{score}
							</button>
						{/each}
					</Grid>
					<Cluster
						justify="between"
						align="center"
						gap="xs"
						class="text-meta text-muted-foreground"
					>
						<span>1 · {t('app.portal.rating_poor')}</span>
						<span>5 · {t('app.portal.rating_excellent')}</span>
					</Cluster>
				</Stack>
				<Button
					disabled={save.pending || selection?.id !== a.id}
					onclick={() => {
						if (selection?.id !== a.id || customerCtx === null) return;
						save.run(
							customerCtx.update.appointments([
								{ target: { id: a.id, revision: a.revision }, set: { rating: selection.score } }
							])
						);
					}}
				>
					<SteadyLabel
						text={save.pending ? t('component.loading') : t('app.portal.submit_rating')}
						other={t('app.portal.submit_rating')}
					/>
				</Button>
			{:else}
				<p role="status" class="text-body">{t('app.portal.rated', { score: a.rating })}</p>
			{/if}
			{#if rules?.google_review_url}
				<Button
					variant="outline"
					href={rules.google_review_url}
					target="_blank"
					rel="noopener noreferrer"
				>
					{t('app.portal.google_review')}
				</Button>
			{/if}
		</Stack>
	</Surface>
{/snippet}

<AppShell
	icon="lucide:calendar-check"
	title={t('app.portal.tab_appointments')}
	description={t('app.portal.description')}
	variant="full"
>
	<Scroll name="my-appointments" size="fill" inset>
		<Center measure="reading">
			<Stack gap="lg">
				<p class="text-caption" data-portal-org>{ctx.org.name}</p>
				{#if customerCtx === null}
					<p class="text-body text-muted-foreground">{t('app.portal.verify_to_see')}</p>
					<PhoneVerify {ctx} session={ctx.session} />
				{:else if failure}
					<Alert.Root variant="destructive">
						<Alert.Title>{failure.message}</Alert.Title>
					</Alert.Root>
				{:else}
					{#if eligible && rules?.rating_prompt === 'top'}
						{@render prompt(eligible)}
					{/if}
					<Stack gap="sm">
						<h2 class="text-overline">{t('app.portal.appointments_upcoming')}</h2>
						{#if next?.current === undefined}
							<TableSkeleton />
						{:else if upcoming.length === 0}
							<EmptyState variant="card" title={t('app.portal.appointments_nothing_upcoming')} />
						{:else}
							{#each upcoming as a (a.id)}
								<Surface tone="card" padding="md" radius="control">
									<Stack gap="xs">
										<Cluster gap="xs" justify="between" align="center">
											<p class="text-heading">
												{format({ kind: 'instant' }, a.slot.start, { locale: ctx.locale, zone })}
											</p>
											{#if a.status === 'in_progress'}
												<StateBadge {ctx} state="in_progress" label={statusWord('in_progress')} />
											{:else if a.eta_minutes !== null}
												<Badge variant="outline">
													{t('app.portal.appointments_on_the_way', { minutes: a.eta_minutes })}
												</Badge>
											{/if}
										</Cluster>
										<p class="text-body">{a.booking?.service?.name ?? ''}</p>
										<p class="text-body text-muted-foreground">
											{a.provider === null
												? t('app.portal.appointments_provider_pending')
												: t('app.portal.appointments_provider', { name: a.provider.name })}
										</p>
										<p class="text-body text-muted-foreground">{a.address}</p>
									</Stack>
								</Surface>
							{/each}
						{/if}
					</Stack>

					{#if hasOtherCompleted}
						<Stack gap="sm">
							<h2 class="text-overline">{t('app.portal.appointments_completed')}</h2>
							{#each completed as a (a.id)}
								{#if rules?.rating_prompt !== 'top' || eligible?.id !== a.id}
									{#if eligible?.id === a.id && rules?.rating_prompt === 'history'}
										{@render prompt(a)}
									{:else}
										<Cluster gap="xs" justify="between">
											<p class="text-body">
												{format({ kind: 'instant' }, a.slot.start, { locale: ctx.locale, zone })} · {a
													.booking?.service?.name ?? ''}
											</p>
											<StateBadge {ctx} state="completed" label={statusWord('completed')} />
										</Cluster>
									{/if}
								{/if}
							{/each}
							{#if history?.current}{@render latest(history.current)}{/if}
						</Stack>
					{/if}

					{#if (notices?.current?.rows.length ?? 0) > 0}
						<Stack gap="sm">
							<h2 class="text-overline">{t('app.portal.appointments_messages')}</h2>
							{#each notices?.current?.rows ?? [] as n (n.id)}
								<Surface tone="subtle" padding="sm" radius="control">
									<Stack gap="xs">
										<p class="text-label">{n.subject}</p>
										<p class="text-body text-muted-foreground">{n.body}</p>
									</Stack>
								</Surface>
							{/each}
							{#if notices?.current}{@render latest(notices.current)}{/if}
						</Stack>
					{/if}
				{/if}

				<Button variant="link" href="book">
					{t('app.portal.another')}
				</Button>
			</Stack>
		</Center>
	</Scroll>
</AppShell>
