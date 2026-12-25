<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Button,
		ChildGrid,
		Combobox,
		FieldControl,
		Form,
		Icon,
		Picker,
		RecordShell,
		Section,
		Spinner,
		Table,
		TimeInput,
		create_values,
		open_record,
		type InsertOf,
		type RecordSection,
		type RecordView,
		use_act
	} from '@norbital-ai/ui';
	import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
	import { Cluster, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { DateTime } from 'effect';
	import { getContext } from 'svelte';
	import SlotPicker from '../../../lib/SlotPicker.svelte';
	import {
		availableSlots,
		BOOKING_AHEAD,
		normalizeSkill,
		occurrences,
		REPEATS,
		type Point,
		type Pool
	} from '../../../lib/matching.js';
	import { livePool } from '../../../lib/pool.svelte.js';

	/** The follow-up portal request this booking answers, carried by the Bookings page. */
	const BOOKING_REQUEST = Symbol.for('scheduling.booking_request');

	let { view, ctx }: { view: RecordView<'bookings'>; ctx: PageContext } = $props();
	const uid = $props.id();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const dayClock = $derived(ctx.clock('day'));
	const minuteClock = $derived(ctx.clock('minute'));
	const canCreate = $derived(ctx.catalog?.bookings?.create !== undefined);
	const request = getContext<Id<'booking_requests'> | undefined>(BOOKING_REQUEST);
	/** What the opener already knows: the customer it stands on, or the request it answers. */
	const given: Partial<InsertOf<'bookings'>> = create_values<InsertOf<'bookings'>>();

	const repeatWord = (value: (typeof REPEATS)[number]) =>
		ctx.t(`models.bookings.fields.repeat.${value}`);

	const sections = $derived<RecordSection[]>([
		{
			name: 'booking',
			icon: 'lucide:calendar-check',
			title: t('models.bookings.singular'),
			fields: [
				'number',
				'customer',
				'service',
				'status',
				'preference',
				'repeat',
				'appointment_count',
				'notes'
			]
		},
		{
			name: 'where',
			icon: 'lucide:map-pin',
			title: t('section.where'),
			fields: ['address', 'location']
		}
	]);

	type ProviderPreference =
		| { readonly mode: 'any' }
		| { readonly mode: 'preferred'; readonly providers: readonly Id<'providers'>[] };

	type BookingSlotRefusal =
		| { readonly key: 'errors.customer_service_required' }
		| { readonly key: 'errors.preferred_provider_required' }
		| { readonly key: 'errors.provider_unavailable' }
		| { readonly key: 'errors.provider_lacks_skill'; readonly values: { readonly name: string } };

	const dayOf = (base: PlainDate, i: number): PlainDate => PlainDate.addDays(base, i);

	function bookingWindow(
		input: {
			readonly from: PlainDate;
			readonly days: number;
			readonly repeat: (typeof REPEATS)[number];
			readonly appointments?: number;
		},
		tz: string
	) {
		const days = Array.from({ length: input.days }, (_, i) => dayOf(input.from, i));
		const midnight = (i: number) =>
			DateTime.formatIso(
				DateTime.makeZonedUnsafe(dayOf(input.from, i), { timeZone: tz, adjustForTimeZone: true })
			);
		const edge = { from: midnight(0), to: midnight(input.days - 1) };
		return {
			days,
			from: edge.from,
			to:
				occurrences(edge.to, input.repeat, input.appointments ?? BOOKING_AHEAD, tz).at(-1) ??
				edge.to
		};
	}

	function bookingSlots(
		targetCustomer: { readonly location: Point | null } | null,
		targetService: {
			readonly skill: string;
			readonly duration_minutes: number;
			readonly active: boolean;
		} | null,
		input: {
			readonly preference: ProviderPreference;
			readonly repeat: (typeof REPEATS)[number];
			readonly appointments?: number;
		},
		days: readonly PlainDate[],
		currentPool: Pool,
		tz: string,
		now: string
	):
		| readonly { readonly day: PlainDate; readonly starts: readonly Instant[] }[]
		| BookingSlotRefusal {
		if (targetCustomer === null || targetService === null || !targetService.active)
			return { key: 'errors.customer_service_required' };
		const preferred = input.preference.mode === 'preferred' ? input.preference.providers : [];
		if (input.preference.mode === 'preferred' && preferred.length === 0)
			return { key: 'errors.preferred_provider_required' };
		const wantSkill = normalizeSkill(targetService.skill);
		for (const id of preferred) {
			const p = currentPool.providers.find((row) => row.id === id);
			if (p === undefined) return { key: 'errors.provider_unavailable' };
			if (!p.skills.some((s) => normalizeSkill(s) === wantSkill))
				return { key: 'errors.provider_lacks_skill', values: { name: p.name } };
		}
		return availableSlots(
			{
				skill: targetService.skill,
				minutes: targetService.duration_minutes,
				location: targetCustomer.location
			},
			days,
			currentPool,
			tz,
			now,
			input.repeat,
			input.appointments ?? BOOKING_AHEAD,
			preferred
		);
	}

	let customer = $state<Id<'customers'> | null>(given.customer ?? null);
	let service = $state<Id<'services'> | null>(given.service ?? null);
	let preference = $state<ProviderPreference>({ mode: 'any' });
	let fromOverride = $state<PlainDate | null>(null);
	const from = $derived(fromOverride ?? dayClock.today);
	let start = $state<Instant | null>(null);
	let repeat = $state<(typeof REPEATS)[number]>(given.repeat ?? 'once');
	const names = $derived(
		preference.mode !== 'preferred' || preference.providers.length === 0
			? null
			: ctx.query.providers({
					name: 'default',
					where: { id: { in: preference.providers } },
					limit: 5
				})
	);
	const chosenCustomers = $derived(
		customer === null || service === null
			? null
			: ctx.query.customers({ name: 'default', where: { id: { eq: customer } }, limit: 1 })
	);
	const chosenServices = $derived(
		customer === null || service === null
			? null
			: ctx.query.services({ name: 'default', where: { id: { eq: service } }, limit: 1 })
	);
	const chosenLoaded = $derived(
		chosenCustomers?.current !== undefined && chosenServices?.current !== undefined
	);
	const chosenError = $derived(chosenCustomers?.error ?? chosenServices?.error);
	const target = $derived(chosenCustomers?.current?.rows[0] ?? null);
	/** Where the service happens: the request's own address, else the customer's. */
	const site = $derived(
		target === null
			? null
			: { location: given.address === undefined ? target.location : (given.location ?? null) }
	);
	const chosenService = $derived(chosenServices?.current?.rows[0] ?? null);
	const horizon = $derived(bookingWindow({ from, days: 7, repeat }, zone));
	const pool = livePool(
		ctx,
		() =>
			chosenLoaded && (preference.mode === 'any' || preference.providers.length > 0)
				? { from: horizon.from, to: horizon.to, spots: [site?.location ?? null] }
				: null,
		() => zone
	);
	const offered = $derived(
		pool.current === undefined || !chosenLoaded
			? undefined
			: bookingSlots(
					site,
					chosenService,
					{ preference, repeat },
					horizon.days,
					pool.current,
					zone,
					minuteClock.now
				)
	);
	const refusedMessage = $derived.by(() => {
		if (offered === undefined || !('key' in offered)) return null;
		return 'values' in offered ? t(offered.key, offered.values) : t(offered.key);
	});
	const shown = $derived(offered !== undefined && !('key' in offered) ? offered : undefined);
	const available = $derived(shown?.some((d) => d.starts.some((s) => s === start)));
	const ready = $derived(
		canCreate &&
			customer !== null &&
			service !== null &&
			start !== null &&
			(preference.mode === 'any' || preference.providers.length > 0) &&
			available === true
	);

	const save = use_act(ctx);
	function book() {
		if (save.pending || !ready || customer === null || service === null || start === null) return;
		save.run(
			ctx.run('bookings_book', {
				customer,
				service,
				preference: preference.mode,
				...(preference.mode === 'preferred' ? { providers: [...preference.providers] } : {}),
				start,
				repeat,
				...(given.address === undefined ? {} : { address: given.address }),
				...(given.location == null ? {} : { location: given.location }),
				...(given.notes == null ? {} : { notes: given.notes }),
				...(request === undefined ? {} : { request })
			}),
			{ then: ({ booking }) => open_record('bookings', booking) }
		);
	}
</script>

{#snippet appointmentsTab()}
	{#if view.mode !== 'create'}
		<Table
			{ctx}
			of="appointments"
			key="booking-appointments"
			toolbar={{ title: t('app.providers.appointments'), new: false }}
			where={{ booking: { eq: view.record.id } }}
			order_by={{ number: 'asc' }}
			columns={['number', 'slot', 'provider', 'status', 'shift_check', 'attention']}
		/>
	{/if}
{/snippet}

{#if view.mode === 'create'}
	<RecordShell
		{ctx}
		of="bookings"
		mode="create"
		{...given.customer === undefined || target === null ? {} : { subtitle: target.name }}
		create={{
			label: t('app.schedule.book'),
			disabled: !ready,
			pending: save.pending,
			run: book
		}}
	>
		<Stack gap="lg">
			<Section
				icon="lucide:map-pin"
				collapsible={false}
				first
				name="where"
				title={t('app.schedule.step_where')}
			>
				<Grid minimum="compact">
					{#if given.customer === undefined}
						<FieldControl id={`${uid}-customer`} label={t('component.customer')}>
							<Picker
								{ctx}
								id={`${uid}-customer`}
								of="customers"
								value={customer}
								on_change={(id) => {
									customer = id;
									start = null;
								}}
							/>
						</FieldControl>
					{/if}
					<FieldControl id={`${uid}-service`} label={t('component.service')}>
						<Picker
							{ctx}
							id={`${uid}-service`}
							of="services"
							where={{ active: { eq: true } }}
							value={service}
							on_change={(id) => {
								service = id;
								start = null;
							}}
						/>
					</FieldControl>
				</Grid>
			</Section>

			<Section
				icon="lucide:sliders-horizontal"
				collapsible={false}
				name="options"
				title={t('app.booking.options')}
			>
				<Grid minimum="compact" gap="md">
					<FieldControl id={`${uid}-preference`} label={t('app.schedule.step_preference')}>
						<Combobox
							id={`${uid}-preference`}
							value={preference.mode}
							options={[
								{ value: 'any', label: t('app.schedule.no_preference') },
								{ value: 'preferred', label: t('app.schedule.has_preference') }
							]}
							on_change={(value) => {
								if (value !== null) {
									preference =
										value === 'any'
											? { mode: 'any' }
											: preference.mode === 'preferred'
												? preference
												: { mode: 'preferred', providers: [] };
									start = null;
								}
							}}
						/>
					</FieldControl>
					<FieldControl id={`${uid}-repeat`} label={t('app.schedule.step_repeat')}>
						<Combobox
							id={`${uid}-repeat`}
							value={repeat}
							options={REPEATS.map((r) => ({
								value: r,
								label: repeatWord(r)
							}))}
							on_change={(value) => {
								if (value !== null) {
									repeat = value;
									start = null;
								}
							}}
						/>
					</FieldControl>
				</Grid>
			</Section>

			{#if preference.mode === 'preferred'}
				{@const preferredProviders = preference.providers}
				<Section
					icon="lucide:users"
					collapsible={false}
					name="providers"
					title={t('app.schedule.preferred_providers')}
				>
					<Stack gap="sm">
						<Cluster gap="xs" align="center">
							{#each preferredProviders as p, i (p)}
								{@const providerName = names?.current?.rows.find((r) => r.id === p)?.name ?? '—'}
								<Button
									variant="secondary"
									aria-label={t('app.booking.remove_provider', { name: providerName })}
									onclick={() => {
										preference = {
											mode: 'preferred',
											providers: preferredProviders.filter((x) => x !== p)
										};
										start = null;
									}}
								>
									{i + 1}. {providerName}
									<Icon name="lucide:x" class="size-3.5" />
								</Button>
							{/each}
						</Cluster>
						{#if preferredProviders.length < 5}
							<FieldControl id={`${uid}-add-provider`} label={t('app.booking.add_provider')}>
								{#key preferredProviders.length}
									<Picker
										{ctx}
										id={`${uid}-add-provider`}
										of="providers"
										where={{ status: { eq: 'active' } }}
										value={null}
										on_change={(id) => {
											if (id !== null && !preferredProviders.includes(id)) {
												preference = {
													mode: 'preferred',
													providers: [...preferredProviders, id]
												};
												start = null;
											}
										}}
									/>
								{/key}
							</FieldControl>
						{/if}
					</Stack>
				</Section>
			{/if}

			<Section
				icon="lucide:calendar-days"
				collapsible={false}
				name="schedule"
				title={t('app.booking.available_start')}
			>
				<Grid minimum="compact">
					<FieldControl id={`${uid}-date`} label={t('app.booking.dates_from')}>
						<TimeInput
							{ctx}
							id={`${uid}-date`}
							value={from}
							on_change={(next: string | null) => {
								fromOverride =
									next === null ? dayClock.today : (PlainDate.parse(next) ?? dayClock.today);
								start = null;
							}}
						/>
					</FieldControl>
				</Grid>
				{#if shown && shown.some((d) => d.starts.length > 0)}
					<SlotPicker
						days={shown}
						minutes={chosenService?.duration_minutes ?? 60}
						value={start}
						locale={ctx.locale}
						{zone}
						onPick={(s) => (start = s === null ? null : (Instant.parse(s) ?? null))}
						{t}
					/>
				{:else if shown}
					<p class="text-caption">{t('app.schedule.not_free')}</p>
				{:else if preference.mode === 'preferred' && preference.providers.length === 0}
					<p class="text-caption">{t('errors.preferred_provider_required')}</p>
				{:else if customer !== null && service !== null && !chosenError && !pool.error && refusedMessage === null}
					<Surface tone="subtle" padding="sm" radius="control" aria-busy="true">
						<Inline gap="sm" align="center">
							<Spinner />
							<span class="text-sm text-muted-foreground">{t('component.loading')}</span>
						</Inline>
					</Surface>
				{/if}
				{#if chosenError || pool.error || refusedMessage}
					<Alert.Root variant="destructive">
						<Alert.Title>
							{refusedMessage ?? chosenError?.message ?? pool.error?.message}
						</Alert.Title>
					</Alert.Root>
				{/if}
				{#if start !== null && available === false && !chosenError && !pool.error}
					<Alert.Root><Alert.Title>{t('app.booking.choose_again')}</Alert.Title></Alert.Root>
				{/if}
			</Section>
		</Stack>
	</RecordShell>
{:else}
	<RecordShell
		{ctx}
		of="bookings"
		id={view.record.id}
		title={view.record.number}
		tabs={[
			{
				name: 'appointments',
				title: t('app.providers.appointments'),
				icon: 'lucide:calendar-clock',
				body: appointmentsTab
			}
		]}
	>
		<Stack gap="lg">
			<Form
				{ctx}
				of="bookings"
				mode="update"
				id={view.record.id}
				record={view.record}
				fields={[
					'number',
					'customer',
					'service',
					'status',
					'preference',
					'repeat',
					'appointment_count',
					'address',
					'location',
					'notes'
				]}
				{sections}
				size="content"
			/>
			{#if view.record.preference === 'preferred'}
				<Section
					icon="lucide:heart-handshake"
					name="preferred_providers"
					title={t('app.schedule.preferred_providers')}
				>
					<ChildGrid
						{ctx}
						of="bookings"
						relation="preferred_providers"
						id={view.record.id}
						columns={['rank', 'provider']}
					/>
				</Section>
			{/if}
		</Stack>
	</RecordShell>
{/if}
