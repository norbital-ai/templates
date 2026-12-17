<script lang="ts">
	/**
	 * BIM Workbench — Classify & Clean lens (continuous core bench):
	 * Lists unique BIM assets/classifications with 1-click 3D highlight, manual reclassification,
	 * AI proposal approve/reject, new Item Matrix item creation, re-run, and Clean .ifc export.
	 * Works both with full `asset_mappings` + `ExtractedBimModel` AND estimate-only fallback.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		Combobox,
		type ComboboxOption,
		EmptyState,
		enum_text,
		FieldControl,
		Icon,
		Image,
		Input,
		open_record,
		Picker,
		SegmentedControl,
		type SegmentedOption,
		Sheet,
		Spinner,
		Table,
		use_act
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import type { AssetMappingRef } from '../../../lib/bim/reclassify.js';
	import type {
		BimTakeoffLine,
		ContinuityMode,
		ExtractedBimModel
	} from '../../../lib/bim/schema.js';

	type FilterMode = 'all' | 'unmatched' | 'proposals';

	export type ClassifyRowItem = {
		readonly id: string;
		readonly label: string;
		readonly ifc_class: string;
		readonly service: string | null;
		readonly continuity: ContinuityMode;
		readonly size_mm: string | null;
		readonly element_count: number;
		readonly matrix_code: string | null;
		readonly classification_name: string | null;
		readonly status: 'matched' | 'unmatched' | 'proposal';
		readonly express_ids: readonly number[];
		readonly mapping: AssetMappingRef | null;
		readonly archetype_id: string | null;
		readonly line_key: string | null;
	};

	let {
		ctx,
		extracted,
		mappings,
		estimateLines,
		matrixIdByCode,
		focusedKey,
		filter = $bindable<FilterMode>('all'),
		canEdit,
		canCreateItem,
		canRerun,
		locked = false,
		busy,
		cleaningIfc,
		onHighlight,
		onReclassify,
		onOpenNewItem,
		onRerun,
		onUnlock,
		onDownloadCleanIfc,
		onProposalDecided
	}: {
		ctx: PageContext;
		extracted: ExtractedBimModel | null;
		mappings: readonly AssetMappingRef[];
		estimateLines: readonly BimTakeoffLine[];
		matrixIdByCode: ReadonlyMap<string, Id<'item_matrix'>>;
		focusedKey: string | null;
		filter?: FilterMode;
		canEdit: boolean;
		canCreateItem: boolean;
		canRerun: boolean;
		locked?: boolean;
		busy: boolean;
		cleaningIfc: boolean;
		onHighlight: (expressIds: readonly number[], label: string, key: string) => void;
		onReclassify: (input: {
			readonly target: ClassifyRowItem;
			readonly nextItemId: Id<'item_matrix'> | null;
			readonly ifcClass?: string;
			readonly service?: string | null;
			readonly continuity?: ContinuityMode;
		}) => void;
		onOpenNewItem: (target?: ClassifyRowItem | null) => void;
		onRerun: () => void;
		onUnlock?: () => void;
		onDownloadCleanIfc?: () => void;
		onProposalDecided: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const uid = $props.id();
	const rawT = (key: string): string => {
		const words: { t(k: string): string } = ctx;
		return words.t(key);
	};

	type EditDraft = {
		readonly id: string;
		readonly itemId: Id<'item_matrix'> | null;
		readonly ifcClass: string;
		readonly service: string;
		readonly continuity: ContinuityMode;
	};

	let editDraft = $state<EditDraft | null>(null);
	const decider = use_act(ctx);

	const archBySig = $derived(
		new Map(
			(extracted?.archetypes ?? []).flatMap((a) => (a.signature ? [[a.signature, a] as const] : []))
		)
	);
	const expressIdsByArch = $derived.by(() => {
		const map = new Map<string, number[]>();
		for (const b of extracted?.buckets ?? []) {
			const list = map.get(b.archetype_id) ?? [];
			for (const id of b.element_ids?.length ? b.element_ids : b.sample_express_ids) {
				if (list.length >= 200) break;
				list.push(id);
			}
			map.set(b.archetype_id, list);
		}
		return map;
	});
	const expressIdsByCode = $derived.by(() => {
		const map = new Map<string, number[]>();
		for (const line of estimateLines) {
			if (!line.matrix_code || !line.sample_express_ids?.length) continue;
			const list = map.get(line.matrix_code) ?? [];
			for (const id of line.sample_express_ids) {
				if (list.length >= 120) break;
				if (!list.includes(id)) list.push(id);
			}
			map.set(line.matrix_code, list);
		}
		return map;
	});

	const allRows = $derived.by<readonly ClassifyRowItem[]>(() => {
		if (mappings.length > 0) {
			return mappings.map((m) => {
				const arch = archBySig.get(m.signature) ?? null;
				const ids =
					(arch ? expressIdsByArch.get(arch.archetype_id) : undefined) ??
					(m.item_id?.code ? expressIdsByCode.get(m.item_id.code) : undefined) ??
					[];
				const status: ClassifyRowItem['status'] =
					m.$approval != null ? 'proposal' : m.item_id != null ? 'matched' : 'unmatched';
				return {
					id: m.id,
					label: m.label,
					ifc_class: m.ifc_class,
					service: m.service,
					continuity: m.continuity,
					size_mm: m.size_mm ?? null,
					element_count: arch?.total_count ?? ids.length,
					matrix_code: m.item_id?.code ?? null,
					classification_name: m.item_id?.name ?? null,
					status,
					express_ids: ids,
					mapping: m,
					archetype_id: arch?.archetype_id ?? null,
					line_key: null
				};
			});
		}

		// Estimate-only fallback (e.g. seeded projects before re-parse)
		const grouped = new Map<
			string,
			{
				key: string;
				label: string;
				ifc_class: string;
				matrix_code: string | null;
				count: number;
				ids: number[];
				status: 'matched' | 'unmatched';
				line_key: string;
			}
		>();
		for (const line of estimateLines) {
			if (line.quantity_basis === 'derived') continue;
			const key = line.matrix_code ?? `${line.ifc_class}::${line.classification}`;
			const prev = grouped.get(key);
			const isUnmatched = line.status === 'unmatched' || !line.matrix_code;
			if (!prev) {
				grouped.set(key, {
					key,
					label: line.classification,
					ifc_class: line.ifc_class,
					matrix_code: line.matrix_code ?? null,
					count: line.element_count,
					ids: [...(line.sample_express_ids ?? [])],
					status: isUnmatched ? 'unmatched' : 'matched',
					line_key: line.asset_key
				});
			} else {
				prev.count += line.element_count;
				for (const eid of line.sample_express_ids ?? []) {
					if (prev.ids.length >= 120) break;
					if (!prev.ids.includes(eid)) prev.ids.push(eid);
				}
			}
		}
		return [...grouped.values()].map((g) => ({
			id: g.key,
			label: g.label,
			ifc_class: g.ifc_class,
			service: null,
			continuity: 'discontiguous' as const,
			size_mm: null,
			element_count: g.count,
			matrix_code: g.matrix_code,
			classification_name: g.matrix_code ? g.label : null,
			status: g.status,
			express_ids: g.ids,
			mapping: null,
			archetype_id: null,
			line_key: g.line_key
		}));
	});

	const unmatchedCount = $derived(allRows.filter((r) => r.status === 'unmatched').length);
	const proposalCount = $derived(allRows.filter((r) => r.status === 'proposal').length);

	const visibleRows = $derived.by(() => {
		const rank = (r: ClassifyRowItem) =>
			r.status === 'proposal' ? 0 : r.status === 'unmatched' ? 1 : 2;
		const filtered =
			filter === 'unmatched'
				? allRows.filter((r) => r.status === 'unmatched')
				: filter === 'proposals'
					? allRows.filter((r) => r.status === 'proposal')
					: allRows;
		return [...filtered]
			.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label))
			.map((item) => ({
				id: item.id,
				asset: item.label,
				classification: item.matrix_code ?? t('bim_costing.status_unmatched'),
				raw: item
			}));
	});

	type TableRow = (typeof visibleRows)[number];

	const editingItem = $derived.by(() => {
		const draft = editDraft;
		return draft === null ? null : (allRows.find((r) => r.id === draft.id) ?? null);
	});

	function openEditorFor(item: ClassifyRowItem): void {
		editDraft = {
			id: item.id,
			itemId:
				item.mapping?.item_id?.id ??
				(item.matrix_code ? (matrixIdByCode.get(item.matrix_code) ?? null) : null),
			ifcClass: item.ifc_class,
			service: item.service ?? '',
			continuity: item.continuity
		};
	}

	function patchEditDraft(patch: Partial<Omit<EditDraft, 'id'>>): void {
		if (!editDraft) return;
		editDraft = { ...editDraft, ...patch };
	}

	const continuityOptions = $derived<readonly ComboboxOption<ContinuityMode>[]>([
		{
			value: 'discontiguous',
			label: enum_text('discontiguous', { t: rawT, model: 'asset_mappings', field: 'continuity' }),
			icon: 'lucide:box'
		},
		{
			value: 'contiguous_linear',
			label: enum_text('contiguous_linear', {
				t: rawT,
				model: 'asset_mappings',
				field: 'continuity'
			}),
			icon: 'lucide:git-commit-horizontal'
		},
		{
			value: 'contiguous_planar',
			label: enum_text('contiguous_planar', {
				t: rawT,
				model: 'asset_mappings',
				field: 'continuity'
			}),
			icon: 'lucide:layers'
		}
	]);

	const filterOptions = $derived<readonly SegmentedOption<FilterMode>[]>([
		{ value: 'all', label: t('timeline.filter_all'), count: allRows.length },
		...(unmatchedCount > 0
			? [
					{
						value: 'unmatched' as const,
						label: t('bim_costing.status_unmatched'),
						count: unmatchedCount
					}
				]
			: []),
		...(proposalCount > 0
			? [
					{
						value: 'proposals' as const,
						label: t('bim_bench.proposals'),
						count: proposalCount
					}
				]
			: [])
	]);

	const requestOf = (item: ClassifyRowItem) =>
		item.status === 'proposal' ? item.mapping?.$approval : undefined;
	const decide = (
		request: NonNullable<ReturnType<typeof requestOf>>,
		decision: 'approve' | 'reject'
	) =>
		ctx.approvals.decide(request.request_id, {
			revision: request.revision,
			decision,
			...(decision === 'reject' ? { reason: t('bim_step.rejected_in_workbench') } : {})
		});
	/** The requests holding the selected proposals. */
	const requestsIn = (selected: readonly string[]) => [
		...new Map(
			allRows.flatMap((item) => {
				const request = requestOf(item);
				return request && selected.includes(item.id)
					? [[request.request_id, request] as const]
					: [];
			})
		).values()
	];
	const noProposals = (selected: readonly string[]) =>
		requestsIn(selected).length === 0 ? t('bim_bench.select_proposals_hint') : null;
	const decideSelected = (selected: readonly string[], decision: 'approve' | 'reject') =>
		Effect.forEach(requestsIn(selected), (request) => decide(request, decision), {
			discard: true
		}).pipe(Effect.ensuring(Effect.sync(onProposalDecided)));

	function decideProposal(item: ClassifyRowItem, decision: 'approve' | 'reject'): void {
		const request = requestOf(item);
		if (!request) return;
		decider.run(decide(request, decision), {
			saved:
				decision === 'approve'
					? t('bim_step.proposal_approved', { code: item.matrix_code ?? item.label })
					: t('bim_step.proposal_rejected', { code: item.matrix_code ?? item.label }),
			then: onProposalDecided
		});
	}

	function saveEdit(): void {
		const target = editingItem;
		const draft = editDraft;
		if (!target || !draft) return;
		onReclassify({
			target,
			nextItemId: draft.itemId,
			ifcClass: draft.ifcClass.trim().toUpperCase() || target.ifc_class,
			service: draft.service.trim().toLowerCase() || null,
			continuity: draft.continuity
		});
		editDraft = null;
	}
