<script lang="ts">
	import {
		Alert,
		Button,
		Combobox,
		EmptyState,
		FieldControl,
		format,
		SteadyLabel,
		TableSkeleton,
		TimeInput,
		use_act,
		type RecordOf
	} from '@norbital-ai/ui';
	import { DateTime, Duration } from 'effect';
	import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Cluster, Stack, Surface } from '@norbital-ai/ui/layout';
	import Countdown from '../../../../lib/Countdown.svelte';
	import SlotPicker from '../../../../lib/SlotPicker.svelte';
	import { toInstant, zoneClock } from '../../../../service/pool/io.ts';
	import {
		candidatesFor,
		closedSlot,
		rebookingSlots,
		rebookingWindow,
		type Rematch
	} from '../../../../service/matching/+service.ts';
	import { livePool } from '../../../../lib/pool.svelte.js';

	let {
		ctx,
		record
	}: {
		ctx: PageContext;
		record: RecordOf<'appointments'>;
	} = $props();

	const uid = $props.id();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const dayClock = $derived(ctx.clock('day'));
	const minuteClock = $derived(ctx.clock('minute'));
	const canUpdate = $derived(
		ctx.catalog?.scheduling_settings !== undefined &&
			ctx.catalog?.appointments?.update !== undefined
	);

	const booking = $derived(
		ctx.query.bookings({
			name: 'board',
			where: { id: { eq: record.booking } },
			limit: 1,
			omit: ['appointments']
		})
	);
	const absent = $derived(
		record.unavailable_provider === null
			? null
			: ctx.query.providers({
					name: 'board',
					where: { id: { eq: record.unavailable_provider } },
					limit: 1
				})
	);
	const contextError = $derived(booking.error ?? absent?.error);
	const bookingInfo = $derived(booking.current?.rows[0]);
	const absentName = $derived(absent?.current?.rows[0]?.name ?? null);

	const closed = $derived(closedSlot(record.slot));
	const rematch = $derived<Rematch | undefined>(
		closed === null
			? undefined
			: {
					id: record.id,
					slot: closed,
					skill: record.skill,
					location: record.location,
					provider: record.provider,
					unavailable_provider: record.unavailable_provider
				}
	);

	type RecoveryTiming =
		| { readonly mode: 'current' }
		| {
				readonly mode: 'other_time';
				readonly fromOverride: PlainDate | null;
				readonly picked: Instant | null;
		  };

	let timing = $state<RecoveryTiming>({ mode: 'current' });
	let chosen = $state<Id<'providers'> | null>(null);
	const from = $derived(
		(timing.mode === 'other_time' ? timing.fromOverride : null) ?? dayClock.today
	);
	const start = $derived(timing.mode === 'other_time' ? timing.picked : record.slot.start);
	const fortnight = $derived(Array.from({ length: 14 }, (_, i) => PlainDate.addDays(from, i)));

	const pool = livePool(
		ctx,
		() => {
			if (!canUpdate || rematch === undefined) return null;
			return timing.mode === 'other_time'
				? rebookingWindow(from, 14, zoneClock(zone))
				: { from: record.slot.start, to: record.slot.start };
		},
		() => (rematch === undefined ? null : [rematch.location]),
		() => zone
	);

	const dayFloor = $derived(
		toInstant(DateTime.makeZonedUnsafe(dayClock.today, { timeZone: zone, adjustForTimeZone: true }))
	);
	const days = $derived(
		timing.mode !== 'other_time' || rematch === undefined || pool.current === undefined
			? undefined
			: rebookingSlots(rematch, fortnight, pool.current, zoneClock(zone), dayFloor)
	);
	const candidates = $derived(
		rematch === undefined || start === null || pool.current === undefined
			? undefined
			: candidatesFor(
					rematch,
					timing.mode === 'other_time' ? start : undefined,
					pool.current,
					zoneClock(zone)
				)
	);
	const best = $derived(
		candidates?.find((c) => c.provider === chosen) ??
			(timing.mode === 'current'
				? candidates?.find((c) => c.provider === record.proposed_provider)
				: undefined) ??
			candidates?.[0]
	);

	const durationMinutes = $derived(
		closed === null
			? 60
			: Duration.toMinutes(
					DateTime.distance(DateTime.makeUnsafe(closed.start), DateTime.makeUnsafe(closed.end))
				)
	);
	const startInPast = $derived(
		start === null ||
			DateTime.isLessThanOrEqualTo(DateTime.makeUnsafe(start), DateTime.makeUnsafe(minuteClock.now))
	);

	const save = use_act(ctx);

	function approve() {
		if (!canUpdate || start === null || best === undefined || startInPast) return;
		save.run(
			ctx.run('appointments_rebook', { targets: [record.id], start, provider: best.provider })
		);
	}
	const refresh = () => {
		if (!canUpdate) return;
		save.run(ctx.run('appointments_recommend', { targets: [record.id] }), {
			then: () => (chosen = null)
		});
	};
	const reportUnavailable = () => {
		if (!canUpdate) return;
		save.run(ctx.run('appointments_answer_shift', { targets: [record.id], answer: 'declined' }));
	};
