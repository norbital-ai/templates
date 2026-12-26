<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Id } from '@norbital-ai/fuselage';
	import {
		Alert,
		Button,
		EmptyState,
		RecordShell,
		SegmentedControl,
		Table,
		TableSkeleton,
		Timeline,
		confirm_action,
		format,
		open_record,
		use_act,
		type RecordSection,
		type RecordView,
		type TimelineEntry
	} from '@norbital-ai/ui';
	import { Scroll, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';

	let { view, ctx }: { view: RecordView<'customers'>; ctx: PageContext } = $props();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const canCreateBooking = $derived(ctx.catalog?.bookings?.create !== undefined);
	const canErase = $derived(ctx.catalog?.customers?.erase === true);
	const erasure = use_act(ctx);
	let appointmentView = $state<'upcoming' | 'past'>('upcoming');

	function erase(customer: Id<'customers'>) {
		if (erasure.pending) return;
		erasure.run(
			confirm_action({
				title: t('app.customers.erase_title'),
				body: t('app.customers.erase_body'),
				confirm_label: t('app.customers.erase'),
				destructive: true
			}).pipe(
				Effect.flatMap((proceed) =>
					proceed ? ctx.run('customers_erase', { customer }) : Effect.interrupt
				)
			),
			{ saved: t('app.customers.erased') }
		);
	}

	const theirs = $derived(
		record === null ? null : { booking: { is: { customer: { eq: record.id } } } }
	);
	const upcomingWhere = $derived(
		theirs === null
			? null
			: { ...theirs, status: { in: ['scheduled' as const, 'in_progress' as const] } }
	);
	const pastWhere = $derived(
		theirs === null
			? null
			: { ...theirs, status: { in: ['completed' as const, 'cancelled' as const] } }
	);

	const pastRead = $derived(
		pastWhere === null || appointmentView !== 'past'
			? null
			: ctx.query.appointments({
					name: 'default',
					where: pastWhere,
					order_by: { number: 'desc' },
					limit: 100,
					omit: ['unavailable_provider', 'booking', 'proposed_provider']
				})
	);
	const tally = $derived(
		pastWhere === null || appointmentView !== 'past'
			? null
			: ctx.query.appointments({
					name: 'default',
					where: pastWhere,
					aggregate: { by: 'status', count: true }
				})
	);

	const historyEntries = $derived<TimelineEntry[]>(
		(pastRead?.current?.rows ?? []).map((a) => ({
			key: a.id,
			icon: a.status === 'completed' ? 'lucide:check-circle-2' : 'lucide:x-circle',
			tone: a.status === 'completed' ? 'success' : 'danger',
			title: `${a.number} · ${format({ kind: 'instant' }, a.slot.start, { locale: ctx.locale, zone })}`,
			line: [
				a.skill,
				...(a.provider?.name ? [a.provider.name] : []),
				...(a.completed_at
					? [
							`${t('models.appointments.fields.completed_at')} ${format({ kind: 'instant' }, a.completed_at, { locale: ctx.locale, zone })}`
						]
					: [])
			],
			mark: {
				text: t(
					a.status === 'completed'
						? 'models.appointments.fields.status.completed'
						: 'models.appointments.fields.status.cancelled'
				),
				variant: a.status === 'completed' ? ('success' as const) : ('destructive' as const)
			},
			notes: [
				...(a.late_cancellation
					? [{ kind: 'late', text: t('models.appointments.fields.late_cancellation'), warn: true }]
					: []),
				...(a.completion_notes ? [{ kind: 'notes', text: a.completion_notes }] : [])
			],
			interaction: { kind: 'pick', onpick: () => open_record('appointments', a.id) }
		}))
	);

	const countOf = (status: 'completed' | 'cancelled') =>
		tally?.current?.rows.find((row) => row.key.status === status)?.count ?? 0;
	const completedCount = $derived(countOf('completed'));
	const cancelledCount = $derived(countOf('cancelled'));

	const sections = $derived<RecordSection[]>([
		{
			name: 'customer',
			icon: 'lucide:user-round',
			title: t('models.customers.singular'),
			fields: ['name', 'phone', 'email', 'address', 'notes']
		},
		{
			name: 'map',
			icon: 'lucide:map',
			title: t('section.map'),
			fields: ['location'],
			default_open: false,
			summary: (r) => (r.location == null ? t('summary.not_set') : t('summary.pinned'))
		}
	]);
</script>

{#snippet appointmentSwitch()}
	<SegmentedControl
		label={t('app.customers.appointments_view')}
		options={[
			{ value: 'upcoming', label: t('app.customers.upcoming') },
			{ value: 'past', label: t('app.customers.past_appointments') }
		]}
		value={appointmentView}
		on_change={(next) => (appointmentView = next)}
	/>
{/snippet}

{#snippet appointmentsTab()}
	{#if record && upcomingWhere && pastWhere}
		{#if appointmentView === 'upcoming'}
			<Table
				{ctx}
				of="appointments"
				key="customer-upcoming"
				toolbar={{
					title: t('app.customers.appointments'),
					new: false,
					trailing: appointmentSwitch
				}}
				where={upcomingWhere}
				order_by={{ number: 'asc' }}
				columns={[
					'number',
					'slot',
					'provider',
					'proposed_provider',
					'skill',
					'status',
					'shift_check',
					'eta_minutes',
					'attention'
				]}
			/>
		{:else}
			<Scroll name={t('app.customers.past_appointments')} size="fill" inset>
				<Stack gap="md">
					{@render appointmentSwitch()}
					{#if pastRead?.error || tally?.error}
						<Alert.Root variant="destructive">
							<Alert.Title>{(pastRead?.error ?? tally?.error)?.message}</Alert.Title>
						</Alert.Root>
					{:else if pastRead?.current === undefined || tally?.current === undefined}
						<TableSkeleton />
					{:else}
						<p class="text-meta tabular-nums text-muted-foreground">
							{t('app.customers.history_summary', {
								completed: completedCount,
								cancelled: cancelledCount
							})}
						</p>
						<Timeline entries={historyEntries} label={t('app.customers.past_appointments')}>
							{#snippet empty()}
								<EmptyState title={t('app.customers.history_empty')} />
							{/snippet}
						</Timeline>
						{#if pastRead.current.next !== null}
							<p class="text-meta text-muted-foreground">
								{t('app.latest_shown', {
									shown: pastRead.current.rows.length,
									total: pastRead.current.total
								})}
							</p>
						{/if}
					{/if}
				</Stack>
			</Scroll>
		{/if}
	{/if}
{/snippet}

{#snippet bookings()}
	{#if record}
		<Table
			{ctx}
			of="bookings"
			key="customer-bookings"
			toolbar={{
				title: t('app.customers.bookings'),
				new: canCreateBooking
					? () => open_record('bookings', 'new', { values: { customer: record.id } })
					: false
			}}
			where={{ customer: { eq: record.id } }}
			order_by={{ number: 'desc' }}
			columns={['number', 'service', 'preference', 'repeat', 'status', 'appointment_count']}
		/>
	{/if}
{/snippet}

{#snippet eraseAction()}
	{#if record && canErase}
		<Button variant="ghost" disabled={erasure.pending} onclick={() => erase(record.id)}>
			{t('app.customers.erase')}
		</Button>
	{/if}
{/snippet}

{#snippet notices()}
	{#if record}
		<Table
			{ctx}
			of="customer_notices"
			key="customer-notices"
			toolbar={{ title: t('app.customers.notices'), new: false }}
			where={{ customer: { eq: record.id } }}
			order_by={{ created_at: 'desc' }}
			columns={['subject', 'appointment', 'created_at']}
		/>
	{/if}
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="customers"
		fields={['name', 'phone', 'email', 'address', 'notes', 'location']}
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		{sections}
	/>
{:else}
	<RecordShell
		{ctx}
		of="customers"
		fields={['name', 'phone', 'email', 'address', 'notes', 'location']}
		id={record.id}
		title={record.name}
		{sections}
		actions={eraseAction}
		tabs={[
			{
				name: 'appointments',
				title: t('app.customers.appointments'),
				icon: 'lucide:calendar-clock',
				body: appointmentsTab
			},
			{
				name: 'bookings',
				title: t('app.customers.bookings'),
				icon: 'lucide:calendar-check',
				body: bookings
			},
			{ name: 'notices', title: t('app.customers.notices'), icon: 'lucide:mail', body: notices }
		]}
	/>
{/if}
