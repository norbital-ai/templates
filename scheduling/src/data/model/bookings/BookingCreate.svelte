<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Button,
		Combobox,
		FieldControl,
		Icon,
		Picker,
		PointInput,
		RecordShell,
		Section,
		TableSkeleton,
		Textarea,
		TimeInput,
		create_values,
		type InsertOf,
		type Point,
		use_act
	} from '@norbital-ai/ui';
	import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
	import { Cluster, Grid, Stack } from '@norbital-ai/ui/layout';
	import { DateTime } from 'effect';
	import { getContext } from 'svelte';
	import SlotPicker from '../../../lib/SlotPicker.svelte';
	import { epochMs } from '../../../service/pool/+service.ts';
	import { toInstant, zoneClock } from '../../../service/pool/io.ts';
	import {
		bookingSlots,
		bookingWindow,
		REPEATS,
		type ProviderPreference
	} from '../../../service/matching/+service.ts';
	import { bookingPool } from '../../../lib/pool.svelte.js';

	const BOOKING_REQUEST = Symbol.for('scheduling.booking_request');

	let { ctx }: { ctx: PageContext<'operations'> } = $props();
	const uid = $props.id();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const dayClock = $derived(ctx.clock('day'));
	const minuteClock = $derived(ctx.clock('minute'));
	const request = getContext<Id<'booking_requests'> | undefined>(BOOKING_REQUEST);
	const given: Partial<InsertOf<'bookings'>> = create_values<InsertOf<'bookings'>>();

	const repeatWord = (value: (typeof REPEATS)[number]) =>
		ctx.t(`models.bookings.fields.repeat.${value}`);

	let customer = $state<Id<'customers'> | null>(given.customer ?? null);
	let service = $state<Id<'services'> | null>(given.service ?? null);
	let preference = $state<ProviderPreference>({ mode: 'any' });
	let fromOverride = $state<PlainDate | null>(null);
	const from = $derived(fromOverride ?? dayClock.today);
	let start = $state<Instant | null>(null);
	let repeat = $state<(typeof REPEATS)[number]>(given.repeat ?? 'once');
	let customAddress = $state(given.address ?? '');
	let customLocation = $state<Point | null>(given.location ?? null);
	let notes = $state(given.notes ?? '');

	const hasCustomAddress = $derived(customAddress.trim() !== '');
	const horizon = $derived(bookingWindow({ from, days: 7, repeat }, zoneClock(zone)));
	const pool = bookingPool(
		ctx,
		() => ({
			from: horizon.from,
			to: horizon.to,
			customer,
			service,
			customLocation,
			hasCustomAddress
		}),
		() => zone
	);
	const target = $derived(pool.customer);
	const site = $derived(target === null ? null : { location: pool.siteLocation });
	const chosenService = $derived(pool.service);
	const dayFloor = $derived(
		toInstant(DateTime.makeZonedUnsafe(dayClock.today, { timeZone: zone, adjustForTimeZone: true }))
	);
	const offered = $derived(
		pool.current === undefined
			? undefined
			: bookingSlots(
					site,
					chosenService,
					{ preference, repeat },
					horizon.days,
					pool.current,
					zoneClock(zone),
					dayFloor
				)
	);
	const refusedMessage = $derived.by(() => {
		if (offered === undefined || !('key' in offered)) return null;
		return 'values' in offered ? t(offered.key, offered.values) : t(offered.key);
	});
	const shown = $derived(offered !== undefined && !('key' in offered) ? offered : undefined);
	const startFuture = $derived(start !== null && epochMs(start) > epochMs(minuteClock.now));
	const available = $derived(
		start === null ? undefined : shown?.some((d) => d.starts.some((s) => s === start))
	);
	const ready = $derived(
		customer !== null &&
			service !== null &&
			start !== null &&
			startFuture &&
			(preference.mode === 'any' || preference.providers.length > 0) &&
			available === true
	);

	const save = use_act(ctx);
	function book() {
		if (save.pending || !ready || customer === null || service === null || start === null) return;
		const trimmedAddress = customAddress.trim();
		const trimmedNotes = notes.trim();
		save.run(
			ctx.run('bookings_book', {
				customer,
				service,
				preference: preference.mode,
				...(preference.mode === 'preferred' ? { providers: [...preference.providers] } : {}),
				start,
				repeat,
				...(trimmedAddress === '' ? {} : { address: trimmedAddress }),
				...(trimmedAddress === '' || customLocation === null ? {} : { location: customLocation }),
				...(trimmedNotes === '' ? {} : { notes: trimmedNotes }),
				...(request === undefined ? {} : { request })
			}),
			{ then: ({ booking }) => ctx.open('bookings', booking) }
		);
	}
</script>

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

		<Section
			icon="lucide:notebook-pen"
			name="details"
			title={t('app.booking.service_details')}
			default_open={hasCustomAddress || notes.trim() !== ''}
			summary={hasCustomAddress ? customAddress.trim() : t('app.booking.default_address')}
		>
			<Stack gap="md">
				<FieldControl id={`${uid}-address`} label={t('app.portal.address')} wide>
					<PointInput
						{ctx}
						id={`${uid}-address`}
						value={customLocation}
						address={customAddress || null}
						on_address={(next) => {
							customAddress = next ?? '';
							start = null;
						}}
						on_change={(next) => {
							customLocation = next;
							start = null;
						}}
					/>
				</FieldControl>
				<FieldControl id={`${uid}-notes`} label={t('app.portal.notes')} wide>
					<Textarea id={`${uid}-notes`} rows={3} bind:value={notes} />
				</FieldControl>
			</Stack>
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
					<Cluster gap="sm" align="center">
						{#each preferredProviders as p, i (p)}
							{@const providerName = pool.providers?.find((r) => r.id === p)?.name ?? '—'}
							<Button
								variant="secondary"
								class="max-w-full"
								aria-label={t('app.booking.remove_provider', { name: providerName })}
								onclick={() => {
									preference = {
										mode: 'preferred',
										providers: preferredProviders.filter((x) => x !== p)
									};
									start = null;
								}}
							>
								<span class="min-w-0 truncate">{i + 1}. {providerName}</span>
								<Icon name="lucide:x" class="size-3.5 shrink-0" />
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
					after={minuteClock.now}
					locale={ctx.locale}
					{zone}
					onPick={(s) => (start = s === null ? null : (Instant.parse(s) ?? null))}
					{t}
				/>
			{:else if shown}
				<p class="text-caption">{t('app.schedule.not_free')}</p>
			{:else if preference.mode === 'preferred' && preference.providers.length === 0}
				<p class="text-caption">{t('errors.preferred_provider_required')}</p>
			{:else if customer !== null && service !== null && !pool.error && refusedMessage === null}
				<TableSkeleton />
			{/if}
			{#if pool.error || refusedMessage}
				<Alert.Root variant="destructive">
					<Alert.Title>
						{refusedMessage ?? pool.error?.message}
					</Alert.Title>
				</Alert.Root>
			{/if}
			{#if start !== null && (available === false || !startFuture) && !pool.error}
				<Alert.Root><Alert.Title>{t('app.booking.choose_again')}</Alert.Title></Alert.Root>
			{/if}
		</Section>
	</Stack>
</RecordShell>
