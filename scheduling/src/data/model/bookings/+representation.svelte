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
		RunStatus,
		Section,
		Spinner,
		Table,
		TimeInput,
		open_record,
		type RecordSection,
		type RecordView,
		use_act
	} from '@norbital-ai/ui';
	import { attach } from '@norbital-ai/ui/effect';
	import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
	import { Cluster, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { DateTime, Effect, Option, Schema, Stream } from 'effect';
	import { getContext, untrack } from 'svelte';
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

	const BOOKING_DONE = Symbol.for('scheduling.booking_done');

	let { view, ctx }: { view: RecordView<'bookings'>; ctx: PageContext } = $props();
	const uid = $props.id();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const dayClock = $derived(ctx.clock('day'));
	const minuteClock = $derived(ctx.clock('minute'));
	const canCreate = $derived(ctx.catalog?.bookings?.create !== undefined);
	const closeParent = getContext<(() => void) | undefined>(BOOKING_DONE);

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

	let customer = $state<Id<'customers'> | null>(
		untrack(() => (view.mode === 'create' ? (view.values.customer ?? null) : null))
	);
	let service = $state<Id<'services'> | null>(
		untrack(() => (view.mode === 'create' ? (view.values.service ?? null) : null))
	);
	let preference = $state<ProviderPreference>({ mode: 'any' });
	let fromOverride = $state<PlainDate | null>(null);
	const from = $derived(fromOverride ?? dayClock.today);
	let start = $state<Instant | null>(null);
	let repeat = $state<(typeof REPEATS)[number]>('once');
	/** The booking run this form started: none yet, following its run, or its follow failed. */
	type BookRun =
		| { readonly kind: 'idle' }
		| { readonly kind: 'running'; readonly run: string }
		| { readonly kind: 'failed'; readonly message: string };
	let bookRun = $state<BookRun>({ kind: 'idle' });
	/** `bookings_book`'s declared output, decoded where the run row hands it back as JSON. */
	const Booked = Schema.Struct({ booking: Schema.String });

	const names = $derived(
		preference.mode !== 'preferred' || preference.providers.length === 0
			? null
			: ctx.query({
					providers: {
						where: { id: { in: preference.providers } },
						fields: ['name', 'skills'],
						limit: 5
					}
				})
	);
	const chosen = $derived(
		customer === null || service === null
			? null
			: ctx.query({
					customers: {
						where: { id: { eq: customer } },
						fields: ['location'],
						limit: 1
					},
					services: {
						where: { id: { eq: service } },
						fields: ['skill', 'duration_minutes', 'active'],
						limit: 1
					}
				})
	);
	const target = $derived(chosen?.current?.customers.rows[0] ?? null);
	const chosenService = $derived(chosen?.current?.services.rows[0] ?? null);
	const horizon = $derived(bookingWindow({ from, days: 7, repeat }, zone));
	const pool = livePool(
		ctx,
		() =>
			chosen?.current !== undefined &&
			(preference.mode === 'any' || preference.providers.length > 0)
				? { from: horizon.from, to: horizon.to, spots: [target?.location ?? null] }
				: null,
		() => zone
	);
	const offered = $derived(
		pool.current === undefined || chosen?.current === undefined
			? undefined
			: bookingSlots(
					target,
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
	const ready = $derived(
		canCreate &&
			customer !== null &&
			service !== null &&
			start !== null &&
			(preference.mode === 'any' || preference.providers.length > 0) &&
			shown?.some((d) => d.starts.some((s) => s === start)) === true
	);

	const save = use_act(ctx);
	function book() {
		if (!ready || customer === null || service === null || start === null) return;
		bookRun = { kind: 'idle' };
		save.run(
			ctx.run('bookings_book', {
				customer,
				service,
				preference: preference.mode,
				...(preference.mode === 'preferred' ? { providers: [...preference.providers] } : {}),
				start,
				repeat
			}),
			{ then: ({ output }) => (bookRun = { kind: 'running', run: output.id }) }
		);
	}

	const followRun = $derived.by(() => {
		const runId = bookRun.kind === 'running' ? bookRun.run : null;
		const runs = ctx.runs;
		if (runId === null || runs === undefined) return undefined;
		return attach(() =>
			Stream.runForEach(runs('bookings_book', { where: { id: { eq: runId } }, limit: 1 }), (page) =>
				Effect.sync(() => {
					const row = page.rows[0];
					if (row?.status !== 'succeeded') return;
					const booked = Schema.decodeUnknownOption(Booked)(
						row.detail === 'full' ? row.result : undefined
					);
					bookRun = { kind: 'idle' };
					closeParent?.();
					if (Option.isSome(booked)) open_record('bookings', booked.value.booking);
				})
			).pipe(
				Effect.tapCause(Effect.logWarning),
				Effect.catch((error) =>
					Effect.sync(() => {
						bookRun = { kind: 'failed', message: error.message };
					})
				)
			)
		);
	});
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

{#snippet createFooter()}
	{#if bookRun.kind === 'failed'}
		<Alert.Root variant="destructive">
			<Alert.Title>{bookRun.message}</Alert.Title>
		</Alert.Root>
	{:else if bookRun.kind === 'running'}
		<RunStatus {ctx} automation="bookings_book" run={bookRun.run} />
	{/if}
{/snippet}

{#snippet createActions()}
	<Button variant="brand" disabled={!ready || save.pending} onclick={book}>
		{#if save.pending}<Spinner class="size-4" />{/if}{t('app.schedule.book')}
	</Button>
{/snippet}

{#if view.mode === 'create'}
	<span hidden {@attach followRun}></span>
	<RecordShell
		{ctx}
		of="bookings"
		mode="create"
		footer={createFooter}
		footer_actions={createActions}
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
					{#if view.values.customer == null}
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
								{@const providerName =
									names?.current?.providers.rows.find((r) => r.id === p)?.name ?? '—'}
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
				{#if chosen?.error || pool.error || refusedMessage}
					<Alert.Root variant="destructive">
						<Alert.Title>
							{refusedMessage ?? chosen?.error?.message ?? pool.error?.message}
						</Alert.Title>
					</Alert.Root>
				{/if}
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
				{:else if customer !== null && service !== null && !chosen?.error && !pool.error && refusedMessage === null}
					<Surface tone="subtle" padding="sm" radius="control" aria-busy="true">
						<Inline gap="sm" align="center">
							<Spinner />
							<span class="text-sm text-muted-foreground">{t('component.loading')}</span>
						</Inline>
					</Surface>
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