</script>

{#snippet filterControl()}
	{#if filterOptions.length > 1}
		<SegmentedControl
			options={filterOptions}
			value={filter}
			on_change={(next) => (filter = next)}
			label={t('bim_bench.lens_classify')}
		/>
	{/if}
{/snippet}

{#snippet trailingTools()}
	<Inline gap="xs" align="center">
		{#if canCreateItem}
			<Button
				size="icon"
				variant="outline"
				aria-label={t('bim_step.new_matrix_title')}
				hint={t('bim_step.new_matrix_title')}
				onclick={() => onOpenNewItem(null)}
			>
				<Icon name="lucide:plus" class="size-3.5" />
			</Button>
		{/if}
		{#if canRerun}
			<Button
				size="icon"
				variant="outline"
				disabled={busy}
				aria-label={t('bim_bench.rerun_classify')}
				hint={t('bim_bench.rerun_classify')}
				onclick={onRerun}
			>
				{#if busy}
					<Spinner class="size-3.5" />
				{:else}
					<Icon name="lucide:refresh-cw" class="size-3.5" />
				{/if}
			</Button>
		{/if}
		{#if onDownloadCleanIfc}
			<Button
				size="icon"
				variant="outline"
				disabled={cleaningIfc}
				aria-label={t('bim_step.download_clean_ifc')}
				hint={t('bim_step.download_clean_ifc')}
				onclick={onDownloadCleanIfc}
			>
				{#if cleaningIfc}
					<Spinner class="size-3.5" />
				{:else}
					<Icon name="lucide:download" class="size-3.5" />
				{/if}
			</Button>
		{/if}
	</Inline>
{/snippet}

{#snippet assetCell({ row }: { row: TableRow })}
	{@const item = row.raw}
	<div class="flex min-w-0 items-center gap-2">
		{#if item.mapping?.picture}
			<Image
				src={ctx.file_url(item.mapping.picture, { preview: 512 })}
				alt={item.label}
				class="size-6 shrink-0 rounded-inset border border-border"
				image_class="object-cover"
			/>
		{:else}
			<Icon name="lucide:box" class="size-3.5 shrink-0 text-muted-foreground" />
		{/if}
		<div class="min-w-0 flex-1">
			<span class="block truncate text-sm" title={item.label}>
				{item.label}
			</span>
			<span class="block truncate font-mono text-tiny leading-tight text-muted-foreground">
				{item.ifc_class}{#if item.service}
					· {item.service}{/if}{#if item.element_count > 0}
					· {item.element_count}{/if}
			</span>
		</div>
	</div>
{/snippet}

{#snippet classificationCell({ row }: { row: TableRow })}
	{@const item = row.raw}
	{#if item.status === 'proposal'}
		<Badge variant="warning" class="text-tiny">{t('bim_step.pending_approval')}</Badge>
	{:else if item.matrix_code}
		<div class="min-w-0">
			<span class="block truncate font-mono text-xs text-foreground">{item.matrix_code}</span>
			{#if item.classification_name && item.classification_name !== item.label}
				<span class="block truncate text-tiny text-muted-foreground">
					{item.classification_name}
				</span>
			{/if}
		</div>
	{:else}
		<button
			type="button"
			class="inline-flex cursor-pointer items-center"
			onclick={(e) => {
				e.stopPropagation();
				if (canEdit) openEditorFor(item);
			}}
		>
			<Badge variant="outline" class="text-tiny text-tone-warning-text">
				{t('bim_costing.status_unmatched')}
			</Badge>
		</button>
	{/if}
{/snippet}

{#snippet rowActions(row: TableRow)}
	{@const item = row.raw}
	{@const active = focusedKey === item.id}
	<div class="flex items-center px-1">
		{#if item.status === 'proposal' && canEdit}
			<Button
				size="icon"
				variant="ghost"
				class="size-7"
				disabled={decider.pending}
				aria-label={t('bim_step.approve')}
				hint={t('bim_step.approve')}
				onclick={(e) => {
					e.stopPropagation();
					decideProposal(item, 'approve');
				}}
			>
				<Icon name="lucide:check" class="size-3.5 text-tone-success-text" />
			</Button>
			<Button
				size="icon"
				variant="ghost"
				class="size-7"
				disabled={decider.pending}
				aria-label={t('bim_step.reject')}
				hint={t('bim_step.reject')}
				onclick={(e) => {
					e.stopPropagation();
					decideProposal(item, 'reject');
				}}
			>
				<Icon name="lucide:x" class="size-3.5 text-tone-destructive-text" />
			</Button>
		{/if}
		<Button
			size="icon"
			variant={active ? 'secondary' : 'ghost'}
			class="size-7"
			disabled={item.express_ids.length === 0}
			aria-label={t('bim_review.inspect_3d')}
			hint={t('bim_review.inspect_3d')}
			onclick={(e) => {
				e.stopPropagation();
				onHighlight(item.express_ids, item.label, item.id);
			}}
		>
			<Icon name="lucide:eye" class="size-3.5" />
		</Button>
		{#if canEdit && item.status !== 'proposal'}
			<Button
				size="icon"
				variant="ghost"
				class="size-7"
				aria-label={t('bim_bench.reclassify')}
				hint={t('bim_bench.reclassify')}
				onclick={(e) => {
					e.stopPropagation();
					openEditorFor(item);
				}}
			>
				<Icon name="lucide:pencil" class="size-3.5" />
			</Button>
		{/if}
	</div>
{/snippet}

<Stack gap="xs" size="fill">
	{#if locked}
		<Surface tone="subtle" padding="xs" radius="control">
			<Cluster align="center" justify="between" gap="xs">
				<Inline gap="xs" align="center" class="min-w-0">
					<Icon name="lucide:lock" class="size-3.5 shrink-0 text-muted-foreground" />
					<span class="min-w-0 truncate text-xs text-muted-foreground">
						{t('bim_costing.locked_hint')}
					</span>
				</Inline>
				{#if onUnlock}
					<Button variant="outline" onclick={onUnlock}>
						{t('bim_bench.unlock_estimate')}
					</Button>
				{/if}
			</Cluster>
		</Surface>
	{/if}
	{#if allRows.length === 0}
		<EmptyState
			variant="card"
			icon="file"
			title={t('bim_bench.lens_classify')}
			hint={t('bim_costing.assets_empty')}
		/>
	{:else}
		{@render filterControl()}
		<Bound size="fill">
			<Table
				{ctx}
				of={visibleRows}
				key="bim:bench-classify"
				on_open={(row) => {
					if (row.raw.express_ids.length > 0) {
						onHighlight(row.raw.express_ids, row.raw.label, row.raw.id);
					} else if (canEdit && row.raw.status !== 'proposal') {
						openEditorFor(row.raw);
					}
				}}
				row_class={(row) => (focusedKey === row.id ? 'bg-accent/40 [&>td]:bg-accent' : undefined)}
				row_trailing={rowActions}
				toolbar={{
					title: false,
					description: false,
					actions: canEdit
						? [
								{
									icon: 'lucide:check',
									name: t('bim_bench.approve_selected'),
									description: t('bim_bench.approve_selected_desc'),
									requires_selection: true,
									disabled: noProposals,
									run: (selected) => decideSelected(selected, 'approve')
								},
								{
									icon: 'lucide:x',
									name: t('bim_bench.reject_selected'),
									description: t('bim_bench.reject_selected_desc'),
									requires_selection: true,
									disabled: noProposals,
									run: (selected) => decideSelected(selected, 'reject')
								}
							]
						: false,
					filter: false,
					trailing: trailingTools,
					select: canEdit,
					export: false,
					new: false
				}}
				columns={[
					{ field: 'asset', label: t('bim_review.col_asset'), cell: assetCell },
					{
						field: 'classification',
						label: t('bim_costing.col_classification'),
						width: 148,
						cell: classificationCell
					}
				]}
			/>
		</Bound>
	{/if}
</Stack>

<Sheet
	open={editingItem !== null && editDraft !== null}
	on_open_change={(open) => !open && (editDraft = null)}
	title={editingItem?.label ?? t('bim_bench.reclassify')}
	memory="construction:bim-reclassify-asset"
>
	{#if editingItem && editDraft}
		{@const item = editingItem}
		{@const draft = editDraft}
		<Bound size="content" inset>
			<Stack gap="md">
				{#if item.mapping?.picture}
					<Surface tone="subtle" padding="xs" radius="control">
						<Image
							src={ctx.file_url(item.mapping.picture, { preview: 512 })}
							alt={item.label}
							class="mx-auto size-40 rounded-inset"
							image_class="object-contain"
						/>
					</Surface>
				{/if}

				{#if item.status === 'proposal'}
					<Alert.Root variant="warning">
						<Alert.Title>{t('bim_step.held_by_proposal')}</Alert.Title>
					</Alert.Root>
				{/if}

				<Stack gap="xs">
					<Cluster align="center" justify="between" gap="xs">
						<label for={`${uid}-item-matrix`} class="text-label">
							{t('models.item_matrix.singular')}
						</label>
						{#if canCreateItem}
							<Button
								variant="ghost"
								onclick={() => {
									const current = item;
									editDraft = null;
									onOpenNewItem(current);
								}}
							>
								<Icon name="lucide:plus" class="size-3" />
								{t('bim_bench.new_item_short')}
							</Button>
						{/if}
					</Cluster>
					<Picker
						{ctx}
						id={`${uid}-item-matrix`}
						of="item_matrix"
						where={{
							category: { eq: 'bim_asset' },
							quantity_basis: { ne: 'derived' },
							active: { eq: true }
						}}
						value={draft.itemId}
						disabled={!canEdit || item.status === 'proposal'}
						on_change={(next) => patchEditDraft({ itemId: next })}
					/>
				</Stack>

				{#if item.mapping}
					<Grid minimum="compact" gap="sm">
						<FieldControl
							id={`${uid}-ifc-class`}
							label={t('models.asset_mappings.fields.ifc_class')}
						>
							<Input
								id={`${uid}-ifc-class`}
								value={draft.ifcClass}
								oninput={(e) => patchEditDraft({ ifcClass: e.currentTarget.value })}
								disabled={!canEdit || item.status === 'proposal'}
								class="font-mono text-xs"
							/>
						</FieldControl>
						<FieldControl
							id={`${uid}-continuity`}
							label={t('models.asset_mappings.fields.continuity')}
						>
							<Combobox
								id={`${uid}-continuity`}
								options={continuityOptions}
								value={draft.continuity}
								searchable={false}
								disabled={!canEdit || item.status === 'proposal'}
								on_change={(next) => {
									if (next) patchEditDraft({ continuity: next });
								}}
							/>
						</FieldControl>
						<FieldControl id={`${uid}-service`} label={t('models.asset_mappings.fields.service')}>
							<Input
								id={`${uid}-service`}
								value={draft.service}
								oninput={(e) => patchEditDraft({ service: e.currentTarget.value })}
								disabled={!canEdit || item.status === 'proposal'}
								placeholder={t('bim_review.service_placeholder')}
								class="font-mono text-xs"
							/>
						</FieldControl>
					</Grid>
				{/if}

				<Cluster justify="between" align="center" gap="xs">
					{#if item.mapping}
						{@const mappingId = item.mapping.id}
						<Button variant="ghost" onclick={() => open_record('asset_mappings', mappingId)}>
							<Icon name="lucide:arrow-up-right" class="size-3.5" />
							{t('bim_review.open_record')}
						</Button>
					{:else}
						<span></span>
					{/if}
					<Cluster gap="xs">
						<Button variant="ghost" onclick={() => (editDraft = null)}>
							{t('bim_step.cancel')}
						</Button>
						{#if canEdit && item.status !== 'proposal'}
							<Button variant="brand" onclick={saveEdit}>
								<Icon name="lucide:check" class="size-3.5" />
								{t('bim_step.save_item')}
							</Button>
						{/if}
					</Cluster>
				</Cluster>
			</Stack>
		</Bound>
	{/if}
</Sheet>
