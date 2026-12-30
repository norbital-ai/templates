<script lang="ts">
	/**
	 * A law's dated changes, newest first. Each row expands in place to show the structured before → after diff
	 * of every path changed on that date, plus a direct action to open the underlying `jurisdiction_change` record
	 * to edit its patch, move its date, or delete it.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Button, Timeline, cn, format, type TimelineEntry } from '@norbital-ai/ui';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';
	import { inForce, leaves, type Change } from '../../../service/dated/+service.js';
	import { LAW_DEPTH } from '../../../service/law_fold/+service.js';
	import {
		isJsonObject,
		stableJson,
		type Json,
		type JsonObject
	} from '../../../service/foundation/+service.js';
	import { familyLabel } from '../../../lib/ui/settings/family_label.js';
	import { changeOf, standingChanges, type LawChange } from '../../../lib/ui/settings/law_save.js';

	let {
		ctx,
		chain,
		today
	}: {
		ctx: PageContext<'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager'>;
		chain: readonly LawChange[];
		today: string;
	} = $props();

	/** Walks a folded law state along a `/`-separated leaf path; returns `undefined` when absent. */
	const readAt = (state: JsonObject, path: string): Json | undefined => {
		let cur: Json | undefined = state;
		for (const key of path.split('/')) {
			if (!isJsonObject(cur) || !(key in cur)) return undefined;
			cur = cur[key];
		}
		return cur;
	};

	const formatValue = (value: Json): string =>
		typeof value === 'string' ? value : JSON.stringify(value, null, 2);

	const KINDS = {
		added: { variant: 'success', label: 'law_changes.added' },
		removed: { variant: 'destructive', label: 'law_changes.removed' },
		changed: { variant: 'outline', label: 'law_changes.changed' }
	} as const;

	/** Family, then each row or key with the fields set under it; a long list is cut. */
	const summary = (patch: JsonObject): string =>
		[...Map.groupBy(leaves(patch, LAW_DEPTH), ([path]) => path.split('/')[0] ?? '')]
			.map(([family, paths]) => {
				const codes = [...Map.groupBy(paths, ([path]) => path.split('/')[1] ?? '')].map(
					([code, set]) => {
						const names = set.flatMap(([path, value]) => {
							const field = path.split('/')[2];
							return field !== undefined
								? [field]
								: value === null
									? [ctx.t('law_changes.removed')]
									: [];
						});
						// a lookup changed key by key names its field once
						const fields = [...new Set(names)];
						const shown = fields.length > 4 ? [...fields.slice(0, 4), '…'] : fields;
						return shown.length === 0 ? code : `${code} (${shown.join(', ')})`;
					}
				);
				const shown = codes.length > 6 ? [...codes.slice(0, 6), '…'] : codes;
				return `${familyLabel(ctx, family)}: ${shown.join(', ')}`;
			})
			.join(' · ');

	/** Structured before → after rows of one change, by family, against every standing change before it. */
	const diffGroupsFor = (change: Change) => {
		const prior = standingChanges(chain)
			.map(changeOf)
			.filter(
				(other) =>
					other.effective_from < change.effective_from ||
					(other.effective_from === change.effective_from && other.id < change.id)
			);
		const { state } = inForce(prior, change.effective_from, LAW_DEPTH);
		const rows = leaves(change.patch, LAW_DEPTH).flatMap(([path, after]) => {
			const before = readAt(state, path);
			if (before === undefined ? after === null : stableJson(before) === stableJson(after))
				return [];
			const [family = '', ...rest] = path.split('/');
			const kind: keyof typeof KINDS =
				after === null ? 'removed' : before === undefined ? 'added' : 'changed';
			return [{ family, path, label: rest.join(' › ') || family, kind, before, after }];
		});
		return [...Map.groupBy(rows, (row) => row.family)];
	};

	let opened = $state('');

	type LawTimelineEntry = TimelineEntry & {
		readonly change: Change;
		readonly finding: Id<'statutory_finding'> | undefined;
		readonly baseline: boolean;
	};
	const entries = $derived.by((): readonly LawTimelineEntry[] => {
		const ordered = chain.toSorted(
			(left, right) =>
				right.effective_from.localeCompare(left.effective_from) || right.id.localeCompare(left.id)
		);
		const first = ordered.at(-1)?.id;
		const latest = standingChanges(ordered).find((row) => row.effective_from <= today)?.id;
		return ordered.map((row) => {
			const change = changeOf(row);
			const finding = row.finding_id?.status;
			const baseline = row.id === first;
			const current = row.id === latest;
			const upcoming = row.effective_from > today;
			const what = baseline ? ctx.t('law_changes.whole') : summary(change.patch);
			const detail =
				finding === undefined
					? what
					: `${what} — ${ctx.t('law_changes.research', { status: finding })}`;
			return {
				key: row.id,
				icon: baseline ? 'lucide:landmark' : 'lucide:file-diff',
				...(current ? { tone: 'brand' as const } : {}),
				...(upcoming ? { status: 'future' as const } : {}),
				current,
				title: format({ kind: 'date' }, row.effective_from, { locale: ctx.locale }),
				line: detail === '' ? [] : [detail],
				mark: {
					text: ctx.t(
						finding !== undefined && finding !== 'CONFIRMED'
							? 'law_changes.not_confirmed'
							: upcoming
								? 'law_changes.upcoming'
								: current
									? 'app.settings.version_in_force'
									: baseline
										? 'law_changes.baseline_status'
										: 'law_changes.applied'
					),
					variant: current ? ('brand' as const) : ('outline' as const)
				},
				interaction: {
					kind: 'expand' as const,
					expanded: opened === row.id,
					ontoggle: () => {
						opened = opened === row.id ? '' : row.id;
					}
				},
				change,
				finding: row.finding_id?.id,
				baseline
			};
		});
	});
