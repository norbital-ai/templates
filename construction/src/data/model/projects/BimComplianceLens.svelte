<script lang="ts">
	/**
	 * BIM Workbench — Compliance lens (per-rule & smart-rule `sop_rules` lints only):
	 * Score header + authority filter + scannable findings table with hover Eye to isolate
	 * violating elements in the persistent 3D model and a slide-over sheet for remediation detail.
	 */
	import type { Row } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		EmptyState,
		enum_text,
		Icon,
		Sheet,
		Spinner,
		Table,
		TabStrip
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { classifyFindingResolution } from '../../../services/bim/remediation.js';
	import type { SopRule } from '../../../services/bim/schema.js';
	import ReportPreviewDialog from '../../../services/reports/ReportPreviewDialog.svelte';

	let {
		ctx,
		record,
		today,
		ruleByCode,
		focusedKey,
		canRerun,
		busy,
		onHighlight,
		onRerun
	}: {
		ctx: PageContext;
		record: Row<'projects'>;
		today: string;
		ruleByCode: ReadonlyMap<string, Pick<SopRule, 'metric' | 'threshold_num' | 'ifc_classes'>>;
		focusedKey: string | null;
		canRerun: boolean;
		busy: boolean;
		onHighlight: (expressIds: readonly number[], label: string, key: string) => void;
		onRerun: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const rawT = (key: string): string => {
		const words: { t(k: string): string } = ctx;
		return words.t(key);
	};

	type AuthorityFilter = 'all' | Row<'sop_rules'>['authority'];
	type FindingStatus = 'fail' | 'warning' | 'pass';

	const compliance = $derived(record.bim_compliance ?? null);
	const findings = $derived(compliance?.findings ?? []);

	let authorityFilter = $state<AuthorityFilter>('all');
	let reportOpen = $state(false);
	let inspectingCode = $state<string | null>(null);

	const authorityOptions = $derived([
		{ name: 'all' as const, title: t('timeline.filter_all') },
		...[...new Set(findings.map((f) => f.authority))].sort().map((auth) => ({
			name: auth,
			title: enum_text(auth, { t: rawT, model: 'sop_rules', field: 'authority' })
		}))
	]);

	const rows = $derived.by(() => {
		const rank = (status: FindingStatus): number =>
			status === 'fail' ? 0 : status === 'warning' ? 1 : 2;
		return findings
			.filter((f) => authorityFilter === 'all' || f.authority === authorityFilter)
			.sort((a, b) => rank(a.status) - rank(b.status) || a.rule_code.localeCompare(b.rule_code))
			.map((f) => ({
				id: f.rule_code,
				status: f.status,
				rule: `${f.rule_code} · ${f.rule_name}`,
				actual: f.actual,
				expected: f.expected,
				raw: f,
				resolution: classifyFindingResolution(f, ruleByCode.get(f.rule_code) ?? null)
			}));
	});

	type FindingRow = (typeof rows)[number];

	const inspectedRow = $derived(
		inspectingCode === null ? null : (rows.find((r) => r.id === inspectingCode) ?? null)
	);
</script>

{#snippet authorityControl()}
	{#if authorityOptions.length > 2}
		<TabStrip
			items={authorityOptions}
			value={authorityFilter}
			on_value_change={(name) => {
				const next = authorityOptions.find((option) => option.name === name)?.name;
				if (next !== undefined) authorityFilter = next;
			}}
			label={t('models.sop_rules.fields.authority')}
			level={3}
		/>
	{/if}
{/snippet}

{#snippet trailingTools()}
	<Inline gap="xs" align="center">
		{#if canRerun}
			<Button
				size="icon"
				variant="outline"
				disabled={busy}
				aria-label={t('bim_bench.rerun_lints')}
				hint={t('bim_bench.rerun_lints')}
				onclick={onRerun}
			>
				{#if busy}
					<Spinner class="size-3.5" />
				{:else}
					<Icon name="lucide:refresh-cw" class="size-3.5" />
				{/if}
			</Button>
		{/if}
		<Button
			size="icon"
			variant="outline"
			aria-label={t('reports.export_pdf')}
			hint={t('reports.export_pdf')}
			onclick={() => (reportOpen = true)}
		>
			<Icon name="lucide:file-text" class="size-3.5" />
		</Button>
	</Inline>
{/snippet}

{#snippet statusCell({ row }: { row: FindingRow })}
	{#if row.status === 'fail'}
		<Badge variant="destructive" class="text-tiny">{t('bim_bench.status_fail')}</Badge>
	{:else if row.status === 'warning'}
		<Badge variant="warning" class="text-tiny">{t('bim_bench.status_warn')}</Badge>
	{:else}
		<Badge variant="success" class="text-tiny">{t('bim_bench.status_pass')}</Badge>
	{/if}
{/snippet}

{#snippet actualCell({ row }: { row: FindingRow })}
	<span class="line-clamp-2 whitespace-normal text-xs text-foreground" title={row.actual}>
		{row.actual}
	</span>
{/snippet}

{#snippet ruleCell({ row }: { row: FindingRow })}
	<div class="min-w-0">
		<span class="block truncate text-label text-foreground" title={row.raw.rule_name}>
			{row.raw.rule_name}
		</span>
		<span class="block truncate font-mono text-tiny leading-tight text-muted-foreground">
			{row.raw.rule_code} · {enum_text(row.raw.authority, {
				t: rawT,
				model: 'sop_rules',
				field: 'authority'
			})}
		</span>
	</div>
{/snippet}

{#snippet rowActions(row: FindingRow)}
	{@const ids = row.raw.sample_express_ids ?? []}
	{@const active = focusedKey === row.id}
	<div class="flex items-center px-1">
		{#if ids.length > 0}
			<Button
				size="icon"
				variant={active ? 'secondary' : 'ghost'}
				class="size-7"
				aria-label={t('bim_review.inspect_3d')}
				hint={t('bim_review.inspect_3d')}
				onclick={(e) => {
					e.stopPropagation();
					onHighlight(ids, `${row.raw.rule_code} · ${row.raw.rule_name}`, row.id);
				}}
			>
				<Icon name="lucide:eye" class="size-3.5" />
			</Button>
		{/if}
		<Button
			size="icon"
			variant="ghost"
			class="size-7"
			aria-label={t('bim_bench.view_detail')}
			hint={t('bim_bench.view_detail')}
			onclick={(e) => {
				e.stopPropagation();
				inspectingCode = row.id;
			}}
		>
			<Icon name="lucide:info" class="size-3.5" />
		</Button>
	</div>
{/snippet}

<Stack gap="xs" size="fill">
	{#if compliance}
		<Surface tone="card" padding="sm" radius="control">
			<Cluster align="center" justify="between" gap="sm">
				<Inline gap="md" align="center">
					<Stack gap="none">
						<span class="text-meta">{t('bim_compliance.score_label')}</span>
						<span class="text-metric tabular-nums text-foreground">{compliance.score_pct}%</span>
					</Stack>
					<Inline gap="xs" align="center">
						<Badge variant="success" class="tabular-nums text-tiny">
							{`${compliance.pass_count} ${t('bim_bench.status_pass')}`}
						</Badge>
						{#if compliance.warn_count > 0}
							<Badge variant="warning" class="tabular-nums text-tiny">
								{`${compliance.warn_count} ${t('bim_bench.status_warn')}`}
							</Badge>
						{/if}
						{#if compliance.fail_count > 0}
							<Badge variant="destructive" class="tabular-nums text-tiny">
								{`${compliance.fail_count} ${t('bim_bench.status_fail')}`}
							</Badge>
						{/if}
					</Inline>
				</Inline>
			</Cluster>
		</Surface>

		{@render authorityControl()}
		<Bound size="fill">
			<Table
				{ctx}
				of={rows}
				key="bim:bench-compliance"
				on_open={(row) => {
					const ids = row.raw.sample_express_ids ?? [];
					if (ids.length > 0) {
						onHighlight(ids, `${row.raw.rule_code} · ${row.raw.rule_name}`, row.id);
					} else {
						inspectingCode = row.id;
					}
				}}
				row_class={(row) => (focusedKey === row.id ? 'bg-accent/40 [&>td]:bg-accent' : undefined)}
				row_trailing={rowActions}
				toolbar={{
					title: false,
					description: false,
					actions: false,
					filter: false,
					trailing: trailingTools,
					select: false,
					export: false,
					new: false
				}}
				columns={[
					{ field: 'status', label: t('bim_compliance.col_status'), width: 96, cell: statusCell },
					{ field: 'rule', label: t('bim_compliance.col_rule'), cell: ruleCell },
					{ field: 'actual', label: t('bim_compliance.col_current'), width: 192, cell: actualCell }
				]}
			/>
		</Bound>
	{:else}
		<EmptyState
			variant="card"
			icon="file"
			title={t('bim_bench.lens_compliance')}
			hint={t('compliance.no_bim_lints_hint')}
		>
			{#if canRerun}
				<Button variant="secondary" disabled={busy} onclick={onRerun}>
					{#if busy}
						<Spinner class="size-3.5" />
					{:else}
						<Icon name="lucide:shield-check" class="size-3.5" />
					{/if}
					{t('bim_bench.rerun_lints')}
				</Button>
			{/if}
		</EmptyState>
	{/if}
</Stack>

<Sheet
	open={inspectedRow !== null}
	on_open_change={(open) => !open && (inspectingCode = null)}
	title={inspectedRow?.rule ?? t('bim_bench.lens_compliance')}
	memory="construction:bim-compliance-detail"
>
	{#if inspectedRow}
		{@const f = inspectedRow.raw}
		<Bound size="content" inset>
			<Stack gap="md">
				<Cluster align="center" gap="xs">
					<Badge
						variant={f.status === 'fail'
							? 'destructive'
							: f.status === 'warning'
								? 'warning'
								: 'success'}
					>
						{f.status === 'fail'
							? t('bim_bench.status_fail')
							: f.status === 'warning'
								? t('bim_bench.status_warn')
								: t('bim_bench.status_pass')}
					</Badge>
					<Badge variant="outline" class="font-mono text-tiny">{f.rule_code}</Badge>
					{#if f.clause_ref}
						<span class="text-meta">{f.clause_ref}</span>
					{/if}
				</Cluster>

				<Surface tone="subtle" padding="sm" radius="control">
					<Stack gap="xs">
						<Inline justify="between" gap="sm">
							<span class="text-meta">{t('bim_compliance.col_current')}</span>
							<span class="font-mono text-xs text-foreground">{f.actual}</span>
						</Inline>
						<Inline justify="between" gap="sm">
							<span class="text-meta">{t('bim_compliance.expected')}</span>
							<span class="font-mono text-xs text-foreground">{f.expected}</span>
						</Inline>
						<Inline justify="between" gap="sm">
							<span class="text-meta">{t('bim_bench.col_affected')}</span>
							<span class="font-mono text-xs tabular-nums text-foreground">{f.affected_count}</span>
						</Inline>
					</Stack>
				</Surface>

				{#if f.remediation}
					<Stack gap="xs">
						<span class="text-overline">{t('models.sop_rules.fields.remediation')}</span>
						<p class="text-sm text-foreground">{f.remediation}</p>
					</Stack>
				{/if}

				{#if (f.sample_express_ids?.length ?? 0) > 0}
					<Button
						variant="secondary"
						onclick={() => {
							onHighlight(
								f.sample_express_ids ?? [],
								`${f.rule_code} · ${f.rule_name}`,
								f.rule_code
							);
							inspectingCode = null;
						}}
					>
						<Icon name="lucide:eye" class="size-3.5" />
						{t('bim_review.inspect_3d')}
					</Button>
				{/if}
			</Stack>
		</Bound>
	{/if}
</Sheet>

{#if reportOpen}
	<ReportPreviewDialog
		{ctx}
		kind="compliance_report"
		projectId={record.id}
		{today}
		onClose={() => (reportOpen = false)}
	/>
{/if}
