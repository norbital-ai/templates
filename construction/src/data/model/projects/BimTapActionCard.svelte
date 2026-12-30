<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { ModelPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Button, Icon, Picker } from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		resolveTappedElement,
		type AssetMappingRef
	} from '../../../service/bim_reclassify/+service.js';
	import type { BimTakeoffLine, ExtractedBimModel } from '../../../service/bim_schema/+service.js';
	import type { IFCSelectedElement } from '../../../lib/viewer/types.js';

	export type TappedReclassifyTarget = {
		readonly source: 'tapped_element';
		readonly mapping: AssetMappingRef | null;
		readonly archetypeId: string | null;
		readonly lineKey: string | null;
		readonly expressId: number;
		readonly storey: string | null;
		readonly previousMatrixCode: string | null;
		readonly previousClassification: string | null;
		readonly ifcClass: string;
		readonly service: string | null;
		readonly label: string;
	};

	let {
		ctx,
		element,
		activeLens,
		focusedTask,
		extractedModel,
		liveLines,
		mappings,
		matrixIdByCode,
		canEditTask,
		canCreateTask,
		canCreateItem,
		canEditMapping,
		canEditCosting,
		costingLocked,
		bimBusy,
		onToggleElementOnTask,
		onCreateTaskFromBim,
		onHighlightIn3d,
		onOpenAddNewItem,
		onUnlockEstimate,
		onReclassify
	}: {
		ctx: ModelPageContext<'projects'>;
		element: IFCSelectedElement;
		activeLens: 'classify' | 'costing' | 'tasks' | 'compliance' | 'sustainability';
		focusedTask: {
			readonly task_code: string;
			readonly bim_express_ids: readonly number[] | null;
		} | null;
		extractedModel: ExtractedBimModel | null;
		liveLines: readonly BimTakeoffLine[];
		mappings: readonly AssetMappingRef[];
		matrixIdByCode: ReadonlyMap<string, Id<'item_matrix'>>;
		canEditTask: boolean;
		canCreateTask: boolean;
		canCreateItem: boolean;
		canEditMapping: boolean;
		canEditCosting: boolean;
		costingLocked: boolean;
		bimBusy: boolean;
		onToggleElementOnTask: (element: IFCSelectedElement) => void;
		onCreateTaskFromBim: (element: IFCSelectedElement) => void;
		onHighlightIn3d: (expressIds: readonly number[], label: string, rowKey: string) => void;
		onOpenAddNewItem: (target: TappedReclassifyTarget) => void;
		onUnlockEstimate: () => void;
		onReclassify: (target: TappedReclassifyTarget, nextItemId: Id<'item_matrix'> | null) => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);

	function elementStoreyHint(el: IFCSelectedElement): string | null {
		const hit = el.properties.find((p) => /storey|level|floor/i.test(p.name));
		return hit?.value?.trim() || null;
	}

	const match = $derived(
		activeLens === 'tasks'
			? null
			: resolveTappedElement({
					expressId: element.expressId,
					ifcClassHint: element.subtitle,
					extracted: extractedModel,
					estimateLines: liveLines,
					mappings
				})
	);
	const currentItemId = $derived(
		match?.mapping?.item_id?.id ??
			(match?.matrixCode ? (matrixIdByCode.get(match.matrixCode) ?? null) : null)
	);
	const heldByProposal = $derived(match?.mapping?.$approval != null);
	const isUnmatched = $derived(currentItemId === null);

	function buildTarget(): TappedReclassifyTarget {
		return {
			source: 'tapped_element',
			mapping: match?.mapping ?? null,
			archetypeId: match?.archetypeId ?? null,
			lineKey: match?.matchedLines[0]?.asset_key ?? null,
			expressId: element.expressId,
			storey: elementStoreyHint(element),
			previousMatrixCode: match?.matrixCode ?? null,
			previousClassification: match?.label ?? element.title,
			ifcClass: match?.ifcClass ?? element.subtitle ?? 'IFCBUILDINGELEMENTPROXY',
			service: match?.service ?? null,
			label: match?.label ?? element.title
		};
	}
