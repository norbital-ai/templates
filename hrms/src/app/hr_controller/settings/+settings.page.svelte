<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		AppShell,
		Cluster,
		Grid,
		Inline,
		Scroll,
		Split,
		Stack,
		Surface
	} from '@norbital-ai/ui/layout';
	import {
		Button,
		Combobox,
		Editor,
		EmptyState,
		Field,
		Form,
		RecordShell,
		Section,
		Table,
		Tabs,
		use_act
	} from '@norbital-ai/ui';
	import { LAW_DEPTH, lawsOf } from '../../../service/law_fold/+service.js';
	import { patchOf } from '../../../service/dated/+service.js';
	import {
		isJsonObject,
		jsonObject,
		type Json,
		type JsonObject
	} from '../../../service/foundation/+service.js';
	import LawBlock from './law_block.svelte';
	import LawChanges from './law_changes.svelte';
	import ResearchMissed from './research_missed.svelte';
	import LawRow, { type LawRowTarget } from '../../../lib/ui/settings/law_row.svelte';
	import { familyLabel } from '../../../lib/ui/settings/family_label.js';
	import LawSave from '../../../lib/ui/settings/law_save.svelte';
	import { lawChain, lawWrites } from '../../../lib/ui/settings/law_save.js';
	import LawTable from '../../../lib/ui/settings/law_table.svelte';
	import { paidPeriods, undatedChanges } from '../../../lib/ui/payroll/paid_period.svelte.js';
	import CatalogTabs from './catalog_tabs.svelte';

	let { ctx }: { ctx: AppPageContext<'hr_controller/settings', 'settings'> } = $props();
	const researchCtx = $derived(ctx.with({ run: ['statutory_research'] }));
	const lawEditCtx = $derived(
		ctx.with({ create: ['jurisdiction_change'], update: ['jurisdiction_change'] })
	);
	const canCreateFinding = $derived(ctx.with({ create: ['statutory_finding'] }) !== null);
	// fuselage-check:allow page-read-limit -- the laws of the countries the workspace serves, every one a choice
	const all = ctx.query.jurisdiction({ name: 'default', order_by: { code: 'asc' }, limit: 1000 });
	const clock = ctx.clock('day');
	let chosen = $state<string | null>(null);
	let picked = $state<string | null>(null);
	const day = $derived(picked ?? clock.today);
	const heads = $derived(all.current?.rows ?? []);
	const head = $derived(heads.find((row) => row.code === chosen) ?? heads[0]);
	// fuselage-check:allow page-read-waterfall -- the page opens on the first law of the list
	const read = $derived(head === undefined ? null : lawChain(ctx, head.code));
	const chain = $derived(read?.current?.rows ?? []);
	const law = $derived(
		head === undefined
			? undefined
			: lawsOf({ jurisdiction: [jsonObject(head)], jurisdiction_change: chain.map(jsonObject) })(
					head.code,
					day
				)
	);

	let editing = $state<LawRowTarget | null>(null);
	const open = (target: LawRowTarget) => (editing = target);
	const research = use_act(ctx);
	const blocks = [
		['conversions', 'settings_form.conversions', 'lucide:arrow-left-right'],
		['ledger', 'settings_form.ledger', 'lucide:book-open'],
		['work_regions', 'settings_form.work_regions', 'lucide:map-pin'],
		['employee_statutory_parameters', 'settings_form.employee_schema', 'lucide:user-cog'],
		['entity_statutory_parameters', 'settings_form.entity_schema', 'lucide:building-2']
	] as const;
	type Family = (typeof blocks)[number][0] | 'lookup';
	const CALENDAR = ['name', 'currency', 'timezone', 'tax_year_start_month', 'true_as_of'] as const;
	const paid = paidPeriods(ctx);

	// a view's law blocks are drafts its one Save commits, with the jurisdiction's own fields, as one write
	let drafts = $state<Partial<Record<Family, Json>>>({});
	let always = $state(false);
	let changesOn = $state<string | null>(null);
	const block = (value: Json | undefined): JsonObject => (isJsonObject(value) ? value : {});
	const patchFor = (families: readonly Family[]): JsonObject => {
		if (law === undefined) return {};
		const held = law.settings;
		const pick = (of: (family: Family) => Json | undefined) =>
			Object.fromEntries(families.map((family) => [family, block(of(family))]));
		return patchOf(
			pick((family) => held[family]),
			pick((family) => drafts[family] ?? held[family]),
			LAW_DEPTH
		);
	};
	const FAMILIES: readonly Family[] = [...blocks.map(([family]) => family), 'lookup'];
	const patch = $derived(patchFor(FAMILIES));
	const writes = () => {
		if (law === undefined || lawEditCtx === null || Object.keys(patch).length === 0) return [];
		const changes = lawWrites(chain, law, patch, always ? null : (changesOn ?? law.on));
		return [
			lawEditCtx.create.jurisdiction_change(changes.create),
			lawEditCtx.update.jurisdiction_change(changes.update)
		];
	};
	const reset = () => {
		drafts = {};
		always = false;
		changesOn = null;
	};
	const settled = (outcome: { kind: string }) => {
		if (outcome.kind === 'committed') reset();
	};
