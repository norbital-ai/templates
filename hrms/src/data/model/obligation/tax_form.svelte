<script lang="ts">
	/** The form a task is about: filled in from the paid payslips, downloaded, and what it still needs from a person. */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Section } from '@norbital-ai/ui';
	import { async_action } from '@norbital-ai/ui/effect';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import type { Law } from '../jurisdiction/service/law.js';
	import {
		downloadTaxForm,
		downloadWorkings,
		isPersonal,
		type Gap,
		type TaxForm
	} from './service/tax_forms.js';

	let {
		ctx,
		form,
		law,
		entity,
		due_on,
		employee
	}: {
		ctx: PageContext;
		form: TaxForm;
		law: Law;
		entity: Id<'entity'>;
		due_on: string;
		employee: Id<'employee_profile'> | null;
	} = $props();

	const clock = ctx.clock('day');
	const personal = $derived(isPersonal(form));
	// a company's form is due in the year after the one it is for
	const year = $derived(String(Number(due_on.slice(0, 4)) - (personal ? 0 : 1)));
	const request = $derived({
		form,
		law,
		entity,
		year,
		...(employee === null ? {} : { employee })
	});
	const download = async_action((what: 'form' | 'workings') =>
		(what === 'form'
			? downloadTaxForm(ctx, { ...request, today: clock.today, due_on })
			: downloadWorkings(ctx, request)
		).pipe(Effect.mapError((error) => error.message))
	);
	const running = $derived(download.phase.status === 'running');
	const gaps = $derived<readonly Gap[]>(
		download.phase.status === 'succeeded' ? download.phase.value : []
	);
</script>

<Section name="tax_form" title={ctx.t(`obligation.tax.form.${form}`)} icon="lucide:file-down">
	<Stack gap="sm">
		<p class="text-sm leading-relaxed text-foreground">
			{personal ? ctx.t('obligation.tax.personal') : ctx.t('obligation.tax.yearly', { year })}
		</p>
		<Cluster gap="sm">
			<Button disabled={running} onclick={() => download.run('form')}>
				{ctx.t('obligation.tax.download')}
			</Button>
			{#if !personal}
				<Button variant="outline" disabled={running} onclick={() => download.run('workings')}>
					{ctx.t('obligation.tax.workings')}
				</Button>
			{/if}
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
								({item.names.length}) {item.names.join(', ')}
							</span>{/if}
					</p>
				{/each}
			</Stack>
		{/if}
	</Stack>
</Section>
