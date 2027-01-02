<script lang="ts">
	import { everyPage, type AppPageContext, type PageContext } from '@norbital-ai/fuselage/page';
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import {
		Alert,
		Badge,
		Button,
		EmptyState,
		FieldControl,
		Icon,
		Sheet,
		StateBadge,
		SteadyLabel,
		TableSkeleton,
		Textarea,
		TimeInput,
		Timeline,
		type TimelineEntry,
		use_act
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
	import { DateTime, Duration } from 'effect';
	import { epochMs } from '../../service/pool/+service.ts';
	import { formatInstant, toInstant } from '../../service/pool/io.ts';
	import { DEFAULTS, driveMinutes, type Point } from '../../service/matching/+service.ts';
	import { providerLocation } from '../../lib/provider-location.svelte.js';

	let { ctx }: { ctx: AppPageContext<'provider', 'today'> } = $props();
	const uid = $props.id();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const actor = $derived(ctx.actor);
	const dayClock = $derived(ctx.clock('day'));
	const minuteClock = $derived(ctx.clock('minute'));
	const today = $derived(dayClock.today);
	const updateAppointmentCtx = $derived(
		ctx.with({
			update: { appointments: ['status', 'completion_notes'] },
			run: ['appointments_answer_shift']
		})
	);

	const statusWord = (value: 'in_progress' | 'completed') =>
		ctx.t(`models.appointments.fields.status.${value}`);

	let dayOverride = $state<PlainDate | null>(null);
	const selectedDay = $derived(dayOverride ?? today);
	const span = $derived({
		start: toInstant(
			DateTime.makeZonedUnsafe(selectedDay, { timeZone: zone, adjustForTimeZone: true })
		),
		end: toInstant(
			DateTime.add(
				DateTime.makeZonedUnsafe(selectedDay, { timeZone: zone, adjustForTimeZone: true }),
				{ days: 1 }
			)
		)
	});

	const me = $derived(
		actor?.kind === 'member'
			? ctx.query.providers({
					name: 'provider',
					where: { user: { eq: actor.id } },
					limit: 1
				})
			: null
	);
	const settings = $derived(
		actor?.kind === 'member' ? ctx.query.scheduling_settings({ name: 'provider', limit: 1 }) : null
	);
	const visits = $derived.by(() => {
		if (actor?.kind !== 'member') return null;
		const user = actor.id;
		return everyPage((after) =>
			ctx.query.appointments({
				name: 'provider',
				where: {
					provider: { is: { user: { eq: user } } },
					status: { ne: 'cancelled' },
					slot: { overlaps: span }
				},
				limit: 50,
				after,
				omit: ['provider', 'unavailable_provider']
			})
		);
	});
	const off = $derived(
		actor?.kind === 'member'
			? ctx.query.provider_time_off({
					name: 'default',
					where: {
						provider: { is: { user: { eq: actor.id } } },
						period: { overlaps: { from: selectedDay, to: selectedDay } }
					},
					limit: 1
				})
			: null
	);
	const failure = $derived(me?.error ?? settings?.error ?? visits?.error ?? off?.error);
	const loaded = $derived(
		me?.current !== undefined &&
			settings?.current !== undefined &&
			visits?.current !== undefined &&
			off?.current !== undefined
	);

	const provider = $derived(me?.current?.rows[0]);
	const etaLimit = $derived(
		settings?.current?.rows[0]?.eta_limit_minutes ?? DEFAULTS.eta_limit_minutes
	);
	const away = $derived((off?.current?.rows.length ?? 0) > 0);
	const route = $derived(
		[...(visits?.current ?? [])].sort((a, b) => epochMs(a.slot.start) - epochMs(b.slot.start))
	);
	const appointments = $derived(route.filter((a) => a.status !== 'completed'));
	const current = $derived(appointments.find((a) => a.status === 'in_progress'));
	const upcoming = $derived(appointments.filter((a) => a.status === 'scheduled'));
	const focusStop = $derived(current ?? upcoming[0]);
	const asked = $derived(upcoming.find((a) => a.shift_check === 'asked') ?? upcoming[0]);
	const askedActive = $derived(
		asked !== undefined &&
			asked.slot.end !== null &&
			DateTime.isGreaterThan(
				DateTime.makeUnsafe(asked.slot.end),
				DateTime.makeUnsafe(minuteClock.now)
			)
	);

	const MAX_MAPS_STOPS = 10;
	const routeStops = $derived(appointments.slice(0, MAX_MAPS_STOPS));
	const routeTruncated = $derived(appointments.length > MAX_MAPS_STOPS);
	const routeUrl = $derived.by(() => {
		const last = routeStops.at(-1);
		if (last === undefined) return null;
		const place = (a: (typeof routeStops)[number]) =>
			a.location === null ? a.address : `${a.location.lat},${a.location.lng}`;
		const params = new URLSearchParams({
			api: '1',
			travelmode: 'driving',
			destination: place(last)
		});
		if (routeStops.length > 1)
			params.set('waypoints', routeStops.slice(0, -1).map(place).join('|'));
		return `https://www.google.com/maps/dir/?${params}`;
	});
	const here = $derived(providerLocation.here);

	const save = use_act(ctx);
	let completing = $state<{
		readonly appointment: (typeof appointments)[number];
		notes: string;
	} | null>(null);

	const confirmShift = (id: Id<'appointments'>) =>
		save.run(ctx.run('appointments_answer_shift', { targets: [id], answer: 'confirmed' }));
	const declineShift = (id: Id<'appointments'>) =>
		save.run(ctx.run('appointments_answer_shift', { targets: [id], answer: 'declined' }));
	const start = (a: { readonly id: Id<'appointments'>; readonly revision: number }) =>
		save.run(
			ctx.update.appointments([
				{ target: { id: a.id, revision: a.revision }, set: { status: 'in_progress' } }
			])
		);
	function complete() {
		if (completing === null) return;
		const draft = completing;
		const row = appointments.find((a) => a.id === draft.appointment.id) ?? draft.appointment;
		const completionNotes = draft.notes.trim();
		save.run(
			ctx.update.appointments([
				{
					target: { id: row.id, revision: row.revision },
					set: {
						status: 'completed',
						...(completionNotes === '' ? {} : { completion_notes: completionNotes })
					}
				}
			]),
			{
				then: (outcome) => {
					if (outcome.kind !== 'committed') return;
					completing = null;
				}
			}
		);
	}

	const clockTime = (iso: string) =>
		formatInstant(iso, zone, { hour: 'numeric', minute: '2-digit' }, ctx.locale);
	const dateLine = (iso: string) =>
		formatInstant(iso, zone, { weekday: 'long', day: 'numeric', month: 'short' }, ctx.locale);
	const isToday = $derived(selectedDay === today);
	const eta = (to: Point | null) => (here === null || to === null ? null : driveMinutes(here, to));
	const directions = (a: (typeof appointments)[number]) =>
		a.location === null
			? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a.address)}`
			: `https://www.google.com/maps/dir/?api=1&destination=${a.location.lat},${a.location.lng}`;

	const spareMinutes = (
		prev: (typeof route)[number] | undefined,
		next: (typeof route)[number]
	): number => {
		if (prev === undefined || prev.slot.end === null) return 0;
		const gap = Math.round(
			Duration.toMinutes(
				DateTime.distance(DateTime.makeUnsafe(prev.slot.end), DateTime.makeUnsafe(next.slot.start))
			)
		);
		return Math.max(0, gap - driveMinutes(prev.location, next.location));
	};

	type RouteEntry = TimelineEntry & {
		readonly appointment: (typeof route)[number];
		readonly stopState: 'done' | 'now' | 'next' | 'later';
		readonly legLine: string | null;
	};

	const routeEntries = $derived<RouteEntry[]>(
		route.map((a, i) => {
			const prev = i > 0 ? route[i - 1] : undefined;
			const stopState: RouteEntry['stopState'] =
				a.status === 'completed'
					? 'done'
					: a.status === 'in_progress'
						? 'now'
						: a.id === upcoming[0]?.id
							? 'next'
							: 'later';
			return {
				key: a.id,
				appointment: a,
				stopState,
				legLine:
					prev === undefined
						? null
						: `${t('app.provider.timeline_drive', { minutes: driveMinutes(prev.location, a.location) })} · ${t('app.provider.timeline_spare', { minutes: spareMinutes(prev, a) })}`,
				icon:
					stopState === 'done'
						? 'lucide:check'
						: stopState === 'now'
							? 'lucide:play'
							: 'lucide:map-pin',
				tone:
					stopState === 'done'
						? 'success'
						: stopState === 'now' || stopState === 'next'
							? 'brand'
							: 'default',
				...(stopState === 'now' || stopState === 'next'
					? { status: 'active' as const }
					: stopState === 'later'
						? { status: 'future' as const }
						: {}),
				title: `${clockTime(a.slot.start)} – ${a.slot.end === null ? '—' : clockTime(a.slot.end)}`,
				line:
					stopState === 'done'
						? [a.address]
						: [`${a.booking?.customer?.name ?? ''} · ${a.booking?.service?.name ?? ''}`]
			};
		})
	);