</script>

{#snippet general()}{#if head}<Form
			{ctx}
			of="jurisdiction"
			id={head.id}
			fields={CALENDAR}
			{writes}
			confirm={(draft) =>
				paid.question(
					undatedChanges(draft, ['currency', 'timezone', 'tax_year_start_month'], [undefined])
				)}
			on_outcome={settled}
			on_reset={reset}
		>
			<Stack gap="sm">
				<Section
					first
					name="settings_calendar"
					icon="lucide:calendar-days"
					title={ctx.t('settings_form.calendar')}
				>
					<Grid minimum="compact">
						{#each CALENDAR as name (name)}<Field {ctx} {name} />{/each}
					</Grid>
				</Section>
				{#if law}
					{#each blocks as [family, title, icon] (family)}
						<Section name="settings_{family}" {icon} title={ctx.t(title)} default_open={false}>
							<LawBlock {ctx} {law} {family} bind:draft={drafts[family]} />
						</Section>
					{/each}
				{/if}
			</Stack>
		</Form>{/if}{/snippet}

{#snippet families({ value }: { value: readonly string[] | undefined })}{(value ?? [])
		.map((family) => familyLabel(ctx, family))
		.join(', ')}{/snippet}

<!-- the change log is the law's changes; research is the automation that files them, started from here. Beside them,
	the open points: findings a person decides, and memos, which wait for what is not published yet -->
{#snippet changeLog()}{#if head}<Stack size="fill" gap="sm">
			{#if researchCtx !== null}<Inline justify="end">
					<ResearchMissed {ctx} code={head.code} />
					<Button
						variant="outline"
						disabled={research.pending}
						onclick={() => research.run(researchCtx.run('statutory_research', { code: head.code }))}
					>
						{ctx.t('scheduled.research')}
					</Button>
				</Inline>{/if}
			<Split
				size="fill"
				collapse="switch"
				switch_labels={[ctx.t('app.settings.open_points'), ctx.t('app.settings.change_log')]}
			>
				{#snippet start()}<Table
						{ctx}
						of="statutory_finding"
						key="settings-law"
						where={{ jurisdiction_code: { eq: head.code }, status: { eq: 'PROPOSED' } }}
						order_by={[{ updated_at: 'desc' }, { check_by: 'asc' }]}
						toolbar={{
							new: canCreateFinding
								? () =>
										ctx.open('statutory_finding', 'new', {
											values: { jurisdiction_code: head.code }
										})
								: false,
							delete: false,
							title: ctx.t('app.settings.open_points')
						}}
						columns={['title', { field: 'families', cell: families }, 'check_by', 'missing']}
					/>{/snippet}
				{#snippet end()}<Scroll name={ctx.t('app.settings.change_log')} size="fill" inset>
						<LawChanges {ctx} {chain} today={clock.today} />
					</Scroll>{/snippet}
			</Split>
		</Stack>{/if}{/snippet}

{#snippet lookup()}{#if law && head}<Form
			{ctx}
			of="jurisdiction"
			id={head.id}
			fields={CALENDAR}
			{writes}
			on_outcome={settled}
			on_reset={reset}
		>
			<LawBlock {ctx} {law} family="lookup" bind:draft={drafts.lookup} />
		</Form>{/if}{/snippet}

{#snippet catalog()}{#if law}<CatalogTabs {ctx} {law} on_open={open} />{/if}{/snippet}

{#snippet rules()}{#if law}<LawTable
			{ctx}
			name="rules"
			title={ctx.t('law_family.registered_rule')}
			rows={law.rows.registered_rule}
			columns={[
				'description',
				'code',
				'target_collection',
				'events',
				'reads',
				{ field: 'condition', as: 'code' },
				{ field: 'validate', as: 'code' }
			]}
			on_open={(code) => open({ family: 'registered_rule', code })}
			on_new={() => open({ family: 'registered_rule', code: null })}
		/>{/if}{/snippet}

{#snippet behaviour()}{#if law}<LawTable
			{ctx}
			name="registered_effects"
			title={ctx.t('law_family.registered_effect')}
			rows={law.rows.registered_effect}
			columns={[
				'description',
				'code',
				'name',
				'source_collection',
				'events',
				'target_collection',
				'target_action',
				{ field: 'condition', as: 'code' },
				{ field: 'effects', as: 'code' }
			]}
			on_open={(code) => open({ family: 'registered_effect', code })}
			on_new={() => open({ family: 'registered_effect', code: null })}
		/>{/if}{/snippet}

<AppShell
	title={ctx.t('app.settings.header_title')}
	description={ctx.t('v2.settings_help')}
	icon="lucide:settings-2"
	variant="full"
>
	{#snippet actions()}
		<Cluster gap="sm" align="center">
			<div class="min-w-0" {@attach ctx.ui.landmarks?.anchor('day')}>
				<Editor
					{ctx}
					name="law_on"
					kind={{ kind: 'date' }}
					value={day}
					on_change={(next) => (picked = next == null ? null : String(next))}
				/>
			</div>
			<div
				class="w-full max-w-72 min-w-0 flex-1 basis-56"
				{@attach ctx.ui.landmarks?.anchor('jurisdiction')}
			>
				<Combobox
					aria-label={ctx.t('app.settings.jurisdiction')}
					options={heads.map((row) => ({
						value: row.code,
						label: row.name,
						description: row.code,
						keywords: `${row.code} ${row.name}`
					}))}
					value={head?.code ?? null}
					on_change={(next) => (chosen = next)}
				/>
			</div>
		</Cluster>
	{/snippet}
	{#if head}{#key head.code}<RecordShell {ctx} of="jurisdiction" id={head.id} header={false}>
				<Stack size="fill" gap="sm">
					<Stack size="fill">
						<Tabs
							landmark="tabs"
							tabs={[
								{
									name: 'general',
									title: ctx.t('app.settings.general'),
									body: general,
									keep_alive: true
								},
								{
									name: 'lookup',
									title: ctx.t('app.settings.lookup'),
									body: lookup,
									keep_alive: true
								},
								{ name: 'catalog', title: ctx.t('app.settings.catalog'), body: catalog },
								{ name: 'rules', title: ctx.t('law_family.registered_rule'), body: rules },
								{
									name: 'behaviour',
									title: ctx.t('law_family.registered_effect'),
									body: behaviour
								},
								{ name: 'change_log', title: ctx.t('app.settings.change_log'), body: changeLog }
							]}
						/>
					</Stack>
					{#if law && Object.keys(patch).length > 0}
						<Surface tone="subtle" padding="sm" radius="control" class="shrink-0">
							<LawSave
								{ctx}
								id="law-effective-from"
								choose
								bind:always
								bind:date={() => changesOn ?? law.on, (next) => (changesOn = next)}
							/>
						</Surface>
					{/if}
				</Stack>
			</RecordShell>{/key}
	{:else}<EmptyState title={ctx.t('app.settings.choose_jurisdiction_empty')} />{/if}
</AppShell>

{#if law}
	<LawRow {ctx} {law} {chain} bind:target={editing} />
{/if}