</script>

<Stack gap="lg">
	{#if contextError}
		<Alert.Root variant="destructive">
			<Alert.Title>{contextError.message}</Alert.Title>
		</Alert.Root>
	{/if}

	<Surface tone="subtle" padding="md" radius="control">
		<Stack gap="xs">
			<p class="text-heading">
				{bookingInfo?.customer?.name ?? '—'} · {bookingInfo?.service?.name ?? '—'}
			</p>
			<p class="text-body">
				{format({ kind: 'instant' }, record.slot.start, { locale: ctx.locale, zone })} · {record.address}
			</p>
			<Countdown {ctx} start={record.slot.start} />
			{#if absentName !== null}
				<p class="text-body text-muted-foreground">
					{t('app.recovery.absent', { name: absentName })}
				</p>
			{/if}
		</Stack>
	</Surface>

	{#if record.status === 'scheduled' && canUpdate}
		{#if timing.mode === 'other_time'}
			<Stack gap="sm">
				<FieldControl id={`${uid}-from`} label={t('app.recovery.from')}>
					<TimeInput
						{ctx}
						id={`${uid}-from`}
						value={from}
						on_change={(d: string | null) => {
							timing = {
								mode: 'other_time',
								fromOverride: d === null ? null : (PlainDate.parse(d) ?? null),
								picked: null
							};
							chosen = null;
						}}
					/>
				</FieldControl>
				{#if pool.error}
					<Alert.Root variant="destructive">
						<Alert.Title>{pool.error.message}</Alert.Title>
					</Alert.Root>
				{:else if days === undefined}
					<TableSkeleton />
				{:else}
					<SlotPicker
						{days}
						minutes={durationMinutes}
						value={timing.picked}
						after={minuteClock.now}
						locale={ctx.locale}
						{zone}
						onPick={(s) => {
							if (timing.mode === 'other_time')
								timing = {
									...timing,
									picked: s === null ? null : (Instant.parse(s) ?? null)
								};
							chosen = null;
						}}
						{t}
					/>
				{/if}
				<p class="text-meta text-muted-foreground">{t('app.recovery.date_change')}</p>
			</Stack>
		{/if}

		{#if pool.error && timing.mode === 'current'}
			<Alert.Root variant="destructive">
				<Alert.Title>{pool.error.message}</Alert.Title>
			</Alert.Root>
		{:else if candidates === undefined && start !== null}
			<TableSkeleton />
		{:else if best !== undefined}
			<Stack gap="sm">
				<FieldControl id={`${uid}-replacement`} label={t('app.recovery.recommended')}>
					<Combobox
						id={`${uid}-replacement`}
						value={chosen ?? best.provider}
						options={(candidates ?? []).map((c) => ({
							value: c.provider,
							label: c.name
						}))}
						on_change={(id) => {
							if (id !== null) chosen = id;
						}}
					/>
				</FieldControl>
				<p class="text-meta tabular-nums text-muted-foreground">
					{t('app.recovery.metrics', { drive: best.drive_minutes, hours: best.week_hours })}
				</p>
				<p class="text-meta text-muted-foreground">{t('app.recovery.planning')}</p>
				{#if startInPast}
					<p class="text-meta text-tone-warning-text">{t('app.recovery.past_slot')}</p>
				{/if}
				<Cluster gap="sm">
					<Button
						variant="brand"
						disabled={save.pending || startInPast}
						{...startInPast ? { disabled_message: t('app.recovery.past_slot') } : {}}
						onclick={approve}
					>
						<SteadyLabel
							text={save.pending
								? t('component.loading')
								: t('app.recovery.approve', { name: best.name })}
							other={t('app.recovery.approve', { name: best.name })}
						/>
					</Button>
				</Cluster>
			</Stack>
		{:else if start !== null}
			<EmptyState variant="inset" title={t('app.recovery.no_match')} />
		{/if}

		<Cluster gap="sm">
			<Button variant="outline" disabled={save.pending} onclick={refresh}>
				{t('app.recovery.refresh')}
			</Button>
			<Button
				variant="ghost"
				disabled={save.pending}
				onclick={() => {
					timing =
						timing.mode === 'current'
							? { mode: 'other_time', fromOverride: null, picked: null }
							: { mode: 'current' };
					chosen = null;
				}}
			>
				{t(
					timing.mode === 'other_time'
						? 'app.recovery.back_to_current_time'
						: 'app.recovery.other_time'
				)}
			</Button>
			{#if record.provider !== null}
				<Button variant="outline" disabled={save.pending} onclick={reportUnavailable}>
					{t('app.recovery.report_absence')}
				</Button>
			{/if}
		</Cluster>

		<p class="text-caption">{t('app.recovery.scope')}</p>
	{/if}
</Stack>
