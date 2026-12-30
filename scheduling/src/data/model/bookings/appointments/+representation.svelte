<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import {
		type RecordOf,
		type RecordSection,
		Form,
		RecordShell,
		format,
		use_enum_text
	} from '@norbital-ai/ui';
	import { Schema } from 'effect';
	import Recovery from './Recovery.svelte';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'appointments'>; ctx: ModelPageContext<'appointments'> } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const enumWord = use_enum_text(() => ctx);
	const word = (field: 'attention' | 'shift_check', value: string) => enumWord(value, field);

	const summaryText = Schema.optionalKey(
		Schema.Union([Schema.String, Schema.Null, Schema.Undefined])
	);
	const completionSummary = Schema.decodeUnknownSync(
		Schema.Struct({
			completed_at: summaryText,
			started_at: summaryText,
			completion_notes: summaryText
		})
	);

	const formatCompletion = (row: RecordOf<'appointments'>) => {
		const r = completionSummary(row);
		return [
			typeof r.completed_at === 'string'
				? t('summary.completed', {
						at: format({ kind: 'instant' }, r.completed_at, {
							locale: ctx.locale,
							zone: ctx.tz
						})
					})
				: typeof r.started_at === 'string'
					? t('summary.started', {
							at: format({ kind: 'instant' }, r.started_at, {
								locale: ctx.locale,
								zone: ctx.tz
							})
						})
					: t('summary.not_started'),
			typeof r.completion_notes === 'string' ? (r.completion_notes.trim().split('\n')[0] ?? '') : ''
		]
			.filter(Boolean)
			.join(' · ');
	};

	const role = $derived(
		ctx.match({
			operations: ['admin', 'operations'],
			provider: ['provider'],
			customer: ['customer'],
			approval: ['$approval']
		})
	);

	const fullFields = [
		'number',
		'slot',
		'status',
		'provider',
		'address',
		'skill',
		'attention',
		'proposed_slot',
		'proposed_provider',
		'unavailable_provider',
		'shift_check',
		'shift_asked_at',
		'eta_minutes',
		'eta_checked_at',
		'started_at',
		'completed_at',
		'completion_notes',
		'rating',
		'late_cancellation',
		'location'
	] as const;

	const providerFields = [
		'number',
		'slot',
		'status',
		'provider',
		'address',
		'skill',
		'shift_check',
		'started_at',
		'completed_at',
		'completion_notes',
		'location'
	] as const;

	const customerFields = [
		'number',
		'slot',
		'status',
		'provider',
		'address',
		'eta_minutes',
		'completed_at',
		'rating'
	] as const;

	const fullSectionsOf = (
		rec: RecordOf<'appointments'>
	): RecordSection<RecordOf<'appointments'>>[] => [
		{
			name: 'appointment',
			icon: 'lucide:calendar-clock',
			title: t('models.appointments.singular'),
			fields: ['number', 'slot', 'status', 'provider', 'address', 'skill']
		},
		{
			name: 'attention',
			icon: 'lucide:circle-alert',
			title: t('section.attention'),
			fields: ['attention', 'proposed_slot', 'proposed_provider', 'unavailable_provider'],
			default_open: rec.attention !== 'none',
			summary: word('attention', rec.attention)
		},
		{
			name: 'checks',
			icon: 'lucide:list-checks',
			title: t('section.checks'),
			fields: ['shift_check', 'shift_asked_at', 'eta_minutes', 'eta_checked_at'],
			default_open: false,
			summary: [
				word('shift_check', rec.shift_check),
				rec.eta_minutes !== null ? t('component.eta', { minutes: rec.eta_minutes }) : ''
			]
				.filter(Boolean)
				.join(' · ')
		},
		{
			name: 'completion',
			icon: 'lucide:circle-check',
			title: t('section.completion'),
			fields: ['started_at', 'completed_at', 'completion_notes', 'rating', 'late_cancellation'],
			default_open: rec.status === 'in_progress',
			summary: formatCompletion
		},
		{
			name: 'map',
			icon: 'lucide:map',
			title: t('section.map'),
			fields: ['location'],
			default_open: false,
			summary: (r) => (r.location == null ? t('summary.not_set') : t('summary.pinned'))
		}
	];
