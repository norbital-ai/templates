<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		EmptyState,
		Field,
		Form,
		RecordShell,
		Table,
		Timeline,
		enum_text,
		format,
		open_record,
		use_act,
		type RecordAction,
		type RecordView,
		type TimelineEntry
	} from '@norbital-ai/ui';
	import { Grid, Scroll } from '@norbital-ai/ui/layout';
	import { isController } from '../../../service/dispatch/+service.js';
	let {
		ctx,
		view
	}: {
		ctx: PageContext;
		view: RecordView<'sites'>;
	} = $props();
	const t = ctx.t;
	const words: { t(key: string): string } = ctx;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const canHandover = $derived(isController(ctx));
	const handoverAct = use_act(ctx);
	const clock = ctx.clock('day');
	const HISTORY_SHOWN = 100;
	const historyQuery = $derived(
		record === null
			? null
			: ctx.query.job_assignments({
					name: 'history',
					where: { site_id: { eq: record.id }, dispatched_at: { is_null: false } },
					order_by: { dispatched_at: 'desc' },
					limit: HISTORY_SHOWN
				})
	);
	const historyEntries = $derived<TimelineEntry[]>(
		(historyQuery?.current?.rows ?? []).map((row) => {
			const summary = ctx.text(row, 'summary');
			return {
				key: row.id,
				icon: row.status === 'completed' ? 'lucide:check-circle-2' : 'lucide:clock',
				tone: row.status === 'completed' ? 'success' : 'warning',
				title: ctx.text(row, 'title'),
				line: [
					...(row.dispatched_at
						? [
								`${t('component.dispatched')} ${format({ kind: 'instant' }, row.dispatched_at, { locale: ctx.locale, ...(ctx.tz == null ? {} : { zone: ctx.tz }) })}`
							]
						: []),
					...(row.completed_at
						? [
								`${t('component.completed')} ${format({ kind: 'instant' }, row.completed_at, { locale: ctx.locale, ...(ctx.tz == null ? {} : { zone: ctx.tz }) })}`
							]
						: []),
					...(row.amount_charged != null
						? [format({ kind: 'money' }, row.amount_charged, { locale: ctx.locale })]
						: []),
					...(row.location_address ? [row.location_address] : [])
				],
				mark: {
					text: enum_text(row.status, {
						t: (k) => words.t(k),
						model: 'job_assignments',
						field: 'status'
					}),
					variant: row.status === 'completed' ? ('success' as const) : ('outline' as const)
				},
				...(summary ? { notes: [{ kind: 'summary', text: summary }] } : {}),
				interaction: { kind: 'pick', onpick: () => open_record('job_assignments', row.id) }
			};
		})
	);
	const recordActions = $derived<readonly RecordAction[]>(
		record !== null && canHandover
			? [
					{
						key: 'site-handover',
						icon: 'lucide:key-round',
						label: t('app.field_ops_controller.site_handover'),
						disabled: handoverAct.pending,
						run: () => handoverAct.run(ctx.run('site_handover', { ids: [record.id] }))
					}
				]
			: []
	);
</script>

{#snippet upcoming()}
	{#if record}<Table
			{ctx}
			of="job_assignments"
			key="site-upcoming"
			toolbar={{ title: t('component.upcoming_scheduled_jobs') }}
			where={{
				site_id: { eq: record.id },
				or: [{ scheduled_for: { gte: clock.today } }, { status: { eq: 'pending' } }]
			}}
			order_by={{ scheduled_for: 'asc' }}
			columns={[
				'title',
				{ field: 'scheduled_for', label: t('component.scheduled') },
				'status',
				{ field: 'nature', label: t('component.job_nature') },
				'description'
			]}
		/>{/if}
{/snippet}
{#snippet history()}
	{#if record}
		<Scroll name={t('component.activity_history')} size="fill" inset>
			<Timeline entries={historyEntries} label={t('component.activity_history')}>
				{#snippet empty()}
					<EmptyState title={t('component.activity_history_empty')} />
				{/snippet}
			</Timeline>
			{#if historyQuery?.current?.next != null}<p class="text-meta">
					{t('component.activity_history_latest', { count: HISTORY_SHOWN })}
				</p>{/if}
		</Scroll>
	{/if}
{/snippet}

{#if record == null}
	<RecordShell {ctx} of="sites" mode="create" values={view.mode === 'create' ? view.values : {}}>
		<Form {ctx} of="sites" mode="create" values={view.mode === 'create' ? view.values : {}}>
			<Grid minimum="compact">
				<Field {ctx} name="location" address="address" />
				<Field {ctx} name="unit_number" />
				<Field {ctx} name="site_code" />
				<Field {ctx} name="client_name" />
				<Field {ctx} name="house_type" />
				<Field {ctx} name="floor_area_sqm" />
			</Grid>
		</Form>
	</RecordShell>
{:else}
	<RecordShell
		{ctx}
		of="sites"
		id={record.id}
		subtitle={['client_name', 'house_type']}
		record_actions={recordActions}
		runs={canHandover
			? [
					{
						ctx,
						automation: 'site_handover',
						title: t('app.field_ops_controller.site_handover'),
						where: { input: { eq: { ids: [record.id] } } }
					}
				]
			: []}
		tabs={[
			{ name: 'upcoming', title: t('component.upcoming_jobs'), body: upcoming },
			{ name: 'activity', title: t('component.activity_history'), body: history }
		]}
	>
		<Form {ctx} of="sites" mode="update" id={record.id} {record}>
			<Grid minimum="compact">
				<Field {ctx} name="location" address="address" />
				<Field {ctx} name="unit_number" />
				<Field {ctx} name="site_code" />
				<Field {ctx} name="client_name" />
				<Field {ctx} name="house_type" />
				<Field {ctx} name="floor_area_sqm" />
			</Grid>
		</Form>
	</RecordShell>
{/if}