</script>

{#snippet sharingLine()}
	<Inline gap="sm" align="center">
		<span class="size-2 shrink-0 rounded-full bg-tone-success-text"></span>
		<p class="text-meta text-muted-foreground">{t('app.provider.sharing_on')}</p>
	</Inline>
{/snippet}

{#snippet appointmentCard(a: (typeof appointments)[number], next: boolean)}
	{@const minutes = eta(a.location)}
	<Surface tone="card" padding="md" radius="control">
		<Stack gap="sm">
			<Cluster gap="xs" justify="between" align="center">
				<p class="text-subhead tabular-nums">
					{clockTime(a.slot.start)} – {a.slot.end === null ? '—' : clockTime(a.slot.end)}
				</p>
				{#if a.status === 'in_progress'}
					<StateBadge {ctx} state="in_progress" label={statusWord('in_progress')} />
				{:else if next && isToday && minutes !== null}
					<Badge variant={minutes > etaLimit ? 'warning' : 'success'}>
						{t('app.provider.minutes_away', { minutes })}
					</Badge>
				{/if}
			</Cluster>
			{#if !isToday}
				<p class="text-meta">{dateLine(a.slot.start)}</p>
			{/if}
			{#if next && a.shift_check === 'confirmed'}
				<p class="text-meta">{t('app.provider.day_confirmed')}</p>
			{/if}
			<Stack gap="xs">
				<p class="text-label">
					{a.booking?.customer?.name ?? ''} · {a.booking?.service?.name ?? ''}
				</p>
				<p class="text-body text-muted-foreground">{a.address}</p>
				{#if a.booking?.notes}
					<p class="text-body">{a.booking.notes}</p>
				{/if}
			</Stack>
			<Cluster gap="sm">
				<Button variant="outline" href={directions(a)} target="_blank" rel="noopener">
					<Icon name="lucide:navigation" />
					{t('app.provider.directions')}
				</Button>
				{#if a.booking?.customer?.phone}
					<Button variant="outline" href={`tel:${a.booking.customer.phone}`}>
						<Icon name="lucide:phone" />
						{t('app.provider.call_customer')}
					</Button>
				{/if}
			</Cluster>
			{#if updateAppointmentCtx}
				{#if a.status === 'in_progress'}
					<Button
						variant="brand"
						size="lg"
						disabled={save.pending}
						onclick={() => (completing = { appointment: a, notes: '' })}
					>
						{t('app.provider.complete')}
					</Button>
				{:else if next && current === undefined && isToday}
					<Button variant="brand" size="lg" disabled={save.pending} onclick={() => start(a)}>
						<SteadyLabel
							text={save.pending ? t('component.loading') : t('app.provider.start')}
							other={t('app.provider.start')}
						/>
					</Button>
				{/if}
			{/if}
		</Stack>
	</Surface>
{/snippet}

{#snippet routeItem(entry: RouteEntry)}
	<Stack gap="xs">
		{#if entry.legLine !== null}
			<p class="text-caption">{entry.legLine}</p>
		{/if}
		{#if entry.stopState === 'done'}
			<Cluster justify="between" gap="sm" align="center">
				<p class="text-body text-muted-foreground">{entry.appointment.address}</p>
				<StateBadge {ctx} state="completed" label={statusWord('completed')} />
			</Cluster>
		{:else}
			{@render appointmentCard(entry.appointment, entry.stopState === 'next')}
		{/if}
	</Stack>
{/snippet}

{#snippet completeFooter()}
	<Button variant="brand" size="lg" class="w-full" disabled={save.pending} onclick={complete}>
		<SteadyLabel
			text={save.pending ? t('component.loading') : t('app.provider.mark_complete')}
			other={t('app.provider.mark_complete')}
		/>
	</Button>
{/snippet}

<AppShell
	icon="lucide:sun"
	title={t('app.provider.today_title')}
	description={t('app.provider.today_description')}
	variant="full"
>
	<Scroll name="today" size="fill" inset>
		<Center measure="reading">
			<Stack gap="lg">
				<Cluster justify="between" align="center" gap="sm">
					{#if provider}
						<h2 class="text-heading">{t('app.provider.greeting', { name: provider.name })}</h2>
					{:else}
						<span class="text-heading">{t('app.provider.today_title')}</span>
					{/if}
					<FieldControl
						id={`${uid}-date`}
						label={t('app.provider.date')}
						dense
						{@attach ctx.ui.landmarks?.anchor('day')}
					>
						<TimeInput
							{ctx}
							id={`${uid}-date`}
							value={selectedDay}
							on_change={(day: string | null) =>
								(dayOverride = day === null ? null : (PlainDate.parse(day) ?? null))}
						/>
					</FieldControl>
				</Cluster>

				{#if failure}
					<Alert.Root variant="destructive">
						<Alert.Title>{failure.message}</Alert.Title>
					</Alert.Root>
				{:else if actor?.kind === 'member' && !loaded}
					<TableSkeleton />
				{:else if actor?.kind === 'member' && provider === undefined}
					<EmptyState title={t('app.provider.not_a_provider')} />
				{/if}

				{#if provider !== undefined && loaded}
					{#if away}
						<Surface tone="subtle" padding="md" radius="control" role="status">
							<p class="text-label">{t('app.provider.away_today')}</p>
						</Surface>
					{:else if asked?.shift_check === 'declined'}
						<Surface tone="subtle" padding="md" radius="control" role="status">
							<p class="text-label">{t('app.provider.declined')}</p>
						</Surface>
					{:else if asked && askedActive && updateAppointmentCtx}
						<Surface
							tone="subtle"
							padding="md"
							radius="control"
							{@attach ctx.ui.landmarks?.anchor('shift')}
						>
							<Stack gap="sm">
								<p class="text-heading">
									{t(
										asked.shift_check === 'confirmed'
											? 'app.provider.day_confirmed'
											: 'app.provider.confirm_title'
									)}
								</p>
								{#if asked.shift_check !== 'confirmed'}
									<p class="text-body text-muted-foreground">
										{t('app.provider.confirm_body', { time: clockTime(asked.slot.start) })}
									</p>
								{/if}
								<Cluster gap="sm">
									{#if asked.shift_check !== 'confirmed'}
										<Button disabled={save.pending} onclick={() => confirmShift(asked.id)}>
											{t('app.provider.confirm_shift')}
										</Button>
									{/if}
									<Button
										variant="outline"
										disabled={save.pending}
										onclick={() => declineShift(asked.id)}
									>
										{t('app.provider.decline_shift')}
									</Button>
								</Cluster>
							</Stack>
						</Surface>
					{/if}

					{#if focusStop !== undefined && !away}
						<Stack gap="sm">
							<p class="text-overline">
								{focusStop.status === 'in_progress'
									? t('app.provider.in_progress_now')
									: t('app.provider.up_next')}
							</p>
							{@render appointmentCard(focusStop, focusStop.id === upcoming[0]?.id)}
						</Stack>
					{/if}

					{#if here !== null}
						{@render sharingLine()}
					{:else if providerLocation.state === 'denied' || providerLocation.state === 'unavailable'}
						<p role="alert" class="text-meta text-destructive">
							{t('app.provider.location_error')}
						</p>
					{:else}
						<p role="status" class="text-meta text-muted-foreground">
							{providerLocation.state === 'paused'
								? t('app.provider.sharing_paused')
								: t('app.provider.locating')}
						</p>
					{/if}

					<Stack gap="md" {@attach ctx.ui.landmarks?.anchor('route')}>
						<Cluster justify="between" align="center" gap="sm">
							<h2 class="text-heading">{t('app.provider.route_title')}</h2>
							{#if routeUrl}
								<Button variant="outline" href={routeUrl} target="_blank" rel="noopener">
									<Icon name="lucide:map" />
									{t('app.provider.route_start')}
								</Button>
							{/if}
						</Cluster>
						<p class="text-body text-muted-foreground">{t('app.provider.route_description')}</p>
						{#if routeTruncated}
							<p class="text-caption">{t('app.provider.route_truncated')}</p>
						{/if}

						<Timeline entries={routeEntries} label={t('app.provider.route_title')} item={routeItem}>
							{#snippet empty()}
								<EmptyState variant="inset" title={t('app.provider.route_empty')} />
							{/snippet}
						</Timeline>
					</Stack>
				{/if}
			</Stack>
		</Center>
	</Scroll>
</AppShell>

<Sheet
	open={completing !== null}
	on_open_change={(o) => {
		if (!o) completing = null;
	}}
	title={t('app.provider.complete_title')}
	footer={completing !== null ? completeFooter : undefined}
>
	{#if completing}
		<Stack gap="md">
			<p class="text-body text-muted-foreground">
				{completing.appointment.booking?.customer?.name ?? ''} · {completing.appointment.address}
			</p>
			<FieldControl id={`${uid}-notes`} label={t('app.provider.notes')} wide>
				<Textarea
					id={`${uid}-notes`}
					rows={4}
					enterkeyhint="done"
					value={completing.notes}
					oninput={(e: Event & { currentTarget: HTMLTextAreaElement }) => {
						if (completing !== null) completing.notes = e.currentTarget.value;
					}}
					placeholder={t('app.provider.notes_hint')}
				/>
			</FieldControl>
		</Stack>
	{/if}
</Sheet>
