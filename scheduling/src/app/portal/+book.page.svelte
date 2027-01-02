<script lang="ts">
	import { DateTime } from 'effect';
	import {
		Alert,
		Badge,
		Button,
		Combobox,
		download_blob,
		EmptyState,
		FieldControl,
		format,
		Icon,
		Input,
		PhoneVerify,
		PointInput,
		Section,
		Spinner,
		SteadyLabel,
		TableSkeleton,
		Textarea,
		type Point,
		use_act
	} from '@norbital-ai/ui';
	import { create_radio_group } from '@norbital-ai/ui/behaviors';
	import { Instant, type Id } from '@norbital-ai/fuselage';
	import {
		everyPage,
		type AppPageContext,
		type PublicPageContext
	} from '@norbital-ai/fuselage/page';
	import {
		AppShell,
		Bound,
		Center,
		Cluster,
		Grid,
		Scroll,
		Stack,
		Surface
	} from '@norbital-ai/ui/layout';
	import SlotPicker from '../../lib/SlotPicker.svelte';
	import { epochMs } from '../../service/pool/+service.ts';
	import { formatCalendarDate } from '../../service/pool/io.ts';
	import { normalizeSkill, REPEATS } from '../../service/matching/+service.ts';

	let { ctx }: { ctx: AppPageContext<'portal', 'book'> } = $props();
	const uid = $props.id();
	const t = (...args: Parameters<PublicPageContext['t']>) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const access = $derived(
		ctx.match({
			customer: ['admin', 'customer'],
			visitor: ['portal_visitor']
		})
	);
	const customerCtx = $derived(access.kind === 'customer' ? access.ctx : null);
	const visitorCtx = $derived(access.kind === 'visitor' ? access.ctx : null);
	const me = $derived(
		customerCtx !== null && customerCtx.actor?.kind === 'member' ? customerCtx.actor : null
	);
	const repeatWord = (value: (typeof REPEATS)[number]) =>
		ctx.t(`models.bookings.fields.repeat.${value}`);
	const STEPS = ['details', 'time', 'done'] as const;

	const catalog = $derived(
		visitorCtx === null
			? null
			: everyPage((after) =>
					visitorCtx.query.services({ name: 'portal', order_by: { name: 'asc' }, limit: 50, after })
				)
	);
	const openings = $derived(
		visitorCtx === null
			? null
			: everyPage((after) =>
					visitorCtx.query.openings({ name: 'portal', order_by: { day: 'asc' }, limit: 500, after })
				)
	);
	const catalogRows = $derived(catalog?.current);
	const openingRows = $derived(openings?.current);
	const openingSummary = $derived.by(() => {
		const by = new Map<Id<'services'>, { count: number; nextDay: string | null }>();
		for (const row of openingRows ?? []) {
			if (row.starts.length === 0) continue;
			const cur = by.get(row.service);
			if (cur === undefined) by.set(row.service, { count: row.starts.length, nextDay: row.day });
			else cur.count += row.starts.length;
		}
		return by;
	});

	const customers = $derived(
		customerCtx === null ? null : customerCtx.query.customers({ name: 'customer', limit: 1 })
	);
	const services = $derived(
		customerCtx === null
			? null
			: everyPage((after) =>
					customerCtx.query.services({
						name: 'customer',
						order_by: { name: 'asc' },
						limit: 50,
						after,
						omit: ['category', 'price']
					})
				)
	);
	const providers = $derived(
		customerCtx === null
			? null
			: everyPage((after) => customerCtx.query.providers({ name: 'customer', limit: 100, after }))
	);
	const serviceRows = $derived(services?.current);
	const providerRows = $derived(providers?.current);
	const failure = $derived(customers?.error ?? services?.error ?? providers?.error);
	const known = $derived(customers?.current?.rows[0]);

	let service = $state<Id<'services'> | null>(null);
	let verifySection = $state<HTMLElement | null>(null);
	const selectedCatalog = $derived(catalogRows?.find((item) => item.id === service));
	const serviceGroup = create_radio_group({
		items: () => (catalogRows ?? []).map((item) => item.id),
		value: () => service ?? undefined,
		on_change: (next) => {
			const match = catalogRows?.find((item) => item.id === next);
			if (match !== undefined) {
				service = match.id;
				verifySection?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
			}
		},
		orientation: 'both'
	});
	type LocationOverride =
		{ readonly _tag: 'inherit' } | { readonly _tag: 'set'; readonly value: Point | null };
	type ProviderChoice =
		{ readonly kind: 'any' } | { readonly kind: 'preferred'; readonly provider: Id<'providers'> };
	type WizardStep =
		| { readonly _tag: 'details' }
		| {
				readonly _tag: 'time';
				readonly quote: Id<'availability_requests'>;
				readonly starts: readonly string[];
				readonly estimated: boolean;
				readonly start: string | null;
		  }
		| { readonly _tag: 'done'; readonly request: Id<'booking_requests'> };

	let nameOverride = $state<string | null>(null);
	let emailOverride = $state<string | null>(null);
	let addressOverride = $state<string | null>(null);
	let locationOverride = $state<LocationOverride>({ _tag: 'inherit' });
	const name = $derived(nameOverride ?? known?.name ?? '');
	const email = $derived(emailOverride ?? known?.email ?? '');
	const address = $derived(addressOverride ?? known?.address ?? '');
	const location = $derived<Point | null>(
		locationOverride._tag === 'inherit' ? (known?.location ?? null) : locationOverride.value
	);

	let repeat = $state<(typeof REPEATS)[number]>('once');
	let notes = $state('');
	let providerChoice = $state<ProviderChoice>({ kind: 'any' });
	let wizard = $state<WizardStep>({ _tag: 'details' });

	function changeAddress(next: string | null) {
		const trimmed = next ?? '';
		if (locationOverride._tag === 'inherit' && trimmed !== (known?.address ?? ''))
			locationOverride = { _tag: 'set', value: null };
		addressOverride = trimmed;
	}

	const days = $derived.by(() => {
		const by = new Map<string, string[]>();
		for (const s of wizard._tag === 'time' ? wizard.starts : []) {
			const day = DateTime.formatIsoDate(DateTime.makeZonedUnsafe(s, { timeZone: zone }));
			by.set(day, [...(by.get(day) ?? []), s]);
		}
		return [...by].map(([day, starts]) => ({ day, starts }));
	});

	const settled = $derived(
		customerCtx === null || wizard._tag !== 'done'
			? null
			: customerCtx.query.booking_requests({
					name: 'customer',
					where: { id: { eq: wizard.request } },
					limit: 1
				})
	);
	const settledRow = $derived(settled?.current?.rows[0]);
	const firstAppointment = $derived(
		[...(settledRow?.booking?.appointments ?? [])].sort(
			(a, b) => epochMs(a.slot.start) - epochMs(b.slot.start)
		)[0]
	);
	const chosen = $derived(serviceRows?.find((s) => s.id === service));
	const eligibleProviders = $derived.by(() => {
		const all = providerRows ?? [];
		if (chosen === undefined) return all;
		const want = normalizeSkill(chosen.skill);
		return all.filter((p) => p.skills.some((s) => normalizeSkill(s) === want));
	});
	const mismatch = $derived.by(() => {
		const choice = providerChoice;
		return (
			choice.kind === 'preferred' &&
			chosen !== undefined &&
			!eligibleProviders.some((p) => p.id === choice.provider)
		);
	});

	const summary = $derived.by(() => {
		const r = settledRow;
		if (r == null) return [];
		const appt = firstAppointment;
		return [
			{ icon: 'lucide:briefcase', label: t('app.portal.row_service'), value: chosen?.name ?? '' },
			{
				icon: 'lucide:calendar-clock',
				label: t('app.portal.row_when'),
				value: format(
					{ kind: 'period', of: 'instant' },
					appt?.slot ?? {
						start: r.start,
						end: DateTime.formatIso(
							DateTime.add(DateTime.makeUnsafe(r.start), {
								minutes: chosen?.duration_minutes ?? 60
							})
						)
					},
					{ locale: ctx.locale, zone }
				)
			},
			{
				icon: 'lucide:repeat',
				label: t('app.portal.row_repeat'),
				value: repeatWord(repeat)
			},
			{ icon: 'lucide:map-pin', label: t('app.portal.row_where'), value: address },
			...(r.status === 'booked' && appt?.provider
				? [
						{
							icon: 'lucide:user-round-check',
							label: t('app.portal.row_provider'),
							value: appt.provider.name
						}
					]
				: []),
			{ icon: 'lucide:hash', label: t('app.portal.row_reference'), value: r.number }
		];
	});

	function addToCalendar(reference: string) {
		const slot = firstAppointment?.slot;
		if (slot == null) return;
		const end =
			slot.end ??
			DateTime.formatIso(
				DateTime.add(DateTime.makeUnsafe(slot.start), { minutes: chosen?.duration_minutes ?? 60 })
			);
		const stamp = DateTime.formatIso(DateTime.nowUnsafe()).replace(/[-:]|\.\d{3}/g, '');
		const ics = [
			'BEGIN:VCALENDAR',
			'VERSION:2.0',
			'PRODID:-//booking portal//EN',
			'BEGIN:VEVENT',
			`UID:${reference}@portal`,
			`DTSTAMP:${stamp}`,
			`DTSTART:${slot.start.replace(/[-:]|\.\d{3}/g, '')}`,
			`DTEND:${end.replace(/[-:]|\.\d{3}/g, '')}`,
			`SUMMARY:${chosen?.name ?? ''}`,
			`LOCATION:${address.replace(/[,;]/g, (c) => `\\${c}`)}`,
			`DESCRIPTION:${reference}`,
			'END:VEVENT',
			'END:VCALENDAR'
		].join('\r\n');
		download_blob(ics, { name: `${reference}.ics`, mime: 'text/calendar' });
	}

	const ready = $derived(
		me !== null && service !== null && name.trim() !== '' && address.trim() !== '' && !mismatch
	);
	const quoting = use_act(ctx);
	const save = use_act(ctx);

	function chooseTime() {
		if (!ready || customerCtx === null || service === null || quoting.pending) return;
		quoting.run(
			customerCtx.run('portal_quote', {
				service,
				address: address.trim(),
				location,
				provider: providerChoice.kind === 'preferred' ? providerChoice.provider : null,
				repeat
			}),
			{
				saved: t('app.portal.times_updated'),
				then: (quote) => {
					wizard = { _tag: 'time', ...quote, start: null };
				}
			}
		);
	}

	function confirm() {
		if (wizard._tag !== 'time' || customerCtx === null) return;
		const phone = me?.phone;
		const selectedService = service;
		const selectedStart = wizard.start === null ? undefined : Instant.parse(wizard.start);
		const availability = wizard.quote;
		if (phone == null || selectedService === null || selectedStart === undefined) return;
		const trimmedEmail = email.trim();
		save.run(
			customerCtx.create.booking_requests([
				{
					availability,
					name: name.trim(),
					phone,
					...(trimmedEmail === '' ? {} : { email: trimmedEmail }),
					address: address.trim(),
					service: selectedService,
					start: selectedStart,
					repeat,
					...(notes.trim() === '' ? {} : { notes: notes.trim() })
				}
			]),
			{
				then: (outcome) => {
					const record =
						outcome.kind === 'committed'
							? outcome.records.find((r) => r.model === 'booking_requests')
							: undefined;
					if (record === undefined) return;
					wizard = { _tag: 'done', request: record.id };
				}
			}
		);
	}

	function again() {
		wizard = { _tag: 'details' };
	}
