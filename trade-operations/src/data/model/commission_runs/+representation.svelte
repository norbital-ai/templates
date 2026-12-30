<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Field,
		Form,
		format,
		RecordShell,
		Section,
		Table,
		use_act,
		type RecordAction
	} from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import { payTotals } from '../../../lib/commission-pay.js';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';

	/** How a run comes to what it pays, in the order it is added up. */
	const FIGURES = [
		'earned',
		'adjustments',
		'carried_in',
		'amount',
		'carried_out',
		'to_recover'
	] as const;
	type Figure = (typeof FIGURES)[number];
	/** Said even at nothing; the rest only where there is some. */
	const ALWAYS: ReadonlyArray<Figure> = ['earned', 'adjustments', 'amount'];

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'commission_runs'>;
		ctx: ModelPageContext<'commission_runs'>;
	} = $props();

	const run = $derived(view.mode === 'create' ? null : view.record);
	const month = $derived(
		run === null
			? ''
			: format({ kind: 'date', precision: 'month' }, run.period, { locale: ctx.locale })
	);
	const paid = $derived(
		run === null || run.status === 'preparing'
			? null
			: ctx.query.commission_statements({
					name: 'default',
					where: { run: { eq: run.id } },
					aggregate: { by: ['currency'], sum: [...FIGURES, 'unresolved'] }
				})
	);
	const totals = $derived(
		(paid?.current?.rows ?? []).map(({ key, sum }) => ({
			currency: key.currency,
			earned: sum?.earned ?? '0',
			adjustments: sum?.adjustments ?? '0',
			carried_in: sum?.carried_in ?? '0',
			amount: sum?.amount ?? '0',
			carried_out: sum?.carried_out ?? '0',
			to_recover: sum?.to_recover ?? '0',
			unresolved: Number(sum?.unresolved ?? 0)
		}))
	);
	const said = (name: Figure) => ctx.t(`models.commission_statements.fields.${name}`);
	const shown = $derived(
		FIGURES.filter((name) => ALWAYS.includes(name) || totals.some((row) => Number(row[name]) !== 0))
	);
	const figures = $derived(
		totals.map((row) => ({
			key: row.currency,
			figures: shown.map((name) => ({
				label: said(name),
				value: format({ kind: 'money' }, row[name], { locale: ctx.locale, currency: row.currency })
			}))
		}))
	);
	const unresolved = $derived(totals.reduce((count, row) => count + row.unresolved, 0));

	const act = use_act(ctx);
	const closeCtx = $derived(ctx.with({ update: { commission_runs: ['status'] } }));
	/** Closing it outright, or asking a commercial manager to. */
	const closes = $derived(
		view.mode !== 'create' && view.capabilities?.moves['status']?.includes('closed') === true
			? 'close'
			: view.mode !== 'create' &&
				  view.capabilities?.proposal_moves['status']?.includes('closed') === true
				? 'ask_to_close'
				: null
	);
	const draft = $derived(run?.status === 'draft' && !run.$approval ? run : null);
	const recordActions = $derived<readonly RecordAction[]>(
		draft !== null && closes !== null && closeCtx !== null
			? [
					{
						key: 'close',
						icon: 'lucide:lock',
						label: ctx.t(`commission.${closes}`),
						disabled: act.pending || !paid?.current,
						confirm: {
							title: ctx.t(`commission.${closes}_confirm`, {
								month,
								amount: payTotals(ctx, totals)
							}),
							body: ctx.t('commission.close_effect'),
							confirm_label: ctx.t(`commission.${closes}`),
							cancel_label: ctx.t('component.cancel')
						},
						run: () => {
							if (act.pending) return;
							act.run(
								closeCtx.update.commission_runs([
									{
										target: { id: draft.id, revision: draft.revision },
										set: { status: 'closed' }
									}
								])
							);
						}
					}
				]
			: []
	);
</script>

{#snippet runSummary()}
	<ReportTotals rows={paid?.current ? figures : null} labels={shown.map(said)} />
{/snippet}

<RecordShell
	{ctx}
	of="commission_runs"
	mode={view.mode}
	{...run === null
		? { values: view.mode === 'create' ? view.values : {} }
		: { id: run.id, title: month, subtitle: run.number }}
	record_actions={recordActions}
>
	{#if run !== null}
		<Stack size="fill" gap="md">
			{#if run.status === 'preparing'}
				<Alert.Root variant="info" size="sm">
					<Alert.Description>{ctx.t('commission.preparing', { month })}</Alert.Description>
				</Alert.Root>
			{:else if unresolved > 0}
				<Alert.Root variant="warning" size="sm">
					<Alert.Description>
						{ctx.t('commission.unresolved_notice', { count: unresolved })}
					</Alert.Description>
				</Alert.Root>
			{/if}
			<Form {ctx} of="commission_runs" mode={view.mode} id={run.id} record={run} size="content">
				<Section first name="commission_run">
					<Grid gap="md" minimum="compact">
						<Field {ctx} name="period" />
						<Field {ctx} name="kind" />
						<Field {ctx} name="status" />
						<Field {ctx} name="prepared_by" />
						<Field {ctx} name="prepared_at" />
						<Field {ctx} name="note" wide />
					</Grid>
				</Section>
			</Form>
			<Table
				{ctx}
				of="commission_statements"
				key="run_statements"
				hidden_where={{ run: { eq: run.id } }}
				order_by={[{ amount: 'desc' }]}
				page_size={50}
				columns={[
					'owner',
					'amount',
					'earned',
					'adjustments',
					'carried_in',
					'carried_out',
					'to_recover',
					'invoices',
					'unresolved'
				]}
				summary={paid !== null ? runSummary : undefined}
				toolbar={{
					title: ctx.t('models.commission_statements.label'),
					new: false,
					delete: false
				}}
			/>
		</Stack>
	{/if}
</RecordShell>