</script>

{#if activeLens === 'tasks'}
	{#if focusedTask}
		{@const isBound = (focusedTask.bim_express_ids ?? []).includes(element.expressId)}
		<Inline align="center" justify="between" gap="xs">
			<span class="min-w-0 truncate text-micro text-muted-foreground">
				{focusedTask.task_code}{#if isBound}
					· {t('tasks.bim_tagged_short')}{/if}
			</span>
			{#if canEditTask}
				<Button
					variant={isBound ? 'outline' : 'secondary'}
					disabled={bimBusy}
					onclick={() => onToggleElementOnTask(element)}
				>
					<Icon name={isBound ? 'lucide:minus' : 'lucide:plus'} class="size-3.5" />
					{isBound ? t('bim_bench.unbind_element') : t('bim_bench.bind_element')}
				</Button>
			{/if}
		</Inline>
	{:else if canCreateTask}
		<Inline align="center" justify="end">
			<Button variant="secondary" onclick={() => onCreateTaskFromBim(element)}>
				<Icon name="lucide:plus" class="size-3.5" />
				{t('bim_bench.new_task_short')}
			</Button>
		</Inline>
	{/if}
{:else}
	<Stack gap="xs">
		<Inline align="center" justify="between" gap="xs">
			<div class="min-w-0">
				<Inline gap="xs" align="center">
					{#if isUnmatched}
						<Badge variant="warning" class="text-tiny">{t('bim_costing.status_unmatched')}</Badge>
					{:else}
						<span class="min-w-0 truncate font-mono text-micro text-muted-foreground">
							{match?.matrixCode}{#if match && match.elementCount > 0}
								· {match.elementCount}{/if}
						</span>
					{/if}
				</Inline>
			</div>
			<div class="shrink-0">
				<Inline gap="xs" align="center">
					{#if match && match.expressIds.length > 1}
						<Button
							size="icon"
							variant="ghost"
							aria-label={t('bim_bench.isolate_same_type')}
							hint={t('bim_bench.isolate_same_type')}
							onclick={() => onHighlightIn3d(match.expressIds, match.label, match.key)}
						>
							<Icon name="lucide:layers" class="size-3.5" />
						</Button>
					{/if}
					{#if canCreateItem && !costingLocked}
						<Button
							variant={isUnmatched ? 'secondary' : 'ghost'}
							onclick={() => onOpenAddNewItem(buildTarget())}
						>
							<Icon name="lucide:plus" class="size-3.5" />
							{t('bim_bench.new_item_short')}
						</Button>
					{/if}
				</Inline>
			</div>
		</Inline>
		{#if costingLocked}
			<Inline align="center" justify="between" gap="xs">
				<span class="min-w-0 truncate text-micro text-muted-foreground">
					{t('bim_costing.locked_hint')}
				</span>
				{#if canEditCosting}
					<Button variant="outline" disabled={bimBusy} onclick={onUnlockEstimate}>
						{t('bim_bench.unlock_estimate')}
					</Button>
				{/if}
			</Inline>
		{:else if (canEditMapping || canEditCosting) && !heldByProposal}
			<Picker
				{ctx}
				of="item_matrix"
				as_of="approved"
				where={{
					category: { eq: 'bim_asset' },
					quantity_basis: { ne: 'derived' },
					active: { eq: true }
				}}
				value={currentItemId}
				disabled={bimBusy}
				on_change={(nextId) => {
					if (nextId === currentItemId) return;
					onReclassify(buildTarget(), nextId);
				}}
			/>
		{:else if heldByProposal}
			<Badge variant="warning" class="text-tiny">{t('bim_step.pending_approval')}</Badge>
		{/if}
	</Stack>
{/if}
