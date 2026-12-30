<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		create_values,
		Field,
		format,
		RecordForm,
		Section,
		type InsertOf
	} from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import { commissionVersions } from '../../../../service/commission/+service.js';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'commission_rules'>;
		ctx: ModelPageContext<'commission_rules'>;
	} = $props();
	// opened from the timeline, a new version starts as the latest one stands
	const preset = create_values<InsertOf<'commission_rules'>>();
	const day = ctx.clock('day');
	const currency = $derived(view.mode === 'create' ? null : view.record.currency);
	const read = $derived(
		currency === null
			? null
			: ctx.query.commission_rules({
					name: 'default',
					omit: [
						'code',
						'currency',
						'basis_unit',
						'fixed_rate',
						'spread_pct',
						'eligibility_expression',
						'amount_expression',
						'parameters',
						'paid_by'
					],
					where: { currency: { eq: currency } },
					limit: 200
				})
	);
	const version = $derived(
		view.mode === 'create'
			? undefined
			: commissionVersions(read?.current?.rows ?? [], day.today).find(
					({ rule }) => rule.id === view.record.id
				)
	);
	const dated = (on: string) => format({ kind: 'date' }, on, { locale: ctx.locale });
</script>

<RecordForm
	{ctx}
	view={view.mode === 'create' ? { ...view, values: { ...preset, ...view.values } } : view}
	subtitle={['basis_unit']}
>
	{#if version}
		<Alert.Root variant="info" size="sm">
			<Alert.Description>
				<p>
					{version.state === 'off'
						? ctx.t('commission.off_hint')
						: version.until === null
							? ctx.t('commission.period', { from: dated(version.rule.effective_on) })
							: ctx.t('commission.period_between', {
									from: dated(version.rule.effective_on),
									to: dated(version.until)
								})}
				</p>
				<p>{ctx.t('commission.reach')}</p>
			</Alert.Description>
		</Alert.Root>
	{/if}
	<Section first name="rule" icon="lucide:percent" title={ctx.t('section.details')}>
		<Grid minimum="compact" gap="md">
			<Field {ctx} name="currency" />
			<Field {ctx} name="effective_on" />
			<Field {ctx} name="effective_until" />
			<Field {ctx} name="basis_unit" />
			<Field {ctx} name="fixed_rate" />
			<Field {ctx} name="spread_pct" />
			<Field {ctx} name="paid_by" />
			<Field {ctx} name="active" />
		</Grid>
	</Section>
	<Section
		name="formula"
		icon="lucide:code"
		title={ctx.t('section.custom_formula')}
		hint={ctx.t('component.commission_expression_help')}
	>
		<Stack gap="md">
			<Field {ctx} name="eligibility_expression" />
			<Field {ctx} name="amount_expression" />
			<Field {ctx} name="parameters" />
		</Stack>
	</Section>
</RecordForm>
