<script lang="ts">
	import type { PublicPageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		EmptyState,
		Icon,
		Input,
		Label,
		Spinner,
		enum_text
	} from '@norbital-ai/ui';
	import { AppShell, Cluster, Grid, Inline, Scroll, Stack, Surface } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: PublicPageContext } = $props();
	const t = (...args: Parameters<PublicPageContext['t']>) => ctx.t(...args);
	const rawT = (key: string): string => {
		const words: { t(k: string): string } = ctx;
		return words.t(key);
	};
	const uid = $props.id();

	const initialToken =
		new URLSearchParams(
			typeof window !== 'undefined' ? window.location.search : ctx.location.search
		).get('token') ?? '';
	let tokenInput = $state(initialToken);
	let submittedToken = $state(initialToken.trim());

	const trackingQuery = $derived(
		submittedToken === ''
			? null
			: ctx.query({
					deliveries: {
						output: 'tracking',
						where: { tracking_token: { eq: submittedToken } },
						fields: [
							'delivery_number',
							'tracking_token',
							'route_id',
							'stop_sequence',
							'consignee_name',
							'address',
							'cargo_summary',
							'ordered_qty',
							'delivered_qty',
							'status',
							'recipient_name',
							'pod_signed',
							'pod_captured_at',
							'pod_verification_status'
						],
						route_id: {
							fields: [
								'route_number',
								'status',
								'origin_name',
								'destination_name',
								'eta_minutes',
								'vehicle_id'
							],
							vehicle_id: {
								fields: ['registration_no', 'vehicle_type', 'status', 'last_ping_at']
							}
						},
						limit: 1
					}
				})
	);

	const delivery = $derived(trackingQuery?.current?.deliveries.rows[0] ?? null);

	function submitLookup(event: SubmitEvent): void {
		event.preventDefault();
		submittedToken = tokenInput.trim();
	}
</script>

<AppShell
	icon="lucide:package-search"
	title={t('app.tracking.page_status')}
	description={t('app.tracking.status_description')}
>
	<Scroll name={t('app.tracking.page_status')} size="fill" inset>
		<Stack gap="md" class="mx-auto max-w-3xl">
			<Surface tone="card" padding="md" radius="control">
				<form onsubmit={submitLookup}>
					<Stack gap="sm">
						<Label for={`${uid}-token`}>{t('tracking.token_label')}</Label>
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
					</Stack>
				</form>
			</Surface>

			{#if submittedToken === ''}
				<EmptyState
					variant="card"
					icon="search"
					title={t('tracking.prompt_title')}
					hint={t('tracking.prompt_hint')}
				/>
			{:else if trackingQuery?.loading && !trackingQuery.current}
				<Inline gap="sm" align="center" aria-busy="true">
					<Spinner />
					<span class="text-sm text-muted-foreground">{t('tracking.loading')}</span>
				</Inline>
			{:else if trackingQuery?.error}
				<Alert.Root variant="destructive">
					<Alert.Title>{trackingQuery.error.message}</Alert.Title>
				</Alert.Root>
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
									{delivery.delivery_number} · {delivery.tracking_token}
								</span>
								<span class="text-heading">{delivery.consignee_name}</span>
							</Stack>
							<Cluster align="center" gap="xs">
								<Badge variant={delivery.status === 'delivered' ? 'success' : 'info'}>
									{enum_text(delivery.status, {
										t: rawT,
										model: 'deliveries',
										field: 'status'
									})}
								</Badge>
								{#if delivery.route_id?.eta_minutes != null && delivery.status !== 'delivered'}
									<Badge variant="outline">
										{t('app.live.overlay_eta', { minutes: delivery.route_id.eta_minutes })}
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
							{#if delivery.route_id?.vehicle_id}
								<Stack gap="xs">
									<span class="text-meta">{t('tracking.carrier_vehicle')}</span>
									<span class="text-label">
										{delivery.route_id.vehicle_id.registration_no}
									</span>
								</Stack>
							{/if}
						</Grid>

						{#if delivery.pod_captured_at != null}
							<Surface tone="subtle" padding="sm" radius="control">
								<Grid minimum="card" gap="sm">
									<Stack gap="xs">
										<span class="text-meta">{t('models.deliveries.fields.recipient_name')}</span>
										<span class="text-label">{delivery.recipient_name ?? '—'}</span>
									</Stack>
									<Stack gap="xs">
										<span class="text-meta">
											{t('models.deliveries.fields.pod_verification_status')}
										</span>
										<Badge
											variant={delivery.pod_verification_status === 'verified'
												? 'success'
												: 'warning'}
										>
											{enum_text(delivery.pod_verification_status, {
												t: rawT,
												model: 'deliveries',
												field: 'pod_verification_status'
											})}
										</Badge>
									</Stack>
									<Stack gap="xs">
										<span class="text-meta">{t('models.deliveries.fields.pod_captured_at')}</span>
										<span class="font-mono text-xs tabular-nums">{delivery.pod_captured_at}</span>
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