</script>

<AppShell
	icon="lucide:calendar-heart"
	title={t('app.portal.tab_book')}
	description={t('app.portal.description')}
	variant="full"
>
	<Scroll name="portal-book" size="fill" inset>
		<Center measure="reading">
			<Stack gap="lg">
				<Surface as="header" tone="subtle" padding="sm" radius="control">
					<Stack gap="sm">
						<p class="text-meta text-muted-foreground" data-portal-org>{ctx.org.name}</p>
						<Cluster as="ol" gap="sm" class="text-meta" aria-label={t('app.portal.title')}>
							{#each STEPS as s, i (s)}
								<li
									aria-current={wizard._tag === s ? 'step' : undefined}
									class={wizard._tag === s ? 'text-label' : 'text-muted-foreground'}
								>
									{i + 1}. {t(`app.portal.step_${s}`)}
								</li>
							{/each}
						</Cluster>
					</Stack>
				</Surface>

				{#if wizard._tag === 'details'}
					{#if customerCtx === null}
						<Stack gap="lg">
							{#if catalog?.error || openings?.error}
								<Alert.Root variant="destructive">
									<Alert.Title>{(catalog?.error ?? openings?.error)?.message}</Alert.Title>
								</Alert.Root>
							{:else if catalogRows === undefined || openingRows === undefined}
								<TableSkeleton />
							{:else if catalogRows.length > 0}
								<Stack gap="sm">
									<h2 class="text-overline">{t('app.portal.browse_services')}</h2>
									<Grid
										minimum="card"
										gap="sm"
										{...serviceGroup.root_attrs()}
										aria-label={t('app.portal.browse_services')}
									>
										{#each catalogRows as item (item.id)}
											{@const stats = openingSummary.get(item.id)}
											{@const selected = service === item.id}
											<Bound
												as="button"
												{...serviceGroup.item_attrs(item.id)}
												{@attach serviceGroup.item(item.id)}
												pad="sm"
												class={[
													'rounded-control border text-left transition-[color,background-color,border-color,transform] active:scale-[0.99]',
													selected
														? 'border-brand bg-surface-hover'
														: 'border-border-control bg-surface-card hover:bg-surface-hover active:bg-surface-active'
												]}
											>
												<Stack gap="xs">
													<Cluster gap="xs" justify="between" align="center">
														<span class="text-heading">{item.name}</span>
														{#if item.category}
															<Badge variant="outline">{item.category}</Badge>
														{/if}
													</Cluster>
													{#if item.description}
														<p class="text-body text-muted-foreground">{item.description}</p>
													{/if}
													<p class="text-meta tabular-nums">
														{t('app.booking.duration', { minutes: item.duration_minutes })} · {format(
															{ kind: 'money' },
															item.price,
															{ locale: ctx.locale }
														)}
													</p>
													{#if stats && stats.nextDay !== null}
														<p class="text-caption">
															{t('app.portal.open_slots_next', {
																count: stats.count,
																day: formatCalendarDate(
																	stats.nextDay,
																	{ weekday: 'short', day: 'numeric', month: 'short' },
																	ctx.locale
																)
															})}
														</p>
													{/if}
												</Stack>
											</Bound>
										{/each}
									</Grid>
								</Stack>
							{/if}

							<Stack bind:ref={verifySection} gap="sm">
								{#if selectedCatalog !== undefined}
									<Surface tone="subtle" padding="sm" radius="control" class="ring-1 ring-brand/40">
										<p class="text-label">
											{t('app.portal.verify_to_book_selected', { service: selectedCatalog.name })}
										</p>
									</Surface>
								{:else}
									<p class="text-body text-muted-foreground">{t('app.portal.verify_to_book')}</p>
								{/if}
								<PhoneVerify {ctx} session={ctx.session} />
							</Stack>
						</Stack>
					{:else if failure}
						<Alert.Root variant="destructive">
							<Alert.Title>{failure.message}</Alert.Title>
						</Alert.Root>
					{:else if customers?.current === undefined || serviceRows === undefined || providerRows === undefined}
						<TableSkeleton />
					{:else}
						<Stack gap="lg">
							{#if me?.phone}
								<p class="text-meta text-muted-foreground">
									{me.phone} · {t('app.portal.verified')}
								</p>
							{/if}
							<Grid minimum="compact" gap="md">
								<FieldControl
									id={`${uid}-service`}
									label={t('app.portal.service')}
									required
									{...chosen
										? {
												help: `${chosen.description ? `${chosen.description} · ` : ''}${t('app.booking.duration', { minutes: chosen.duration_minutes })}`
											}
										: {}}
								>
									<Combobox
										id={`${uid}-service`}
										value={service}
										clearable
										placeholder={t('app.booking.select_service')}
										options={serviceRows.map((s) => ({
											value: s.id,
											label: s.name
										}))}
										on_change={(value) => {
											service = value;
											const nextService = serviceRows?.find((s) => s.id === value);
											const choice = providerChoice;
											if (choice.kind === 'preferred' && nextService !== undefined) {
												const want = normalizeSkill(nextService.skill);
												const stillQualified = providerRows?.some(
													(p) =>
														p.id === choice.provider &&
														p.skills.some((s) => normalizeSkill(s) === want)
												);
												if (!stillQualified) providerChoice = { kind: 'any' };
											}
										}}
									/>
								</FieldControl>
								<FieldControl id={`${uid}-repeat`} label={t('app.portal.repeat')}>
									<Combobox
										id={`${uid}-repeat`}
										value={repeat}
										options={REPEATS.map((r) => ({
											value: r,
											label: repeatWord(r)
										}))}
										on_change={(value) => {
											if (value !== null) repeat = value;
										}}
									/>
								</FieldControl>
							</Grid>

							<FieldControl id={`${uid}-address`} label={t('app.portal.address')} required wide>
								<PointInput
									{ctx}
									id={`${uid}-address`}
									value={location}
									{address}
									on_address={changeAddress}
									on_change={(next) => {
										locationOverride = { _tag: 'set', value: next };
									}}
								/>
							</FieldControl>

							<Grid minimum="compact" gap="md">
								<FieldControl id={`${uid}-name`} label={t('app.portal.name')} required>
									<Input
										id={`${uid}-name`}
										autocomplete="name"
										enterkeyhint="next"
										value={name}
										oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
											nameOverride = e.currentTarget.value;
										}}
									/>
								</FieldControl>
								<FieldControl id={`${uid}-email`} label={t('app.portal.email')}>
									<Input
										id={`${uid}-email`}
										type="email"
										autocomplete="email"
										autocapitalize="none"
										autocorrect="off"
										enterkeyhint="next"
										value={email}
										oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
											emailOverride = e.currentTarget.value;
										}}
									/>
								</FieldControl>
								<FieldControl
									id={`${uid}-provider`}
									label={t('app.booking.provider')}
									{...mismatch ? { error: t('app.booking.skill_mismatch') } : {}}
								>
									<Combobox
										id={`${uid}-provider`}
										value={providerChoice.kind === 'preferred' ? providerChoice.provider : null}
										clearable
										placeholder={t('app.booking.no_preference')}
										options={eligibleProviders.map((p) => ({
											value: p.id,
											label: p.name
										}))}
										on_change={(value) => {
											providerChoice =
												value === null ? { kind: 'any' } : { kind: 'preferred', provider: value };
										}}
									/>
								</FieldControl>
							</Grid>
							<Section
								icon="lucide:notebook-pen"
								name="notes"
								title={t('app.portal.notes')}
								default_open={false}
								summary={notes.trim() || t('app.portal.no_notes')}
							>
								<Textarea
									id={`${uid}-notes`}
									aria-label={t('app.portal.notes')}
									rows={3}
									bind:value={notes}
								/>
							</Section>

							<Button
								variant="brand"
								size="lg"
								disabled={!ready || quoting.pending}
								onclick={chooseTime}
							>
								<SteadyLabel
									text={quoting.pending ? t('component.loading') : t('app.portal.choose_time')}
									other={t('app.portal.choose_time')}
								/>
							</Button>
						</Stack>
					{/if}
				{:else if wizard._tag === 'time'}
					<Stack gap="lg">
						<p class="text-body text-muted-foreground">{chosen?.name} · {address}</p>
						{#if days.length === 0}
							<EmptyState variant="inset" title={t('app.portal.no_times')} />
						{:else}
							<SlotPicker
								{days}
								minutes={chosen?.duration_minutes ?? 60}
								value={wizard.start}
								locale={ctx.locale}
								{zone}
								onPick={(s) => {
									if (wizard._tag === 'time') wizard = { ...wizard, start: s };
								}}
								{t}
							/>
						{/if}
						{#if wizard.estimated}
							<p class="text-caption">{t('app.booking.travel_estimated')}</p>
						{/if}
						<Stack gap="sm">
							<Button
								variant="brand"
								size="lg"
								disabled={wizard.start === null || save.pending}
								onclick={confirm}
							>
								<SteadyLabel
									text={save.pending ? t('component.loading') : t('app.portal.confirm')}
									other={t('app.portal.confirm')}
								/>
							</Button>
							<Button
								variant="ghost"
								onclick={() => {
									wizard = { _tag: 'details' };
								}}
							>
								{t('app.portal.back')}
							</Button>
						</Stack>
					</Stack>
				{:else}
					{@const r = settledRow}
					{#if settled?.error}
						<Alert.Root variant="destructive">
							<Alert.Title>{settled.error.message}</Alert.Title>
						</Alert.Root>
					{:else if r == null || r.status === 'received'}
						<Surface tone="subtle" padding="lg" radius="control" role="status" aria-busy="true">
							<Stack gap="md" align="center" class="text-center">
								<Spinner class="size-6" />
								<p class="text-subhead">{t('app.portal.confirming')}</p>
							</Stack>
						</Surface>
					{:else}
						{@const booked = r.status === 'booked'}
						<Stack gap="lg">
							<Stack gap="sm" align="center" class="text-center">
								<span
									class={[
										'inline-flex size-14 items-center justify-center rounded-full',
										booked
											? 'bg-tone-success-bg text-tone-success-text'
											: 'bg-tone-warning-bg text-tone-warning-text'
									]}
								>
									<Icon name={booked ? 'lucide:check' : 'lucide:clock'} class="size-7" />
								</span>
								<h2 class="text-heading">
									{booked ? t('app.portal.booked_title') : t('app.portal.follow_up_title')}
								</h2>
								<p class="max-w-prose text-body text-muted-foreground">
									{booked ? t('app.portal.booked_body') : t('app.portal.follow_up_body')}
								</p>
							</Stack>

							<Surface tone="card" padding="md" radius="control">
								<Stack as="dl" gap="sm" divided class="text-body">
									{#each summary as row (row.label)}
										<Grid tracks="auto minmax(0,1fr)" gap="sm" align="start">
											<Icon name={row.icon} class="size-4 shrink-0 text-muted-foreground" />
											<Grid minimum="compact" gap="xs" align="start">
												<dt class="text-muted-foreground">{row.label}</dt>
												<dd class="min-w-0 text-label break-words">{row.value}</dd>
											</Grid>
										</Grid>
									{/each}
								</Stack>
							</Surface>

							<Stack gap="sm">
								{#if booked}
									<Button variant="outline" onclick={() => addToCalendar(r.number)}>
										<Icon name="lucide:calendar-plus" />{t('app.portal.add_to_calendar')}
									</Button>
								{/if}
								<Button variant="brand" href="appointments">
									{t('app.portal.my_bookings')}
								</Button>
								<Button variant="ghost" onclick={again}>
									{t('app.portal.another')}
								</Button>
							</Stack>
						</Stack>
					{/if}
				{/if}

				{#if me !== null && wizard._tag !== 'done'}
					<Button variant="link" href="appointments">
						{t('app.portal.my_bookings')}
					</Button>
				{/if}
			</Stack>
		</Center>
	</Scroll>
</AppShell>
