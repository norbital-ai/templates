<script lang="ts">
	import type { PublicPageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		EmptyState,
		FieldControl,
		Icon,
		Input,
		Spinner
	} from '@norbital-ai/ui';
	import { async_action } from '@norbital-ai/ui/effect';
	import { AppShell, Cluster, Grid, Inline, Scroll, Stack, Surface } from '@norbital-ai/ui/layout';
	import { onMount } from 'svelte';

	let { ctx }: { ctx: PublicPageContext } = $props();
	const t = (...args: Parameters<PublicPageContext['t']>) => ctx.t(...args);
	const uid = $props.id();

	const initialToken = (
		new URLSearchParams(
			typeof window !== 'undefined' ? window.location.search : ctx.location.search
		).get('token') ?? ''
	).trim();
	let tokenInput = $state(initialToken);
	let submittedToken = $state(initialToken);

	/** The delivery the submitted token names, as the server answers it: a visitor reads nothing itself. */
	const lookup = async_action((token: string) => ctx.run('track_delivery', { token }));
	const delivery = $derived(
		lookup.phase.status === 'succeeded' ? lookup.phase.value.delivery : undefined
	);

	onMount(() => {
		if (initialToken !== '') lookup.run(initialToken);
	});

	function submitLookup(event: SubmitEvent): void {
		event.preventDefault();
		submittedToken = tokenInput.trim();
		if (submittedToken !== '') lookup.run(submittedToken);
	}

	/** Back on the page, the visitor sees where the delivery stands now. */
	function refreshOnReturn(): void {
		if (document.visibilityState === 'visible' && delivery != null) lookup.run(submittedToken);
	}
</script>

<svelte:document onvisibilitychange={refreshOnReturn} />

<AppShell
	icon="lucide:package-search"
	title={t('app.tracking.page_status')}
	description={t('app.tracking.status_description')}
>
	<Scroll name={t('app.tracking.page_status')} size="fill" inset>
		<Stack gap="md" class="mx-auto max-w-3xl">
			<Surface tone="card" padding="md" radius="control">
				<form onsubmit={submitLookup}>
					<FieldControl id={`${uid}-token`} label={t('tracking.token_label')}>
						<Inline gap="sm" align="center">
							<Input
								id={`${uid}-token`}
								value={tokenInput}
								placeholder={t('tracking.token_placeholder')}
								oninput={(e) => (tokenInput = e.currentTarget.value)}
							/>
							<Button type="submit" variant="default">
								<Icon name="lucide:search" class="size-3.5" />
								{t('tracking.lookup_button')}
							</Button>
						</Inline>
					</FieldControl>
				</form>
			</Surface>

			{#if submittedToken === ''}
				<EmptyState
					variant="card"
					icon="search"
					title={t('tracking.prompt_title')}
					hint={t('tracking.prompt_hint')}
				/>
			{:else if lookup.phase.status === 'failed'}
				<Alert.Root variant="destructive">
					<Alert.Title>{lookup.phase.error.message}</Alert.Title>
				</Alert.Root>
			{:else if delivery === undefined}
				<Inline gap="sm" align="center" aria-busy="true">
					<Spinner />
					<span class="text-sm text-muted-foreground">{t('tracking.loading')}</span>
				</Inline>
			{:else if delivery === null}
				<EmptyState
					variant="card"
					icon="file"
					title={t('tracking.not_found_title')}
					hint={t('tracking.not_found_hint', { token: submittedToken })}
				/>
			{:else}
				<Surface tone="card" padding="md" radius="control">
					<Stack gap="md">
						<Cluster align="center" justify="between" gap="sm">
							<Stack gap="xs">
								<span class="font-mono text-xs text-muted-foreground">
									{delivery.delivery_number} · {submittedToken}
								</span>
								<span class="text-heading">{delivery.consignee_name}</span>
							</Stack>
							<Cluster align="center" gap="xs">
								<Badge variant={delivery.status === 'delivered' ? 'success' : 'info'}>
									{t(`models.deliveries.fields.status.${delivery.status}`)}
								</Badge>
								{#if delivery.eta_minutes != null}
									<Badge variant="outline">
										{t('app.live.overlay_eta', { minutes: delivery.eta_minutes })}
									</Badge>
								{/if}
							</Cluster>
						</Cluster>

						<Grid minimum="card" gap="md">
							<Stack gap="xs">
								<span class="text-meta">{t('models.deliveries.fields.address')}</span>
								<span class="text-label">{delivery.address}</span>
							</Stack>
							<Stack gap="xs">
								<span class="text-meta">{t('models.deliveries.fields.cargo_summary')}</span>
								<span class="text-label">{delivery.cargo_summary ?? '—'}</span>
							</Stack>
							<Stack gap="xs">
								<span class="text-meta">{t('tracking.qty_summary')}</span>
								<span class="text-label tabular-nums">
									{delivery.delivered_qty ?? '0.00'} / {delivery.ordered_qty}
								</span>
							</Stack>
							{#if delivery.vehicle != null}
								<Stack gap="xs">
									<span class="text-meta">{t('tracking.carrier_vehicle')}</span>
									<span class="text-label">{delivery.vehicle}</span>
								</Stack>
							{/if}
						</Grid>

						{#if delivery.pod != null}
							<Surface tone="subtle" padding="sm" radius="control">
								<Grid minimum="card" gap="sm">
									<Stack gap="xs">
										<span class="text-meta">{t('models.deliveries.fields.recipient_name')}</span>
										<span class="text-label">{delivery.pod.recipient_name ?? '—'}</span>
									</Stack>
									<Stack gap="xs">
										<span class="text-meta">
											{t('models.deliveries.fields.pod_verification_status')}
										</span>
										<Badge
											variant={delivery.pod.verification === 'verified' ? 'success' : 'warning'}
										>
											{t(
												`models.deliveries.fields.pod_verification_status.${delivery.pod.verification}`
											)}
										</Badge>
									</Stack>
									<Stack gap="xs">
										<span class="text-meta">{t('models.deliveries.fields.pod_captured_at')}</span>
										<span class="font-mono text-xs tabular-nums">{delivery.pod.captured_at}</span>
									</Stack>
								</Grid>
							</Surface>
						{/if}
					</Stack>
				</Surface>
			{/if}
		</Stack>
	</Scroll>
</AppShell>
