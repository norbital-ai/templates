<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import {
		type RecordOf,
		type RecordSection,
		Button,
		format,
		RecordShell,
		Table
	} from '@norbital-ai/ui';

	let { view, ctx }: { view: ModelRecordView<'providers'>; ctx: ModelPageContext<'providers'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const createCtx = $derived(ctx.with({ create: ['providers'] }));
	const role = $derived(
		ctx.match({
			operations: ['admin', 'operations'],
			provider: ['provider'],
			customer: ['customer'],
			approval: ['$approval']
		})
	);
	let deactivating = $state(false);

	const locationSummary = (r: RecordOf<'providers'>) =>
		r.last_location_at == null
			? t('summary.no_location')
			: t('summary.last_seen', {
					at: format({ kind: 'instant' }, String(r.last_location_at), {
						locale: ctx.locale,
						zone: ctx.tz
					})
				});

	const createSections = $derived<RecordSection<RecordOf<'providers'>>[]>([
		{
			name: 'provider',
			icon: 'lucide:user-round',
			title: t('models.providers.singular'),
			fields: ['name', 'phone', 'email', 'skills']
		},
		{
			name: 'availability',
			icon: 'lucide:calendar-clock',
			title: t('section.availability'),
			fields: ['work_days', 'day_start', 'day_end']
		},
		{
			name: 'account_location',
			icon: 'lucide:map-pin',
			title: t('section.account_location'),
			fields: ['user', 'home_location'],
			default_open: false,
			summary: locationSummary
		}
	]);

	const fullSections = $derived<RecordSection<RecordOf<'providers'>>[]>([
		{
			name: 'provider',
			icon: 'lucide:user-round',
			title: t('models.providers.singular'),
			fields: ['name', 'phone', 'email', 'status', 'inactive_since', 'skills']
		},
		{
			name: 'availability',
			icon: 'lucide:calendar-clock',
			title: t('section.availability'),
			fields: ['work_days', 'day_start', 'day_end']
		},
		{
			name: 'account_location',
			icon: 'lucide:map-pin',
			title: t('section.account_location'),
			fields: ['user', 'home_location', 'last_location', 'last_location_at'],
			default_open: false,
			summary: locationSummary
		}
	]);

	const providerSections = $derived<RecordSection<RecordOf<'providers'>>[]>([
		{
			name: 'provider',
			icon: 'lucide:user-round',
			title: t('models.providers.singular'),
			fields: ['name', 'phone', 'email', 'status', 'skills']
		},
		{
			name: 'availability',
			icon: 'lucide:calendar-clock',
			title: t('section.availability'),
			fields: ['work_days', 'day_start', 'day_end']
		},
		{
			name: 'account_location',
			icon: 'lucide:map-pin',
			title: t('section.account_location'),
			fields: ['user', 'last_location', 'last_location_at'],
			default_open: false,
			summary: locationSummary
		}
	]);
</script>

{#if view.mode === 'create'}
	{#if createCtx}
		<RecordShell
			ctx={createCtx}
			of="providers"
			fields={[
				'name',
				'phone',
				'email',
				'skills',
				'work_days',
				'day_start',
				'day_end',
				'user',
				'home_location'
			]}
			mode="create"
			values={view.values}
			sections={createSections}
		/>
	{/if}
{:else if role.kind === 'operations'}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		{@const rec = narrowed.record}
		{#snippet opsAppointments()}
			<Table
				ctx={role.ctx}
				of="appointments"
				key="provider-appointments"
				toolbar={{ title: t('app.providers.appointments'), new: false }}
				where={{ provider: { eq: rec.id } }}
				initial_filter={{ status: { in: ['scheduled', 'in_progress'] } }}
				order_by={{ number: 'asc' }}
				columns={['number', 'slot', 'address', 'status', 'shift_check']}
			/>
		{/snippet}
		{#snippet opsTimeOff()}
			<Table
				ctx={role.ctx}
				of="provider_time_off"
				key="provider-time-off"
				toolbar={{
					title: t('app.providers.time_off'),
					new: () => role.ctx.open('provider_time_off', 'new', { values: { provider: rec.id } })
				}}
				where={{ provider: { eq: rec.id } }}
				columns={['period', 'reason']}
			/>
		{/snippet}
		{#snippet headerActions()}
			{#if rec.status === 'active'}
				<Button variant="outline" onclick={() => (deactivating = true)}>
					{t('app.providers.deactivate')}
				</Button>
			{/if}
		{/snippet}
		<RecordShell
			ctx={role.ctx}
			of="providers"
			fields={[
				'name',
				'phone',
				'email',
				'status',
				'inactive_since',
				'skills',
				'work_days',
				'day_start',
				'day_end',
				'user',
				'home_location',
				'last_location',
				'last_location_at'
			]}
			id={rec.id}
			title={rec.name}
			actions={headerActions}
			sections={fullSections}
			tabs={[
				{
					name: 'appointments',
					title: t('app.providers.appointments'),
					icon: 'lucide:calendar-clock',
					body: opsAppointments
				},
				{
					name: 'time_off',
					title: t('app.providers.time_off'),
					icon: 'lucide:calendar-off',
					body: opsTimeOff
				}
			]}
		/>

		{#if deactivating}
			{#await import('../../../lib/DeactivateProviderDialog.svelte') then { default: DeactivateProviderDialog }}
				<DeactivateProviderDialog
					ctx={role.ctx}
					provider={{ id: rec.id, name: rec.name }}
					on_close={() => {
						deactivating = false;
					}}
				/>
			{/await}
		{/if}
	{/if}
{:else if role.kind === 'provider'}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		{@const rec = narrowed.record}
		{#snippet providerAppointments()}
			<Table
				ctx={role.ctx}
				of="appointments"
				key="provider-appointments"
				toolbar={{ title: t('app.providers.appointments'), new: false }}
				where={{ provider: { eq: rec.id } }}
				initial_filter={{ status: { in: ['scheduled', 'in_progress'] } }}
				order_by={{ number: 'asc' }}
				columns={['number', 'slot', 'address', 'status', 'shift_check']}
			/>
		{/snippet}
		{#snippet providerTimeOff()}
			<Table
				ctx={role.ctx}
				of="provider_time_off"
				key="provider-time-off"
				toolbar={{ title: t('app.providers.time_off'), new: false }}
				where={{ provider: { eq: rec.id } }}
				columns={['period', 'reason']}
			/>
		{/snippet}
		<RecordShell
			ctx={role.ctx}
			of="providers"
			fields={[
				'name',
				'phone',
				'email',
				'status',
				'skills',
				'work_days',
				'day_start',
				'day_end',
				'user',
				'last_location',
				'last_location_at'
			]}
			id={rec.id}
			title={rec.name}
			sections={providerSections}
			tabs={[
				{
					name: 'appointments',
					title: t('app.providers.appointments'),
					icon: 'lucide:calendar-clock',
					body: providerAppointments
				},
				{
					name: 'time_off',
					title: t('app.providers.time_off'),
					icon: 'lucide:calendar-off',
					body: providerTimeOff
				}
			]}
		/>
	{/if}
{:else if role.kind === 'customer'}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		{@const rec = narrowed.record}
		<RecordShell
			ctx={role.ctx}
			of="providers"
			fields={['name', 'skills']}
			id={rec.id}
			title={rec.name}
			sections={[
				{
					name: 'provider',
					icon: 'lucide:user-round',
					title: t('models.providers.singular'),
					fields: ['name', 'skills']
				}
			]}
		/>
	{/if}
{:else}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		{@const rec = narrowed.record}
		{#snippet approvalAppointments()}
			<Table
				ctx={role.ctx}
				of="appointments"
				key="provider-appointments"
				toolbar={{ title: t('app.providers.appointments'), new: false }}
				where={{ provider: { eq: rec.id } }}
				initial_filter={{ status: { in: ['scheduled', 'in_progress'] } }}
				order_by={{ number: 'asc' }}
				columns={['number', 'slot', 'address', 'status', 'shift_check']}
			/>
		{/snippet}
		{#snippet approvalTimeOff()}
			<Table
				ctx={role.ctx}
				of="provider_time_off"
				key="provider-time-off"
				toolbar={{ title: t('app.providers.time_off'), new: false }}
				where={{ provider: { eq: rec.id } }}
				columns={['period', 'reason']}
			/>
		{/snippet}
		<RecordShell
			ctx={role.ctx}
			of="providers"
			fields={[
				'name',
				'phone',
				'email',
				'status',
				'inactive_since',
				'skills',
				'work_days',
				'day_start',
				'day_end',
				'user',
				'home_location',
				'last_location',
				'last_location_at'
			]}
			id={rec.id}
			title={rec.name}
			sections={fullSections}
			tabs={[
				{
					name: 'appointments',
					title: t('app.providers.appointments'),
					icon: 'lucide:calendar-clock',
					body: approvalAppointments
				},
				{
					name: 'time_off',
					title: t('app.providers.time_off'),
					icon: 'lucide:calendar-off',
					body: approvalTimeOff
				}
			]}
		/>
	{/if}
{/if}
