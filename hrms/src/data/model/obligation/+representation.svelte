<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Editor,
		Field,
		Form,
		RecordShell,
		Section,
		create_values,
		type InsertOf,
		type Kind,
		type RecordAction
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Stack } from '@norbital-ai/ui/layout';
	import { idOf, idsOf } from '../../../service/reads/io.js';
	import { pageLaws } from '../../../lib/ui/law.svelte.js';
	import ScopedPersonField from '../../../lib/ui/person/scoped_person_field.svelte';
	import TaxFormSection from './tax_form.svelte';
	import { formOf, yearOf } from './service/annual.js';

	let { view, ctx }: { view: ModelRecordView<'obligation'>; ctx: ModelPageContext<'obligation'> } =
		$props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const annual = $derived(record?.kind === 'ANNUAL_FILING');
	const given = create_values<InsertOf<'obligation'>>();
	const fixedEntity = $derived(record?.entity_id ?? given.entity_id ?? null);

	const clock = ctx.clock('day');
	const entityRead = $derived(
		record === null
			? null
			: ctx.query.entity({
					name: 'self_service',
					where: { id: { eq: record.entity_id } },
					limit: 1
				})
	);
	// a task of one run ends its key with that run, or with a payslip of it
	const runRead = $derived.by(() => {
		const last = record?.occurrence_key.split(':').at(-1) ?? '';
		if (record === null || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(last))
			return null;
		return ctx.query.payroll_run({
			name: 'default',
			where: {
				entity_id: { eq: record.entity_id },
				or: [
					{ id: { eq: idOf('payroll_run', last) } },
					{ payslips: { some: { id: { eq: idOf('payslip', last) } } } }
				]
			},
			omit: ['entity_id', 'pay_group_id', 'payslips'],
			limit: 1
		});
	});
	const run = $derived(runRead?.current?.rows[0]);
	const cases = $derived(record?.cases ?? []);
	const people = $derived.by(() => {
		const ids = idsOf(
			'employee_profile',
			cases.flatMap((c) => (c.employee_id ? [c.employee_id] : []))
		);
		if (!ids.length) return null;
		return ctx.query.employee_profile({
			name: 'named',
			where: {
				or: Array.from({ length: Math.ceil(ids.length / 1000) }, (_, i) => ({
					id: { in: ids.slice(i * 1000, (i + 1) * 1000) }
				}))
			},
			// fuselage-check:allow page-read-limit -- the names of the people one filing holds, read by their ids
			limit: 10000
		});
	});
	const names = $derived(new Map<string, string>(people?.current?.rows.map((r) => [r.id, r.name])));
	const employeeRead = $derived(
		record === null || record.employee_id === null
			? null
			: ctx.query.employee_profile({
					name: 'named',
					where: { id: { eq: record.employee_id } },
					limit: 1
				})
	);
	const employeeName = $derived(employeeRead?.current?.rows[0]?.name ?? null);
	const jurisdictionCode = $derived(entityRead?.current?.rows[0]?.settings_code ?? null);
	const laws = pageLaws(ctx, () => (jurisdictionCode === null ? [] : [jurisdictionCode]));
	const law = $derived(
		laws.on(
			jurisdictionCode,
			record?.kind === 'ANNUAL_FILING' ? `${yearOf(record)}-12-31` : (record?.due_on ?? clock.today)
		)
	);
	const matchedEffect = $derived.by(() => {
		if (record === null || law === undefined) return null;
		const parts = new Set(record.occurrence_key.split(':'));
		return (
			law.rows.registered_effect.find(
				(row) => typeof row.code === 'string' && parts.has(row.code)
			) ?? null
		);
	});
	const guidance = $derived.by(() => {
		if (record === null || annual) return null;
		const effectDesc = matchedEffect?.description;
		if (typeof effectDesc === 'string' && effectDesc.trim() !== '') return effectDesc.trim();
		switch (record.kind) {
			case 'ANNUAL_PARTICULARS':
				return ctx.t('obligation.guidance.annual_particulars');
			case 'CONTRACT_RENEWAL':
				return ctx.t('obligation.guidance.contract_renewal');
			case 'RECOVERY':
				return ctx.t('obligation.guidance.recovery');
			case 'SYNC_FAILURE':
				return ctx.t('obligation.guidance.sync_failure');
			default:
				return null;
		}
	});
	const references = $derived(
		!annual && Array.isArray(matchedEffect?.references) && matchedEffect.references.length > 0
			? matchedEffect.references
			: null
	);
	const hrCtx = $derived(ctx.for('manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'));
	const form = $derived(hrCtx !== null ? formOf(matchedEffect) : null);
	const finishable = $derived(
		view.mode !== 'create' &&
			view.record.state === 'OPEN' &&
			[
				...(view.capabilities?.moves['state'] ?? []),
				...(view.capabilities?.proposal_moves['state'] ?? [])
			].includes('FULFILLED')
	);
	const updateCtx = $derived(ctx.with({ update: { obligation: ['state'] } }));
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (!finishable || record === null || updateCtx === null) return [];
		const target = { id: record.id, revision: record.revision };
		const label = ctx.t('obligation.done');
		const updater = updateCtx;
		return [
			{
				key: 'mark-done',
				icon: 'lucide:check',
				label,
				confirm: {
					title: ctx.t('obligation.done_confirm'),
					body: ctx.t('obligation.done_final'),
					confirm_label: label
				},
				run: () => {
					if (record === null || record.id !== target.id) return;
					return updater.update.obligation([{ target, set: { state: 'FULFILLED' } }]);
				}
			}
		];
	});
	const REFERENCES_KIND: Kind = { kind: 'custom', of: 'references' };
