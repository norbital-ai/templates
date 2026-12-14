<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Editor,
		Field,
		Form,
		Picker,
		RecordShell,
		Section,
		confirm_action,
		open_record,
		use_act,
		use_record_controller,
		type FieldEditor,
		type Kind,
		type RecordView
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { Cluster, Grid, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import { lawsOf } from '../jurisdiction/service/law.js';
	import { jsonObject } from '../../../lib/foundation.js';
	import { idOf, idsOf } from '../../../lib/reads.js';
	import { lawChain } from '../../../lib/ui/settings/law_save.js';
	import { isHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import TaxFormSection from './tax_form.svelte';
	import { formOf } from './service/annual.js';

	let { view, ctx }: { view: RecordView<'obligation'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const fixedEntity = $derived(
		record?.entity_id ??
			(view.mode === 'create' && typeof view.values.entity_id === 'string'
				? view.values.entity_id
				: null)
	);
	const scopedEntity = $derived.by(() => {
		const raw = liveForm?.get('entity_id');
		return typeof raw === 'string' ? raw : fixedEntity;
	});

	const clock = ctx.clock('day');
	const entityRead = $derived(
		record === null
			? null
			: ctx.query({
					entity: { where: { id: { eq: record.entity_id } }, fields: ['settings_code'], limit: 1 }
				})
	);
	// Grouped tasks identify a run. Earlier pass reviews instead named a single payslip.
	// Resolve both inside the task's company before presenting a link.
	const runRead = $derived.by(() => {
		if (record === null) return null;
		const parts = record.occurrence_key.split(':');
		const last = parts.at(-1);
		if (last === undefined || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(last))
			return null;
		const legacy =
			parts.length === 3 && parts[0] === 'SG' && parts[1] === 'EP_SPASS_QUALIFYING_SALARY';
		const grouped =
			parts.at(-2) === 'RUN' ||
			(parts.length === 3 && parts[0] === 'SG' && parts[1] === 'CPF_AW_YEAR_END_RECALCULATION');
		if (!legacy && !grouped) return null;
		return ctx.query({
			payroll_run: {
				where: {
					entity_id: { eq: record.entity_id },
					...(legacy
						? { payslips: { some: { id: { eq: idOf('payslip', last) } } } }
						: { id: { eq: idOf('payroll_run', last) } })
				},
				fields: ['run_number', 'period'],
				limit: 1
			}
		});
	});
	const run = $derived(runRead?.current?.payroll_run.rows[0]);
	const cases = $derived(record?.cases ?? []);
	const people = $derived.by(() => {
		const ids = idsOf(
			'employee_profile',
			cases.flatMap((c) => (c.employee_id ? [c.employee_id] : []))
		);
		if (!ids.length) return null;
		return ctx.query({
			employee_profile: {
				where: {
					or: Array.from({ length: Math.ceil(ids.length / 1000) }, (_, i) => ({
						id: { in: ids.slice(i * 1000, (i + 1) * 1000) }
					}))
				},
				fields: ['name'],
				limit: 10000
			}
		});
	});
	const names = $derived(
		new Map<string, string>(people?.current?.employee_profile.rows.map((r) => [r.id, r.name]))
	);
	const employeeRead = $derived(
		record === null || record.employee_id === null
			? null
			: ctx.query({
					employee_profile: {
						where: { id: { eq: record.employee_id } },
						fields: ['name'],
						limit: 1
					}
				})
	);
	const employeeName = $derived(employeeRead?.current?.employee_profile.rows[0]?.name ?? null);
	const jurisdictionCode = $derived(entityRead?.current?.entity.rows[0]?.settings_code ?? null);
	const lawHead = $derived(
		jurisdictionCode === null
			? null
			: ctx.query({
					jurisdiction: { where: { code: { eq: jurisdictionCode } }, limit: 1 }
				})
	);
	const lawRead = $derived(jurisdictionCode === null ? null : lawChain(ctx, jurisdictionCode));
	const law = $derived.by(() => {
		const head = lawHead?.current?.jurisdiction.rows[0];
		const chain = lawRead?.current?.jurisdiction_change.rows;
		if (head === undefined || chain === undefined) return undefined;
		const day = record?.occurrence_key.startsWith('ANNUAL:')
			? record.occurrence_key.split(':')[1] + '-12-31'
			: (record?.due_on ?? clock.today);
		return lawsOf({ jurisdiction: [jsonObject(head)], jurisdiction_change: chain.map(jsonObject) })(
			head.code,
			day
		);
	});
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
		if (record === null) return null;
		if (record.occurrence_key.startsWith('ANNUAL:')) return null;
		const effectDesc = matchedEffect?.description;
		if (typeof effectDesc === 'string' && effectDesc.trim() !== '') return effectDesc.trim();
		const key = record.occurrence_key;
		if (key.startsWith('annual-particulars:'))
			return ctx.t('obligation.guidance.annual_particulars');
		if (key.startsWith('CONTRACT_RENEWAL:')) return ctx.t('obligation.guidance.contract_renewal');
		if (key.startsWith('recovery:')) return ctx.t('obligation.guidance.recovery');
		if (
			key.startsWith('entitlement-failure:') ||
			key.startsWith('event-kind:') ||
			key.startsWith('ledger-failure:')
		)
			return ctx.t('obligation.guidance.sync_failure');
		return null;
	});
	const references = $derived(
		!record?.occurrence_key.startsWith('ANNUAL:') &&
			Array.isArray(matchedEffect?.references) &&
			matchedEffect.references.length > 0
			? matchedEffect.references
			: null
	);
	const form = $derived(isHr(ctx) ? formOf(matchedEffect) : null);
	const done = use_act(ctx);
	const finishable = $derived(
		view.mode !== 'create' &&
			view.record.state === 'OPEN' &&
			!view.record.occurrence_key.startsWith('ANNUAL:') &&
			[
				...(view.capabilities?.moves['state'] ?? []),
				...(view.capabilities?.proposal_moves['state'] ?? [])
			].includes('FULFILLED')
	);
	const finish = () =>
		fork(
			confirm_action({
				title: ctx.t('obligation.done_confirm'),
				body: ctx.t('obligation.done_final'),
				confirm_label: ctx.t('obligation.done')
			}).pipe(
				Effect.map((agreed) => {
					if (!agreed || record === null) return;
					const target = { id: record.id, revision: record.revision };
					done.run(ctx.act({ 'obligation.update': [{ target, set: { state: 'FULFILLED' } }] }));
				})
			)
		);
	const REFERENCES_KIND: Kind = { kind: 'custom', of: 'references' };
</script>

{#snippet employeeEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="employee_profile"
		id={field.id}
		{...scopedEntity === null
			? {}
			: { where: { employment: { some: { entity_id: { eq: idOf('entity', scopedEntity) } } } } }}
		value={typeof field.value === 'string' ? field.value : null}
		disabled={field.disabled}
		invalid={field.error !== undefined}
		on_change={(next) => field.on_change(next)}
	/>
{/snippet}

{#snippet employmentEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="employment"
		id={field.id}
		{...scopedEntity === null ? {} : { where: { entity_id: { eq: idOf('entity', scopedEntity) } } }}
		value={typeof field.value === 'string' ? field.value : null}
		disabled={field.disabled}
		invalid={field.error !== undefined}
		on_change={(next) => field.on_change(next)}
	/>
{/snippet}

{#snippet doneButton()}{#if finishable}<Button disabled={done.pending} onclick={finish}>
			{ctx.t('obligation.done')}
		</Button>{/if}{/snippet}

<RecordShell
	{ctx}
	of="obligation"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
	footer_actions={doneButton}
>
	<Form
		{ctx}
		of="obligation"
		mode={view.mode === 'create' ? 'create' : 'update'}
		{...record === null
			? { values: view.mode === 'create' ? view.values : {} }
			: { id: record.id, record }}
	>
		{#snippet children()}
			{#if record === null}
				<Grid minimum="compact">
					{#if fixedEntity === null}<Field {ctx} name="entity_id" />{/if}
					<Field {ctx} name="employee_id" editor={employeeEditor} />
					<Field {ctx} name="employment_id" editor={employmentEditor} />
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
												open_record('employee_profile', record.employee_id);
										}}
									>
										{employeeName}
									</Button>
								</Cluster>
							{/if}
							{#if run !== undefined}
								{@const linked = run}
								<Cluster gap="xs">
									<Button variant="link" onclick={() => open_record('payroll_run', linked.id)}>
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
															open_record(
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
					{#if law !== undefined && form !== null && record.due_on !== null}
						{#key record.id}
							<TaxFormSection
								{ctx}
								{law}
								entity={record.entity_id}
								due_on={record.due_on}
								task={record.id}
								revision={record.revision}
								state={record.state}
								occurrence={record.occurrence_key}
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
							{#each record.occurrence_key.startsWith('ANNUAL:') ? ['title', 'due_on', 'fulfilled_on'] : ['title', 'due_on', 'fulfilled_on', 'evidence', 'waiver_reason', 'state'] as name (name)}<Field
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
