<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import {
		ChildGrid,
		Form,
		RecordShell,
		Section,
		Table,
		type RecordOf,
		type RecordSection
	} from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import BookingCreate from './BookingCreate.svelte';

	let { view, ctx }: { view: ModelRecordView<'bookings'>; ctx: ModelPageContext<'bookings'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const opsCtx = $derived(ctx.for('operations'));
	const role = $derived(
		ctx.match({
			full: ['admin', 'operations', '$approval'],
			provider: ['provider'],
			customer: ['customer']
		})
	);

	const fullSections = $derived<RecordSection<RecordOf<'bookings'>>[]>([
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
</script>

{#if view.mode === 'create'}
	{#if opsCtx}
		<BookingCreate ctx={opsCtx} />
	{/if}
{:else if role.kind === 'full'}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		{@const rec = narrowed.record}
		{#snippet fullAppointments()}
			<Table
				ctx={role.ctx}
				of="appointments"
				key="booking-appointments"
				toolbar={{ title: t('app.providers.appointments'), new: false }}
				where={{ booking: { eq: rec.id } }}
				order_by={{ number: 'asc' }}
				columns={['number', 'slot', 'provider', 'status', 'shift_check', 'attention']}
			/>
		{/snippet}
		<RecordShell
			ctx={role.ctx}
			of="bookings"
			id={rec.id}
			title={rec.number}
			tabs={[
				{
					name: 'appointments',
					title: t('app.providers.appointments'),
					icon: 'lucide:calendar-clock',
					body: fullAppointments
				}
			]}
		>
			<Stack gap="lg">
				<Form
					ctx={role.ctx}
					of="bookings"
					mode="update"
					id={rec.id}
					record={rec}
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
					sections={fullSections}
					size="content"
				/>
				{#if rec.preference === 'preferred'}
					<Section
						icon="lucide:heart-handshake"
						name="preferred_providers"
						title={t('app.schedule.preferred_providers')}
					>
						<ChildGrid
							ctx={role.ctx}
							of="bookings"
							relation="preferred_providers"
							save="parent"
							id={rec.id}
							columns={['rank', 'provider']}
						/>
					</Section>
				{/if}
			</Stack>
		</RecordShell>
	{/if}
{:else if role.kind === 'provider'}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		{@const rec = narrowed.record}
		{#snippet providerAppointments()}
			<Table
				ctx={role.ctx}
				of="appointments"
				key="booking-appointments"
				toolbar={{ title: t('app.providers.appointments'), new: false }}
				where={{ booking: { eq: rec.id } }}
				order_by={{ number: 'asc' }}
				columns={['number', 'slot', 'provider', 'status', 'shift_check']}
			/>
		{/snippet}
		<RecordShell
			ctx={role.ctx}
			of="bookings"
			id={rec.id}
			title={rec.number}
			tabs={[
				{
					name: 'appointments',
					title: t('app.providers.appointments'),
					icon: 'lucide:calendar-clock',
					body: providerAppointments
				}
			]}
		>
			<Form
				ctx={role.ctx}
				of="bookings"
				mode="update"
				id={rec.id}
				record={rec}
				fields={['number', 'customer', 'service', 'notes']}
				sections={[
					{
						name: 'booking',
						icon: 'lucide:calendar-check',
						title: t('models.bookings.singular'),
						fields: ['number', 'customer', 'service', 'notes']
					}
				]}
				size="content"
			/>
		</RecordShell>
	{/if}
{:else}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		{@const rec = narrowed.record}
		{#snippet customerAppointments()}
			<Table
				ctx={role.ctx}
				of="appointments"
				key="booking-appointments"
				toolbar={{ title: t('app.providers.appointments'), new: false }}
				where={{ booking: { eq: rec.id } }}
				order_by={{ number: 'asc' }}
				columns={['number', 'slot', 'provider', 'status']}
			/>
		{/snippet}
		<RecordShell
			ctx={role.ctx}
			of="bookings"
			id={rec.id}
			title={rec.number}
			tabs={[
				{
					name: 'appointments',
					title: t('app.providers.appointments'),
					icon: 'lucide:calendar-clock',
					body: customerAppointments
				}
			]}
		>
			<Form
				ctx={role.ctx}
				of="bookings"
				mode="update"
				id={rec.id}
				record={rec}
				fields={['number', 'customer', 'service', 'status', 'repeat', 'appointment_count']}
				sections={[
					{
						name: 'booking',
						icon: 'lucide:calendar-check',
						title: t('models.bookings.singular'),
						fields: ['number', 'customer', 'service', 'status', 'repeat', 'appointment_count']
					}
				]}
				size="content"
			/>
		</RecordShell>
	{/if}
{/if}
