<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import { Badge, Field, RecordForm, Section, Show, Surface } from '@norbital-ai/ui';
	import { formatCarbon } from '../../../../service/decimal/+service.js';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'cost_estimates'>; ctx: ModelPageContext<'cost_estimates'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const money = { kind: 'money', currency: 'currency' } as const;

	const hideProject = $derived(
		record !== null || (view.mode === 'create' && view.values.project_id != null)
	);
</script>

<RecordForm
	{ctx}
	{view}
	subtitle={['status', 'currency']}
	{...record ? { runs: [{ ctx, automation: 'analyze_bim_file', limit: 5 }] } : {}}
>
	{#if record}
		<Surface tone="card" padding="md" radius="control">
			<Grid minimum="compact" gap="md">
				<Stack gap="xs">
					<span class="text-meta">{t('bim_costing.coverage')}</span>
					<Inline gap="xs" align="center">
						<span class="text-sm tabular-nums">
							{`${record.classified_asset_count} / ${record.bim_asset_count}`}
						</span>
						{#if record.unmatched_asset_count > 0}
							<Badge variant="warning">
								{t('bim_costing.unmatched_badge', { count: record.unmatched_asset_count })}
							</Badge>
						{/if}
					</Inline>
				</Stack>
				<Stack gap="xs">
					<span class="text-meta">{t('bim_costing.bim_subtotal')}</span>
					<span class="text-sm tabular-nums">
						<Show {ctx} kind={money} value={record.bim_subtotal} row={record} />
					</span>
				</Stack>
				<Stack gap="xs">
					<span class="text-meta">{t('bim_costing.contingency')}</span>
					<span class="text-sm tabular-nums">
						<Show {ctx} kind={money} value={record.contingency_amount} row={record} />
					</span>
				</Stack>
				<Stack gap="xs">
					<span class="text-meta">{t('bim_costing.total_estimate')}</span>
					<span class="text-sm font-medium tabular-nums text-primary">
						<Show {ctx} kind={money} value={record.total_estimate} row={record} />
					</span>
				</Stack>
				<Stack gap="xs">
					<span class="text-meta">{t('bim_costing.carbon_total')}</span>
					<span class="text-sm tabular-nums">{formatCarbon(record.carbon_total)}</span>
				</Stack>
			</Grid>
		</Surface>
	{/if}

	<Section icon="lucide:calculator" first name="estimate" title={t('section.cost_estimate')}>
		<Grid minimum="compact">
			<Field {ctx} name="title" />
			{#if !hideProject}
				<Field {ctx} name="project_id" />
			{/if}
			{#if record !== null}
				<Field {ctx} name="status" />
			{/if}
			<Field {ctx} name="currency" />
			<Field {ctx} name="contingency_pct" />
			{#if record}
				<Field {ctx} name="contingency_amount" readonly />
				{#if record.analyzed_at != null}
					<Field {ctx} name="analyzed_at" readonly />
				{/if}
			{/if}
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>

	<Section icon="lucide:box" name="bim_takeoff" title={t('section.bim_asset_takeoff')}>
		<Field {ctx} name="bim_assets" />
	</Section>
</RecordForm>
