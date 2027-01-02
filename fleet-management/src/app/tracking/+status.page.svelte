<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		EmptyState,
		FieldControl,
		Icon,
		Input,
		Show,
		Spinner,
		StateBadge
	} from '@norbital-ai/ui';
	import { async_action } from '@norbital-ai/ui/effect';
	import * as Effect from 'effect/Effect';
	import {
		AppShell,
		Center,
		Cluster,
		Grid,
		Inline,
		Scroll,
		Stack,
		Surface
	} from '@norbital-ai/ui/layout';
	import { onMount } from 'svelte';

	let { ctx }: { ctx: AppPageContext<'tracking', 'status'> } = $props();
	const t = (...args: Parameters<AppPageContext<'tracking', 'status'>['t']>) => ctx.t(...args);
	const uid = $props.id();

	const initialToken = (
		new URLSearchParams(
			typeof window !== 'undefined' ? window.location.search : ctx.location.search
		).get('token') ?? ''
	).trim();
	let tokenInput = $state(initialToken);
	let submittedToken = $state(initialToken);

	let settled = $state<{ readonly token: string; readonly delivery: DeliveryResult } | null>(null);
	const lookup = async_action((token: string) =>
		ctx.run('track_delivery', { token }).pipe(
			Effect.tap((res) =>
				Effect.sync(() => {
					settled = { token, delivery: res.delivery };
				})
			)
		)
	);
	type DeliveryResult = Extract<
		typeof lookup.phase,
		{ readonly status: 'succeeded' }
	>['value']['delivery'];

	const refreshing = $derived(lookup.phase.status === 'running');
	const delivery = $derived(
		settled !== null && settled.token === submittedToken ? settled.delivery : undefined
	);

	onMount(() => {
		if (initialToken !== '') lookup.run(initialToken);
	});

	function submitLookup(event: SubmitEvent): void {
		event.preventDefault();
		const next = tokenInput.trim();
		if (next !== submittedToken) {
			settled = null;
		}
		submittedToken = next;
		if (submittedToken !== '') lookup.run(submittedToken);
	}

	function refreshOnReturn(): void {
		if (document.visibilityState === 'visible' && submittedToken !== '' && delivery != null) {
			lookup.run(submittedToken);
		}
	}
</script>

<svelte:document onvisibilitychange={refreshOnReturn} />

<AppShell
	variant="full"
	icon="lucide:package-search"
	title={t('app.tracking.page_status')}
	description={t('app.tracking.status_description')}
>
	<Scroll name={t('app.tracking.page_status')} size="fill" inset>
		<Center measure="reading" layout="stack" gap="md">
			<Surface tone="card" padding="md" radius="control">
				<form onsubmit={submitLookup}>
					<FieldControl id={`${uid}-token`} label={t('tracking.token_label')}>
						<Inline gap="sm" align="center">
							<Input
								id={`${uid}-token`}
								class="min-w-0 flex-1"
								value={tokenInput}
								autocapitalize="none"
								autocorrect="off"
								enterkeyhint="search"
								placeholder={t('tracking.token_placeholder')}
								oninput={(e) => (tokenInput = e.currentTarget.value)}
							/>
							<Button type="submit" variant="default" disabled={refreshing}>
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
			{:else if lookup.phase.status === 'failed' && delivery === undefined}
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
								<span class="font-mono text-xs text-muted-foreground break-words">
									{delivery.delivery_number} · {submittedToken}
								</span>
								<span class="text-heading break-words">{delivery.consignee_name}</span>
							</Stack>
							<Cluster align="center" gap="xs">
								{#if refreshing}
									<Spinner class="size-3.5" />
								{/if}
								<StateBadge
									{ctx}
									state={delivery.status}
									label={t(`models.deliveries.fields.status.${delivery.status}`)}
								/>
								{#if delivery.eta_minutes != null}
									<Badge variant="outline" class="tabular-nums">
										{t('app.live.overlay_eta', { minutes: delivery.eta_minutes })}
									</Badge>
								{/if}
							</Cluster>
						</Cluster>

						<Grid minimum="compact" gap="md">
							<FieldControl
								id={`${uid}-address`}
								label={t('models.deliveries.fields.address')}
								readonly
							>
								<span id={`${uid}-address`} class="text-sm break-words">{delivery.address}</span>
							</FieldControl>
							<FieldControl
								id={`${uid}-cargo`}
								label={t('models.deliveries.fields.cargo_summary')}
								readonly
							>
								<span id={`${uid}-cargo`} class="text-sm break-words">
									{delivery.cargo_summary ?? '—'}
								</span>
							</FieldControl>
							<FieldControl id={`${uid}-qty`} label={t('tracking.qty_summary')} readonly>
								<span id={`${uid}-qty`} class="text-sm tabular-nums">
									{delivery.delivered_qty ?? '0.00'} / {delivery.ordered_qty}
								</span>
							</FieldControl>
							{#if delivery.vehicle != null}
								<FieldControl id={`${uid}-vehicle`} label={t('tracking.carrier_vehicle')} readonly>
									<span id={`${uid}-vehicle`} class="text-sm">{delivery.vehicle}</span>
								</FieldControl>
							{/if}
						</Grid>

						{#if delivery.pod != null}
							<Surface tone="subtle" padding="sm" radius="control">
								<Grid minimum="compact" gap="sm">
									<FieldControl
										id={`${uid}-recipient`}
										label={t('models.deliveries.fields.recipient_name')}
										readonly
									>
										<span id={`${uid}-recipient`} class="text-sm">
											{delivery.pod.recipient_name ?? '—'}
										</span>
									</FieldControl>
									<FieldControl
										id={`${uid}-verify`}
										label={t('models.deliveries.fields.pod_verification_status')}
										readonly
									>
										<Badge
											variant={delivery.pod.verification === 'verified' ? 'success' : 'warning'}
										>
											{t(
												`models.deliveries.fields.pod_verification_status.${delivery.pod.verification}`
											)}
										</Badge>
									</FieldControl>
									<FieldControl
										id={`${uid}-captured`}
										label={t('models.deliveries.fields.pod_captured_at')}
										readonly
									>
										<Show
											{ctx}
											id={`${uid}-captured`}
											kind={{ kind: 'instant' }}
											value={delivery.pod.captured_at}
											readonly
										/>
									</FieldControl>
								</Grid>
							</Surface>
						{/if}
					</Stack>
				</Surface>
			{/if}
		</Center>
	</Scroll>
</AppShell>
