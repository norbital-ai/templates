<script lang="ts">
	import {
		Alert,
		Badge,
		Button,
		use_act,
		EmptyState,
		format,
		PhoneVerify,
		Spinner,
		StateBadge
	} from '@norbital-ai/ui';
	import {
		AppShell,
		Center,
		Cluster,
		Inline,
		Scroll,
		Stack,
		Surface
	} from '@norbital-ai/ui/layout';
	import type { PublicPageContext } from '@norbital-ai/fuselage/page';
	import { epochMs } from '../../lib/format.js';

	let { ctx }: { ctx: PublicPageContext } = $props();
	const t = (...args: Parameters<PublicPageContext['t']>) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const me = $derived(ctx.actor?.kind === 'member');
	const statusWord = (value: 'in_progress' | 'completed') =>
		ctx.t(`models.appointments.fields.status.${value}`);

	// Upcoming and completed are read apart so a long history never crowds out what is next.
	const next = $derived(
		me
			? ctx.query.appointments({
					name: 'customer',
					where: { status: { in: ['scheduled', 'in_progress'] } },
					limit: 100,
					omit: ['booking.customer']
				})
			: null
	);
	const notices = $derived(
		me
			? ctx.query.customer_notices({
					name: 'customer',
					order_by: { created_at: 'desc' },
					limit: 10,
					omit: ['customer', 'appointment']
				})
			: null
	);
	const history = $derived(
		me
			? ctx.query.appointments({
					name: 'customer',
					where: { status: { eq: 'completed' } },
					order_by: { completed_at: 'desc' },
					limit: 10,
					omit: ['provider', 'booking.customer']
				})
			: null
	);
	const settings = $derived(
		me ? ctx.query.scheduling_settings({ name: 'customer', limit: 1 }) : null
	);
	const failure = $derived(next?.error ?? notices?.error ?? history?.error ?? settings?.error);
	const upcoming = $derived(
		[...(next?.current?.rows ?? [])].sort((a, b) => epochMs(a.slot.start) - epochMs(b.slot.start))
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
	const save = use_act(ctx);
	let selection = $state<{ id: string; score: number } | null>(null);
</script>

{#snippet prompt(a: (typeof completed)[number])}
	<Surface tone="subtle" padding="md" radius="control">
		<Stack gap="sm">
			<p class="text-sm font-medium">
				{a.booking?.service?.name} · {format({ kind: 'instant' }, a.slot.start, {
					locale: ctx.locale,
					zone
				})}
			</p>
			{#if a.rating === null}
				<p class="text-sm">{t('app.portal.rate')}</p>
				<Cluster gap="xs">
					{#each [1, 2, 3, 4, 5] as score}
						<Button
							type="button"
							class="size-11"
							variant={selection?.id === a.id && selection.score === score ? 'brand' : 'outline'}
							aria-pressed={selection?.id === a.id && selection.score === score}
							aria-label={t('app.portal.score', { score })}
							disabled={save.pending}
							onclick={() => (selection = { id: a.id, score })}
						>
							{score}
						</Button>
					{/each}
				</Cluster>
				<Button
					disabled={save.pending || selection?.id !== a.id}
					onclick={() => {
						if (selection?.id !== a.id) return;
						save.run(
							ctx.update.appointments([
								{ target: { id: a.id, revision: a.revision }, set: { rating: selection.score } }
							])
						);
					}}
				>
					{t('app.portal.submit_rating')}
				</Button>
			{:else}
				<p role="status" class="text-sm">{t('app.portal.rated', { score: a.rating })}</p>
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
				{#if !me}
					<p class="text-sm text-muted-foreground">{t('app.portal.verify_to_see')}</p>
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
							<Surface tone="subtle" padding="md" radius="control" role="status" aria-busy="true">
								<Inline gap="sm" align="center">
									<Spinner />
									<span class="text-sm text-muted-foreground">{t('component.loading')}</span>
								</Inline>
							</Surface>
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
										<p class="text-sm">{a.booking?.service?.name ?? ''}</p>
										<p class="text-sm text-muted-foreground">
											{a.provider === null
												? t('app.portal.appointments_provider_pending')
												: t('app.portal.appointments_provider', { name: a.provider.name })}
										</p>
										<p class="text-sm text-muted-foreground">{a.address}</p>
									</Stack>
								</Surface>
							{/each}
						{/if}
					</Stack>

					{#if completed.length > 0}
						<Stack gap="sm">
							<h2 class="text-overline">{t('app.portal.appointments_completed')}</h2>
							{#each completed as a (a.id)}
								{#if eligible?.id === a.id && rules?.rating_prompt === 'history'}
									{@render prompt(a)}
								{:else}
									<Cluster gap="xs" justify="between">
										<p class="text-sm">
											{format({ kind: 'instant' }, a.slot.start, { locale: ctx.locale, zone })} · {a
												.booking?.service?.name ?? ''}
										</p>
										<StateBadge {ctx} state="completed" label={statusWord('completed')} />
									</Cluster>
								{/if}
							{/each}
						</Stack>
					{/if}

					{#if (notices?.current?.rows.length ?? 0) > 0}
						<Stack gap="sm">
							<h2 class="text-overline">{t('app.portal.appointments_messages')}</h2>
							{#each notices?.current?.rows ?? [] as n (n.id)}
								<Surface tone="subtle" padding="sm" radius="control">
									<Stack gap="xs">
										<p class="text-sm font-medium">{n.subject}</p>
										<p class="text-sm text-muted-foreground">{n.body}</p>
									</Stack>
								</Surface>
							{/each}
						</Stack>
					{/if}
				{/if}

				<a class="text-center text-sm underline underline-offset-4" href="book">
					{t('app.portal.another')}
				</a>
			</Stack>
		</Center>
	</Scroll>
</AppShell>