</script>

<RecordShell
	{ctx}
	of="obligation"
	mode={view.mode}
	{...record === null ? { values: given } : { id: record.id }}
	record_actions={recordActions}
>
	<Form
		{ctx}
		of="obligation"
		mode={view.mode === 'create' ? 'create' : 'update'}
		{...record === null ? { values: given } : { id: record.id, record }}
	>
		{#snippet children()}
			{#if record === null}
				<Grid minimum="compact">
					{#if fixedEntity === null}<Field {ctx} name="entity_id" />{/if}
					<ScopedPersonField {ctx} name="employee_id" entityId={fixedEntity} />
					<ScopedPersonField {ctx} entityId={fixedEntity} />
					<Field {ctx} name="title" />
					<Field {ctx} name="due_on" />
				</Grid>
			{:else}
				{@const explained =
					run !== undefined || employeeName !== null || guidance !== null || references !== null}
				<Stack gap="md">
					{#if explained}
						<Section
							name="obligation_guidance"
							first
							title={ctx.t('obligation.what_to_do')}
							icon="lucide:info"
						>
							{#if record.employee_id !== null && employeeName !== null}
								<Cluster gap="xs" align="center">
									<span class="text-xs font-medium text-muted-foreground">
										{ctx.t('obligation.employee')}
									</span>
									<Button
										variant="link"
										onclick={() => {
											if (record.employee_id !== null)
												ctx.open('employee_profile', record.employee_id);
										}}
									>
										{employeeName}
									</Button>
								</Cluster>
							{/if}
							{#if run !== undefined}
								{@const linked = run}
								<Cluster gap="xs">
									<Button variant="link" onclick={() => ctx.open('payroll_run', linked.id)}>
										{ctx.t('obligation.open_run', {
											number: String(linked.run_number),
											period: linked.period
										})}
									</Button>
								</Cluster>
							{/if}
							{#if guidance !== null}
								<p class="text-sm leading-relaxed text-foreground">{guidance}</p>
							{/if}
							{#if references !== null}
								<Stack gap="xs">
									<span class="text-xs font-medium text-muted-foreground">
										{ctx.t('obligation.legal_basis')}
									</span>
									<Editor
										{ctx}
										name="references"
										kind={REFERENCES_KIND}
										value={references}
										on_change={() => {}}
										readonly
									/>
								</Stack>
							{/if}
						</Section>
					{/if}
					{#if cases.length}
						<Section
							name="cases"
							title={ctx.t('models.obligation.fields.cases')}
							icon="lucide:list-checks"
						>
							<Stack gap="sm">
								{#each cases as item, index (item.occurrence_key)}
									{@const name = item.employee_id ? names.get(item.employee_id) : null}
									<Stack gap="xs">
										<Cluster gap="sm" align="center">
											{#if item.employee_id && name}
												<Button
													variant="link"
													onclick={() => {
														if (item.employee_id)
															ctx.open(
																'employee_profile',
																idOf('employee_profile', item.employee_id)
															);
													}}
												>
													{name}
												</Button>
											{:else}
												<span class="text-sm font-medium">
													{ctx.t('obligation.case_number', { number: String(index + 1) })}
												</span>
											{/if}
											{#if item.due_on}<span class="text-sm text-muted-foreground">
													{ctx.t('models.obligation.fields.due_on')}
													{item.due_on}
												</span>{/if}
										</Cluster>
										<p class="text-sm leading-relaxed">{item.title}</p>
									</Stack>
								{/each}
							</Stack>
						</Section>
					{/if}
					{#if law !== undefined && form !== null && hrCtx !== null && annual}
						{#key record.id}
							<TaxFormSection
								ctx={hrCtx}
								{law}
								entity={record.entity_id}
								task={record.id}
								revision={record.revision}
								state={record.state}
								occurrence={record.occurrence_key}
								figures={record.tax_figures}
								details={record.tax_inputs}
							/>
						{/key}
					{/if}
					<Section
						name="obligation_details"
						first={!explained}
						title={ctx.t('obligation.details')}
						icon="lucide:clipboard-check"
					>
						<Grid minimum="compact">
							{#each annual ? ['title', 'due_on', 'fulfilled_on'] : ['title', 'due_on', 'fulfilled_on', 'evidence', 'waiver_reason', 'state'] as name (name)}<Field
									{ctx}
									{name}
								/>{/each}
						</Grid>
					</Section>
				</Stack>
			{/if}
		{/snippet}
	</Form>
</RecordShell>
