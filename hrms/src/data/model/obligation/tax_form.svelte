<script lang="ts">
	/** The yearly form a task is about: filled in from the paid payslips, its detailed report, and what it still needs. */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Section } from '@norbital-ai/ui';
	import { async_action } from '@norbital-ai/ui/effect';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import type { Law } from '../jurisdiction/service/law.js';
	import {
		downloadTaxForm,
		downloadTaxReport,
		type Gap,
		type TaxForm
	} from './service/tax_forms.js';

	let {
		ctx,
		form,
		law,
		entity,
		due_on
	}: {
		ctx: PageContext;
		form: TaxForm;
		law: Law;
		entity: Id<'entity'>;
		due_on: string;
	} = $props();

	const clock = ctx.clock('day');
	// a yearly form is due in the year after the one it is for
	const year = $derived(String(Number(due_on.slice(0, 4)) - 1));
	const download = async_action((what: 'form' | 'report') => {
		const request = { form, law, entity, year };
		return (
			what === 'form'
				? downloadTaxForm(ctx, { ...request, today: clock.today })
				: downloadTaxReport(ctx, request)
		).pipe(Effect.mapError((error) => error.message));
	});
	const running = $derived(download.phase.status === 'running');
	const gaps = $derived<readonly Gap[]>(
		download.phase.status === 'succeeded' ? download.phase.value : []
	);
</script>

<Section name="tax_form" title={ctx.t(`obligation.tax.form.${form}`)} icon="lucide:file-down">
	<Stack gap="sm">
		<p class="text-sm leading-relaxed text-foreground">
			{ctx.t('obligation.tax.yearly', { year })}
		</p>
		<Cluster gap="sm">
			<Button disabled={running} onclick={() => download.run('form')}>
				{ctx.t('obligation.tax.download')}
			</Button>
			<Button variant="outline" disabled={running} onclick={() => download.run('report')}>
				{ctx.t('obligation.tax.report')}
			</Button>
		</Cluster>
		{#if download.phase.status === 'failed'}
			<p role="alert" class="text-sm text-destructive">{download.phase.error}</p>
		{:else if gaps.length > 0}
			<Stack gap="xs">
				<span class="text-xs font-medium text-muted-foreground">
					{ctx.t('obligation.tax.still_needed')}
				</span>
				{#each gaps as item (item.key)}
					<p class="text-sm leading-relaxed text-foreground">
						{ctx.t(item.key)}{#if item.names.length > 0}<span class="text-muted-foreground">
								{`: ${item.names.join(', ')}`}
							</span>{/if}
					</p>
				{/each}
			</Stack>
		{/if}
	</Stack>
</Section>