</script>

{#if view.mode !== 'create'}
	{#if role.kind === 'operations'}
		{@const narrowed = view.for(role.ctx)}
		{#if narrowed.mode !== 'create'}
			{@const rec = narrowed.record}
			{@const canRecover =
				narrowed.capabilities?.fields['provider']?.writable === true && rec.status === 'scheduled'}
			{#snippet recovery()}
				<Recovery ctx={role.ctx} record={rec} />
			{/snippet}
			<RecordShell
				ctx={role.ctx}
				of="appointments"
				id={rec.id}
				title={rec.number}
				tabs={canRecover
					? [
							{
								name: 'recovery',
								title: t('app.recovery.title'),
								icon: 'lucide:user-search',
								...(rec.attention !== 'none' ? { tone: 'danger' as const } : {}),
								body: recovery
							}
						]
					: []}
			>
				<Form
					ctx={role.ctx}
					of="appointments"
					mode="update"
					id={rec.id}
					record={rec}
					fields={fullFields}
					sections={fullSectionsOf(rec)}
					size="content"
				/>
			</RecordShell>
		{/if}
	{:else if role.kind === 'approval'}
		{@const narrowed = view.for(role.ctx)}
		{#if narrowed.mode !== 'create'}
			{@const rec = narrowed.record}
			<RecordShell ctx={role.ctx} of="appointments" id={rec.id} title={rec.number}>
				<Form
					ctx={role.ctx}
					of="appointments"
					mode="update"
					id={rec.id}
					record={rec}
					fields={fullFields}
					sections={fullSectionsOf(rec)}
					size="content"
				/>
			</RecordShell>
		{/if}
	{:else if role.kind === 'provider'}
		{@const narrowed = view.for(role.ctx)}
		{#if narrowed.mode !== 'create'}
			{@const rec = narrowed.record}
			<RecordShell ctx={role.ctx} of="appointments" id={rec.id} title={rec.number}>
				<Form
					ctx={role.ctx}
					of="appointments"
					mode="update"
					id={rec.id}
					record={rec}
					fields={providerFields}
					sections={[
						{
							name: 'appointment',
							icon: 'lucide:calendar-clock',
							title: t('models.appointments.singular'),
							fields: ['number', 'slot', 'status', 'provider', 'address', 'skill']
						},
						{
							name: 'checks',
							icon: 'lucide:list-checks',
							title: t('section.checks'),
							fields: ['shift_check'],
							default_open: false,
							summary: word('shift_check', rec.shift_check)
						},
						{
							name: 'completion',
							icon: 'lucide:circle-check',
							title: t('section.completion'),
							fields: ['started_at', 'completed_at', 'completion_notes'],
							default_open: rec.status === 'in_progress',
							summary: formatCompletion
						},
						{
							name: 'map',
							icon: 'lucide:map',
							title: t('section.map'),
							fields: ['location'],
							default_open: false,
							summary: (r) => (r.location == null ? t('summary.not_set') : t('summary.pinned'))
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
			<RecordShell ctx={role.ctx} of="appointments" id={rec.id} title={rec.number}>
				<Form
					ctx={role.ctx}
					of="appointments"
					mode="update"
					id={rec.id}
					record={rec}
					fields={customerFields}
					sections={[
						{
							name: 'appointment',
							icon: 'lucide:calendar-clock',
							title: t('models.appointments.singular'),
							fields: ['number', 'slot', 'status', 'provider', 'address']
						},
						{
							name: 'checks',
							icon: 'lucide:list-checks',
							title: t('section.checks'),
							fields: ['eta_minutes'],
							default_open: false,
							summary:
								rec.eta_minutes !== null ? t('component.eta', { minutes: rec.eta_minutes }) : ''
						},
						{
							name: 'completion',
							icon: 'lucide:circle-check',
							title: t('section.completion'),
							fields: ['completed_at', 'rating'],
							default_open: rec.status === 'completed',
							summary: formatCompletion
						}
					]}
					size="content"
				/>
			</RecordShell>
		{/if}
	{/if}
{/if}