</script>

{#snippet side(sign: '-' | '+', value: Json)}
	<div
		class={cn(
			'flex items-start gap-2 rounded-badge px-2 py-1 font-mono text-xs',
			sign === '-' ? 'bg-destructive/10 text-destructive' : 'bg-success/10 text-success'
		)}
	>
		<span class="shrink-0 select-none opacity-70">{sign}</span>
		<pre class="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-xs">{formatValue(
				value
			)}</pre>
	</div>
{/snippet}

<Timeline {entries} label={ctx.t('app.settings.changes')}>
	{#snippet item(entry)}
		<Stack gap="sm" class="pb-2">
			<Cluster gap="xs" justify="end">
				{#if entry.finding}{@const finding = entry.finding}<Button
						variant="outline"
						onclick={() => ctx.open('statutory_finding', finding)}
					>
						{ctx.t('law_changes.open_finding')}
					</Button>{/if}
				<Button variant="outline" onclick={() => ctx.open('jurisdiction_change', entry.change.id)}>
					{ctx.t('law_changes.open_record')}
				</Button>
			</Cluster>
			{#if entry.baseline}
				<div class="overflow-hidden rounded-md border border-border bg-card">
					<div class="grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-px bg-border">
						{#each Object.entries(entry.change.patch) as [family, held] (family)}
							{#if isJsonObject(held) && Object.keys(held).length > 0}
								<div class="flex items-center justify-between gap-2 bg-card px-3 py-2 text-xs">
									<span class="truncate text-muted-foreground">{familyLabel(ctx, family)}</span>
									<span class="font-mono font-medium text-foreground tabular-nums">
										{Object.keys(held).length}
									</span>
								</div>
							{/if}
						{/each}
					</div>
				</div>
			{:else}
				{@const groups = diffGroupsFor(entry.change)}
				{#if groups.length === 0}
					<p class="text-xs text-muted-foreground">{ctx.t('law_changes.empty_diff')}</p>
				{:else}
					{#each groups as [family, rows] (family)}
						<div class="overflow-hidden rounded-md border border-border bg-card">
							<div
								class="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs font-medium text-foreground"
							>
								<span>{familyLabel(ctx, family)}</span>
								<span class="font-mono text-muted-foreground tabular-nums">
									{rows.length}
								</span>
							</div>
							<div class="divide-y divide-border/70">
								{#each rows as row (row.path)}
									<div class="flex flex-col gap-1.5 px-3 py-2">
										<div class="flex items-center justify-between gap-2">
											<span class="min-w-0 truncate font-mono text-xs font-medium text-foreground">
												{row.label}
											</span>
											<Badge variant={KINDS[row.kind].variant}>
												{ctx.t(KINDS[row.kind].label)}
											</Badge>
										</div>
										{#if row.before !== undefined}{@render side('-', row.before)}{/if}
										{#if row.after !== null}{@render side('+', row.after)}{/if}
									</div>
								{/each}
							</div>
						</div>
					{/each}
				{/if}
			{/if}
		</Stack>
	{/snippet}
</Timeline>
