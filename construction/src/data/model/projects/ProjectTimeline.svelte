<script lang="ts">
	import type { PlainDate, Row } from '@norbital-ai/fuselage';
	import type { ModelPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		EmptyState,
		Icon,
		SegmentedControl,
		type SegmentedOption,
		Surface,
		Tooltip,
		enum_text,
		virtual_list
	} from '@norbital-ai/ui';
	import { create_slider } from '@norbital-ai/ui/behaviors';
	import { Cluster, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { DateTime, Option } from 'effect';
	import { toNumber, type DecimalLike } from '../../../service/decimal/+service.js';
	import {
		addCalendarDays,
		diffCalendarDays,
		parseIsoDate
	} from '../../../service/dates/+service.js';

	type SubcontractorRef =
		| string
		| {
				readonly id: string;
				readonly company_name?: string | null;
				readonly full_name?: string | null;
		  }
		| null
		| undefined;

	type TimelineTask = {
		readonly id: string;
		readonly task_code: string | null;
		readonly wbs_path?: string | null;
		readonly title: string;
		readonly zone?: string | null;
		readonly trade_specialty: string | null;
		readonly subcontractor_id?: SubcontractorRef;
		readonly is_milestone?: boolean | null;
		readonly status: Row<'tasks'>['status'];
		readonly priority: Row<'tasks'>['priority'];
		readonly progress_pct: DecimalLike;
		readonly schedule_range: { readonly from: string; readonly to: string | null } | null;
		readonly bim_express_ids: readonly number[] | null;
		readonly last_updated_on?: string | null;
	};

	type GroupMode = 'wbs' | 'subcontractor' | 'trade' | 'zone';
	type QuickFilter = 'all' | 'blocked' | 'behind' | 'updated' | 'milestones';

	type DisplayRow =
		| {
				readonly kind: 'group';
				readonly key: string;
				readonly label: string;
				readonly count: number;
				readonly blockedCount: number;
				readonly updatedCount: number;
				readonly effectiveRange: { readonly from: string; readonly to: string | null } | null;
				readonly effectiveProgress: number;
		  }
		| {
				readonly kind: 'task';
				readonly key: string;
				readonly task: TimelineTask;
				readonly depth: number;
				readonly childCount: number;
				readonly effectiveRange: { readonly from: string; readonly to: string | null } | null;
				readonly effectiveProgress: number;
		  };

	let {
		ctx,
		projectRange,
		tasks,
		today,
		onInspectBim
	}: {
		ctx: ModelPageContext<'projects'>;
		projectRange: { readonly from: string; readonly to: string | null } | null;
		tasks: readonly TimelineTask[];
		today: string;
		onInspectBim?: (expressIds: readonly number[], label: string) => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const rawT = (key: string): string => {
		const words: { t(k: string): string } = ctx;
		return words.t(key);
	};

	const idByPath = $derived(
		new Map(
			tasks.flatMap((task) => {
				const path = task.wbs_path?.trim();
				return path ? [[path, task.id] as const] : [];
			})
		)
	);

	function parentIdOf(task: TimelineTask): string | null {
		const parts = task.wbs_path?.trim().split('.') ?? [];
		for (let n = parts.length - 1; n > 0; n -= 1) {
			const id = idByPath.get(parts.slice(0, n).join('.'));
			if (id !== undefined && id !== task.id) return id;
		}
		return null;
	}

	const codeOf = (task: TimelineTask): string =>
		task.wbs_path?.trim() || task.task_code?.trim() || '';

	function subconLabelOf(task: TimelineTask): string {
		const raw = task.subcontractor_id;
		if (raw == null) return '';
		if (typeof raw === 'string') return '';
		return raw.company_name?.trim() || raw.full_name?.trim() || '';
	}

	function tradeLabelOf(trade: string | null): string {
		if (!trade) return '';
		return enum_text(trade, { t: rawT, model: 'tasks', field: 'trade_specialty' });
	}

	function compareWbs(a: TimelineTask, b: TimelineTask): number {
		const keyA = a.wbs_path?.trim() || a.task_code?.trim() || a.title;
		const keyB = b.wbs_path?.trim() || b.task_code?.trim() || b.title;
		return keyA.localeCompare(keyB, undefined, { numeric: true, sensitivity: 'base' });
	}

	let groupMode = $state<GroupMode>('wbs');
	let quickFilter = $state<QuickFilter>('all');
	let collapsed = $state<Readonly<Record<string, boolean>>>({});

	const bounds = $derived.by(() => {
		const dates: string[] = [];
		const pushDate = (raw: string | null | undefined) => {
			const parsed = parseIsoDate(raw);
			if (parsed !== null) dates.push(parsed);
		};
		pushDate(projectRange?.from);
		pushDate(projectRange?.to);
		for (const item of tasks) {
			pushDate(item.schedule_range?.from);
			pushDate(item.schedule_range?.to);
		}
		if (dates.length === 0) {
			return {
				startIso: addCalendarDays(today, -30) ?? today,
				endIso: addCalendarDays(today, 120) ?? today
			};
		}
		dates.sort();
		const minIso = dates[0] ?? today;
		const maxIso = dates[dates.length - 1] ?? today;
		const spanDays = Math.max(30, diffCalendarDays(minIso, maxIso) ?? 30);
		return {
			startIso: minIso,
			endIso: addCalendarDays(minIso, spanDays) ?? maxIso
		};
	});

	const totalDays = $derived(Math.max(1, diffCalendarDays(bounds.startIso, bounds.endIso) ?? 1));
	const todayOffset = $derived(
		Math.min(totalDays, Math.max(0, diffCalendarDays(bounds.startIso, today) ?? 0))
	);

	let scrubDay = $state<number | null>(null);
	const currentDay = $derived(Math.min(totalDays, Math.max(0, scrubDay ?? todayOffset)));
	const currentIso = $derived(addCalendarDays(bounds.startIso, currentDay) ?? bounds.startIso);
	const scrubPct = $derived((currentDay / totalDays) * 100);
	const todayPct = $derived((todayOffset / totalDays) * 100);

	const positionOf = (from: string, to: string | null) => {
		const sDay = diffCalendarDays(bounds.startIso, from) ?? 0;
		const eDay = to
			? Math.max(diffCalendarDays(bounds.startIso, to) ?? sDay + 1, sDay + 1)
			: sDay + 14;
		const left = Math.max(0, Math.min(100, (sDay / totalDays) * 100));
		const right = Math.max(left + 1.2, Math.min(100, (eDay / totalDays) * 100));
		return { left, width: Math.max(1.2, right - left), startDay: sDay, endDay: eDay };
	};

	const plannedPctAt = (startDay: number, endDay: number, atDay: number): number => {
		if (atDay <= startDay) return 0;
		if (atDay >= endDay) return 100;
		return Math.round(((atDay - startDay) / Math.max(1, endDay - startDay)) * 100);
	};

	const recentCutoff = $derived(addCalendarDays(today, -2) ?? today);

	function isTaskBehind(task: TimelineTask): boolean {
		if (task.status === 'done' || task.status === 'cancelled') return false;
		const from = parseIsoDate(task.schedule_range?.from);
		if (!from) return false;
		const pos = positionOf(from, parseIsoDate(task.schedule_range?.to));
		const planned = plannedPctAt(pos.startDay, pos.endDay, todayOffset);
		return planned - Math.round(toNumber(task.progress_pct)) >= 15;
	}

	function isTaskRecentlyUpdated(task: TimelineTask): boolean {
		const updated = parseIsoDate(task.last_updated_on);
		return updated !== null && updated >= recentCutoff;
	}

	const filterCounts = $derived.by(() => {
		let blocked = 0;
		let behind = 0;
		let updated = 0;
		let milestones = 0;
		for (const task of tasks) {
			if (task.status === 'blocked') blocked += 1;
			if (isTaskBehind(task)) behind += 1;
			if (isTaskRecentlyUpdated(task)) updated += 1;
			if (task.is_milestone === true) milestones += 1;
		}
		return { blocked, behind, updated, milestones };
	});

	const filteredTasks = $derived.by<readonly TimelineTask[]>(() => {
		if (quickFilter === 'all') return tasks;
		const matched = new Set<string>();
		const byId = new Map(tasks.map((item) => [item.id, item] as const));
		for (const task of tasks) {
			const hit =
				(quickFilter === 'blocked' && task.status === 'blocked') ||
				(quickFilter === 'behind' && isTaskBehind(task)) ||
				(quickFilter === 'updated' && isTaskRecentlyUpdated(task)) ||
				(quickFilter === 'milestones' && task.is_milestone === true);
			if (!hit) continue;
			matched.add(task.id);
			if (groupMode === 'wbs') {
				let pid = parentIdOf(task);
				let guard = 0;
				while (pid !== null && guard < 12) {
					matched.add(pid);
					const parent = byId.get(pid);
					pid = parent ? parentIdOf(parent) : null;
					guard += 1;
				}
			}
		}
		return tasks.filter((item) => matched.has(item.id));
	});

	const builtRows = $derived.by(() => {
		const source = filteredTasks;
		const groupKeys: string[] = [];

		if (groupMode === 'wbs') {
			const byId = new Map(source.map((task) => [task.id, task] as const));
			const childrenMap = new Map<string, TimelineTask[]>();
			const roots: TimelineTask[] = [];
			for (const task of source) {
				const pid = parentIdOf(task);
				if (pid !== null && pid !== task.id && byId.has(pid)) {
					const list = childrenMap.get(pid);
					if (list !== undefined) list.push(task);
					else childrenMap.set(pid, [task]);
				} else {
					roots.push(task);
				}
			}
			roots.sort(compareWbs);
			for (const list of childrenMap.values()) list.sort(compareWbs);

			const rollupCache = new Map<
				string,
				{
					readonly from: PlainDate | null;
					readonly to: PlainDate | null;
					readonly progress: number;
				}
			>();
			function computeRollup(task: TimelineTask, visiting: Set<string>) {
				const cached = rollupCache.get(task.id);
				if (cached !== undefined) return cached;
				const ownFrom = parseIsoDate(task.schedule_range?.from);
				const ownTo = parseIsoDate(task.schedule_range?.to) ?? ownFrom;
				const ownPct = Math.round(toNumber(task.progress_pct));
				const kids = childrenMap.get(task.id) ?? [];
				if (kids.length === 0 || visiting.has(task.id)) {
					const leaf = { from: ownFrom, to: ownTo, progress: ownPct };
					rollupCache.set(task.id, leaf);
					return leaf;
				}
				visiting.add(task.id);
				let minFrom = ownFrom;
				let maxTo = ownTo;
				let sumPct = 0;
				for (const kid of kids) {
					const r = computeRollup(kid, visiting);
					if (r.from !== null && (minFrom === null || r.from < minFrom)) minFrom = r.from;
					if (r.to !== null && (maxTo === null || r.to > maxTo)) maxTo = r.to;
					sumPct += r.progress;
				}
				visiting.delete(task.id);
				const rolledPct = ownPct > 0 ? ownPct : Math.round(sumPct / Math.max(1, kids.length));
				const res = { from: minFrom, to: maxTo, progress: rolledPct };
				rollupCache.set(task.id, res);
				return res;
			}

			const rows: DisplayRow[] = [];
			const visited = new Set<string>();
			function walk(task: TimelineTask, depth: number) {
				if (visited.has(task.id)) return;
				visited.add(task.id);
				const rollup = computeRollup(task, new Set());
				const kids = childrenMap.get(task.id) ?? [];
				const key = `wbs:${task.id}`;
				if (kids.length > 0) groupKeys.push(key);
				rows.push({
					kind: 'task',
					key,
					task,
					depth,
					childCount: kids.length,
					effectiveRange:
						rollup.from !== null ? { from: rollup.from, to: rollup.to } : task.schedule_range,
					effectiveProgress: rollup.progress
				});
				if (kids.length > 0 && !collapsed[key]) {
					for (const kid of kids) walk(kid, depth + 1);
				}
			}
			for (const root of roots) walk(root, 0);
			for (const task of source) {
				if (!visited.has(task.id)) walk(task, 0);
			}
			return { rows, groupKeys };
		}

		const buckets = new Map<string, { label: string; items: TimelineTask[] }>();
		const unassigned = t('timeline.unassigned_group');
		for (const task of source) {
			let label = unassigned;
			if (groupMode === 'subcontractor') {
				label = subconLabelOf(task) || unassigned;
			} else if (groupMode === 'trade') {
				label = tradeLabelOf(task.trade_specialty) || unassigned;
			} else if (groupMode === 'zone') {
				label = task.zone?.trim() || unassigned;
			}
			const key = `${groupMode}:${label}`;
			const existing = buckets.get(key);
			if (existing !== undefined) existing.items.push(task);
			else buckets.set(key, { label, items: [task] });
		}

		const sortedBuckets = [...buckets.entries()].sort(([, a], [, b]) => {
			if (a.label === unassigned) return 1;
			if (b.label === unassigned) return -1;
			return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' });
		});

		const rows: DisplayRow[] = [];
		for (const [key, bucket] of sortedBuckets) {
			bucket.items.sort(compareWbs);
			let minFrom: string | null = null;
			let maxTo: string | null = null;
			let sumPct = 0;
			let blockedCount = 0;
			let updatedCount = 0;
			for (const item of bucket.items) {
				const f = parseIsoDate(item.schedule_range?.from);
				const e = parseIsoDate(item.schedule_range?.to) ?? f;
				if (f !== null && (minFrom === null || f < minFrom)) minFrom = f;
				if (e !== null && (maxTo === null || e > maxTo)) maxTo = e;
				sumPct += Math.round(toNumber(item.progress_pct));
				if (item.status === 'blocked') blockedCount += 1;
				if (isTaskRecentlyUpdated(item)) updatedCount += 1;
			}
			groupKeys.push(key);
			rows.push({
				kind: 'group',
				key,
				label: bucket.label,
				count: bucket.items.length,
				blockedCount,
				updatedCount,
				effectiveRange: minFrom !== null ? { from: minFrom, to: maxTo } : null,
				effectiveProgress: Math.round(sumPct / Math.max(1, bucket.items.length))
			});
			if (!collapsed[key]) {
				for (const item of bucket.items) {
					rows.push({
						kind: 'task',
						key: `task:${item.id}`,
						task: item,
						depth: 1,
						childCount: 0,
						effectiveRange: item.schedule_range,
						effectiveProgress: Math.round(toNumber(item.progress_pct))
					});
				}
			}
		}
		return { rows, groupKeys };
	});

	const allCollapsed = $derived(
		builtRows.groupKeys.length > 0 && builtRows.groupKeys.every((k) => Boolean(collapsed[k]))
	);

	function toggleGroup(key: string): void {
		collapsed = { ...collapsed, [key]: !collapsed[key] };
	}

	function expandAll(): void {
		collapsed = {};
	}

	function collapseAll(): void {
		const next: Record<string, boolean> = {};
		for (const key of builtRows.groupKeys) next[key] = true;
		collapsed = next;
	}

	const rowWin = virtual_list({
		count: () => builtRows.rows.length,
		key: (i) => builtRows.rows[i]?.key ?? String(i),
		estimate: 30,
		threshold: 25,
		overscan: 12
	});

	const dateSlider = $derived(
		create_slider({
			min: 0,
			max: totalDays,
			step: 1,
			value: () => currentDay,
			on_change: (next) => {
				scrubDay = next;
			},
			label: t('timeline.scrubber_label')
		})
	);

	const monthFormatter = $derived(
		new Intl.DateTimeFormat(ctx.locale, {
			month: 'short',
			year: '2-digit',
			timeZone: 'UTC'
		})
	);

	const monthTicks = $derived.by(() => {
		const ticks: { label: string; pct: number }[] = [];
		const startOpt = DateTime.make(`${bounds.startIso}T00:00:00Z`);
		const endOpt = DateTime.make(`${bounds.endIso}T00:00:00Z`);
		if (Option.isNone(startOpt) || Option.isNone(endOpt)) return ticks;
		const startParts = DateTime.toPartsUtc(startOpt.value);
		const firstMonthIso = `${String(startParts.year).padStart(4, '0')}-${String(startParts.month).padStart(2, '0')}-01`;
		const cursorOpt = DateTime.make(`${firstMonthIso}T00:00:00Z`);
		if (Option.isNone(cursorOpt)) return ticks;
		let cursor = cursorOpt.value;
		for (let i = 0; i < 120 && DateTime.isLessThanOrEqualTo(cursor, endOpt.value); i++) {
			const iso = DateTime.formatIsoDateUtc(cursor);
			if (iso >= bounds.startIso) {
				const offset = diffCalendarDays(bounds.startIso, iso);
				if (offset !== null) {
					const pct = (offset / totalDays) * 100;
					const label = monthFormatter.format(DateTime.toEpochMillis(cursor));
					ticks.push({ label, pct });
				}
			}
			cursor = DateTime.add(cursor, { months: 1 });
		}
		return ticks;
	});

	const snapshot = $derived.by(() => {
		let active = 0;
		let done = 0;
		const activeBimIds = new Set<number>();
		for (const task of tasks) {
			if (task.status === 'done') done += 1;
			const from = parseIsoDate(task.schedule_range?.from);
			if (!from) continue;
			const to =
				parseIsoDate(task.schedule_range?.to) ??
				addCalendarDays(from, task.is_milestone ? 0 : 14) ??
				from;
			if (currentIso >= from && currentIso <= to) {
				active += 1;
				for (const id of task.bim_express_ids ?? []) activeBimIds.add(id);
			}
		}
		return {
			active,
			done,
			activeBimIds: [...activeBimIds]
		};
	});

	const barTone = (status: TimelineTask['status']) =>
		status === 'done'
			? 'bg-tone-success-bg border-tone-success-border'
			: status === 'blocked'
				? 'bg-tone-destructive-bg border-tone-destructive-border'
				: status === 'in_progress'
					? 'bg-tone-info-bg border-tone-info-border'
					: 'bg-muted border-border';

	const fillTone = (status: TimelineTask['status']) =>
		status === 'done'
			? 'bg-tone-success-text'
			: status === 'blocked'
				? 'bg-tone-destructive-text'
				: 'bg-primary';

	const groupOptions: readonly SegmentedOption<GroupMode>[] = $derived([
		{ value: 'wbs', label: t('timeline.group_wbs') },
		{ value: 'subcontractor', label: t('timeline.group_subcontractor') },
		{ value: 'trade', label: t('timeline.group_trade') },
		{ value: 'zone', label: t('timeline.group_zone') }
	]);

	const filterOptions = $derived<readonly SegmentedOption<QuickFilter>[]>([
		{ value: 'all', label: t('timeline.filter_all'), count: tasks.length },
		...(
			[
				{ value: 'blocked', label: t('timeline.filter_blocked'), icon: 'lucide:octagon-x' },
				{ value: 'behind', label: t('timeline.filter_behind'), icon: 'lucide:clock-alert' },
				{ value: 'updated', label: t('timeline.filter_updated') },
				{ value: 'milestones', label: t('timeline.filter_milestones') }
			] as const
		)
			.map((option) => ({ ...option, count: filterCounts[option.value] }))
			.filter((option) => option.count > 0 || quickFilter === option.value)
	]);
</script>

{#if tasks.length === 0}
	<EmptyState
		variant="card"
		icon="file"
		title={t('timeline.empty_title')}
		hint={t('timeline.empty_hint')}
	/>
{:else}
	<Surface tone="card" padding="none" radius="control" class="overflow-hidden">
		<div class="flex flex-col gap-1 border-b border-border bg-muted/20 px-2.5 py-1.5">
			<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
				<div class="flex flex-wrap items-center gap-1.5">
					<SegmentedControl
						options={groupOptions}
						value={groupMode}
						on_change={(next) => {
							groupMode = next;
							collapsed = {};
						}}
						label={t('timeline.group_by')}
					/>
					{#if filterOptions.length > 1}
						<SegmentedControl
							options={filterOptions}
							value={quickFilter}
							on_change={(next) => (quickFilter = next)}
							label={t('timeline.quick_filter')}
						/>
					{/if}
				</div>

				<Cluster gap="xs" align="center" class="text-micro tabular-nums text-muted-foreground">
					<span>
						{t('timeline.summary_compact', {
							active: snapshot.active,
							done: snapshot.done,
							total: tasks.length
						})}
					</span>
					{#if builtRows.groupKeys.length > 0}
						<Button
							size="icon"
							variant="ghost"
							aria-label={allCollapsed ? t('timeline.expand_all') : t('timeline.collapse_all')}
							hint={allCollapsed ? t('timeline.expand_all') : t('timeline.collapse_all')}
							onclick={() => (allCollapsed ? expandAll() : collapseAll())}
						>
							<Icon
								name={allCollapsed ? 'lucide:chevrons-up-down' : 'lucide:chevrons-down-up'}
								class="size-3.5"
							/>
						</Button>
					{/if}
					{#if onInspectBim && snapshot.activeBimIds.length > 0}
						<Button
							variant="outline"
							onclick={() => onInspectBim?.(snapshot.activeBimIds, currentIso)}
						>
							<Icon name="lucide:box" class="size-3.5" />
							{t('timeline.bim_short', { count: snapshot.activeBimIds.length })}
						</Button>
					{/if}
					<Button
						variant="outline"
						disabled={scrubDay === null || currentDay === todayOffset}
						onclick={() => (scrubDay = null)}
					>
						{t('timeline.today')}
					</Button>
				</Cluster>
			</div>

			<Stack gap="none" class="text-micro tabular-nums">
				<Inline align="center" justify="between" gap="xs">
					<span class="shrink-0 font-mono text-tiny text-muted-foreground">{bounds.startIso}</span>
					<span
						class="shrink-0 rounded-inset px-1.5 py-0.5 font-mono text-micro font-medium {currentIso ===
						today
							? 'bg-primary/15 text-primary'
							: 'bg-muted text-foreground'}"
					>
						{currentIso}
					</span>
					<span class="shrink-0 font-mono text-tiny text-muted-foreground">{bounds.endIso}</span>
				</Inline>
				<div
					class="relative flex h-5 pointer-coarse:h-11 w-full cursor-pointer touch-none items-center"
					{@attach dateSlider.track}
				>
					<div class="h-1 w-full rounded-full bg-muted">
						<div
							class="h-full rounded-full bg-primary"
							style={`width: ${dateSlider.percent}%`}
						></div>
					</div>
					<div
						class="absolute top-1/2 size-3 pointer-coarse:size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-background shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						style={`left: ${dateSlider.percent}%`}
						{...dateSlider.thumb_attrs()}
					></div>
				</div>
			</Stack>
		</div>

		{#if builtRows.rows.length === 0}
			<div class="flex items-center justify-between px-3 py-4 text-xs text-muted-foreground">
				<span>{t('timeline.filter_empty')}</span>
				<Button variant="ghost" onclick={() => (quickFilter = 'all')}>
					{t('timeline.clear_filter')}
				</Button>
			</div>
		{:else}
			<Scroll axis="x" name={t('timeline.programme_axis')}>
				<div class="timeline-canvas">
					<div
						class="timeline-grid items-center border-b border-border bg-muted/30 text-micro font-medium text-muted-foreground"
					>
						<div
							class="sticky left-0 z-10 flex items-center justify-between border-r border-border bg-card px-2.5 py-1"
						>
							<span>{t('timeline.work_package')}</span>
							<span class="text-tiny tabular-nums">{builtRows.rows.length}</span>
						</div>
						<div class="relative h-6 overflow-hidden">
							{#each monthTicks as tick (tick.label + tick.pct)}
								<span
									class="absolute bottom-1 whitespace-nowrap text-tiny tabular-nums text-muted-foreground {tick.pct <
									4
										? 'pl-1'
										: tick.pct > 96
											? '-translate-x-full pr-1'
											: '-translate-x-1/2'}"
									style={`left: ${tick.pct}%`}
								>
									{tick.label}
								</span>
							{/each}
						</div>
					</div>

					<div class="relative">
						<div
							aria-hidden="true"
							class="timeline-gridlines pointer-events-none absolute inset-y-0 right-0 overflow-hidden"
						>
							{#each monthTicks as tick (tick.label + tick.pct)}
								<div
									class="absolute inset-y-0 w-px bg-border/60"
									style={`left: ${tick.pct}%`}
								></div>
							{/each}
							<div
								class="absolute inset-y-0 w-px border-l border-dashed border-muted-foreground/70"
								style={`left: ${todayPct}%`}
							></div>
							<div
								class="absolute inset-y-0 z-10 w-0.5 bg-primary/80"
								style={`left: ${scrubPct}%`}
							></div>
						</div>

						<div class="divide-y divide-border/60">
							{#if rowWin.on}
								<div
									aria-hidden="true"
									class="border-t-0!"
									{@attach rowWin.anchor}
									style:height="{rowWin.before}px"
								></div>
							{/if}

							{#each rowWin.slice(builtRows.rows) as row (row.key)}
								{#if row.kind === 'group'}
									{@const isExpanded = !collapsed[row.key]}
									{@const pos = row.effectiveRange?.from
										? positionOf(row.effectiveRange.from, row.effectiveRange.to)
										: null}
									<div
										class="timeline-grid timeline-row items-center bg-muted/25 hover:bg-muted/45"
										{@attach rowWin.measure(row.key)}
									>
										<button
											type="button"
											class="sticky left-0 z-10 flex h-full min-w-0 items-center gap-1.5 border-r border-border bg-card px-2 text-left active:bg-accent"
											aria-expanded={isExpanded}
											onclick={() => toggleGroup(row.key)}
										>
											<Icon
												name={isExpanded ? 'lucide:chevron-down' : 'lucide:chevron-right'}
												class="size-3.5 shrink-0 text-muted-foreground"
											/>
											<span class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
												{row.label}
											</span>
											<span
												class="inline-flex shrink-0 items-center gap-1.5 text-tiny tabular-nums text-muted-foreground"
											>
												{#if row.blockedCount > 0}
													<span class="font-medium text-destructive">
														{t('timeline.blocked_short', { count: row.blockedCount })}
													</span>
												{/if}
												{#if row.updatedCount > 0}
													<span class="size-1.5 rounded-full bg-tone-success-text"></span>
												{/if}
												<span>({row.count})</span>
												<span class="w-7 text-right text-foreground">{row.effectiveProgress}%</span>
											</span>
										</button>
										<div class="relative h-full">
											{#if pos}
												<button
													type="button"
													aria-label={`${row.label} (${row.effectiveProgress}%)`}
													class="timeline-bar-hit [--hit-target:0px] absolute top-1/2 h-2 -translate-y-1/2 rounded-xs border border-primary/50 bg-primary/15 active:brightness-90"
													style={`left: ${pos.left}%; width: ${pos.width}%`}
													onclick={() => toggleGroup(row.key)}
												>
													<div
														class="h-full rounded-xs bg-primary/70"
														style={`width: ${row.effectiveProgress}%`}
													></div>
												</button>
											{/if}
										</div>
									</div>
								{:else}
									{@const task = row.task}
									{@const isSummary = row.childCount > 0}
									{@const isExpanded = !collapsed[row.key]}
									{@const pos = row.effectiveRange?.from
										? positionOf(row.effectiveRange.from, row.effectiveRange.to)
										: null}
									{@const actualPct = row.effectiveProgress}
									{@const plannedPct = pos ? plannedPctAt(pos.startDay, pos.endDay, currentDay) : 0}
									{@const behind = plannedPct - actualPct >= 15 && task.status !== 'done'}
									{@const subcon = subconLabelOf(task)}
									{@const secondaryTag =
										groupMode === 'subcontractor'
											? tradeLabelOf(task.trade_specialty)
											: subcon || tradeLabelOf(task.trade_specialty)}
									{@const barTip = [
										codeOf(task) ? `${codeOf(task)} · ${task.title}` : task.title,
										subcon || tradeLabelOf(task.trade_specialty),
										`${actualPct}%`,
										row.effectiveRange?.from
											? `${row.effectiveRange.from}${row.effectiveRange.to ? ` → ${row.effectiveRange.to}` : ''}`
											: ''
									]
										.filter(Boolean)
										.join(' · ')}
									<div
										class="timeline-grid timeline-row items-center transition-colors hover:bg-muted/35 {task.status ===
										'blocked'
											? 'bg-tone-destructive-bg/20'
											: ''}"
										{@attach rowWin.measure(row.key)}
									>
										<div
											class="sticky left-0 z-10 flex h-full min-w-0 items-center gap-1 border-r border-border bg-card pr-2"
											style={`padding-left: ${0.4 + row.depth * 0.85}rem`}
										>
											{#if isSummary}
												<button
													type="button"
													aria-label={isExpanded ? t('timeline.collapse') : t('timeline.expand')}
													aria-expanded={isExpanded}
													class="[--hit-target:0px] grid size-5 pointer-coarse:size-8 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground active:bg-accent"
													onclick={() => toggleGroup(row.key)}
												>
													<Icon
														name={isExpanded ? 'lucide:chevron-down' : 'lucide:chevron-right'}
														class="size-3"
													/>
												</button>
											{:else if row.depth > 0}
												<span class="size-3 shrink-0" aria-hidden="true"></span>
											{/if}

											<button
												type="button"
												class="[--hit-target:0px] flex h-full min-w-0 flex-1 items-center gap-1.5 text-left hover:underline active:opacity-75"
												title={barTip}
												onclick={() => ctx.open('tasks', task.id)}
											>
												{#if task.is_milestone}
													<Icon
														name="lucide:diamond"
														class="size-2.5 shrink-0 text-tone-warning-text"
													/>
												{:else if task.status === 'blocked'}
													<span class="size-1.5 shrink-0 rounded-full bg-destructive"></span>
												{:else if task.priority === 'critical'}
													<span class="size-1.5 shrink-0 rounded-full bg-destructive"></span>
												{:else if task.priority === 'high'}
													<span class="size-1.5 shrink-0 rounded-full bg-warning"></span>
												{/if}

												{#if codeOf(task)}
													<span class="shrink-0 font-mono text-tiny text-muted-foreground">
														{codeOf(task)}
													</span>
												{/if}

												<span
													class="min-w-0 flex-1 truncate text-xs {isSummary
														? 'font-medium text-foreground'
														: 'text-foreground'}"
												>
													{task.title}
												</span>
											</button>

											<div
												class="flex shrink-0 items-center gap-1 text-tiny tabular-nums text-muted-foreground"
											>
												{#if secondaryTag}
													<span
														class="timeline-secondary-tag max-w-20 truncate"
														title={secondaryTag}>{secondaryTag}</span
													>
												{/if}
												{#if behind}
													<Tooltip
														text={t('timeline.behind_plan', { planned: plannedPct })}
														side="top"
													>
														{#snippet trigger({ props })}
															<button
																{...props}
																type="button"
																class="[--hit-target:0px] inline-flex items-center"
																aria-label={t('timeline.behind_plan', { planned: plannedPct })}
															>
																<Badge
																	variant="destructive"
																	class="px-1 py-0 text-tiny leading-tight"
																>
																	!
																</Badge>
															</button>
														{/snippet}
													</Tooltip>
												{/if}
												<span class="min-w-8 text-right tabular-nums text-foreground">
													{actualPct}%
												</span>
											</div>
										</div>

										<div class="relative h-full">
											{#if pos}
												{#if task.is_milestone}
													<button
														type="button"
														aria-label={barTip}
														title={barTip}
														class="timeline-bar-hit [--hit-target:0px] absolute top-1/2 z-20 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-inset border hover:ring-2 hover:ring-ring/50 active:scale-95 {task.status ===
														'done'
															? 'border-tone-success-border bg-tone-success-text'
															: 'border-tone-warning-border bg-tone-warning-text'}"
														style={`left: ${pos.left}%`}
														onclick={() => ctx.open('tasks', task.id)}
													></button>
												{:else if isSummary}
													<button
														type="button"
														aria-label={barTip}
														title={barTip}
														class="timeline-bar-hit [--hit-target:0px] absolute top-1/2 h-2 -translate-y-1/2 rounded-xs border border-primary/50 bg-primary/15 text-left transition-colors hover:brightness-95 active:brightness-90"
														style={`left: ${pos.left}%; width: ${pos.width}%`}
														onclick={() => ctx.open('tasks', task.id)}
													>
														<div
															class="h-full rounded-xs bg-primary/70"
															style={`width: ${actualPct}%`}
														></div>
													</button>
												{:else}
													<button
														type="button"
														aria-label={barTip}
														title={barTip}
														class="timeline-bar-hit [--hit-target:0px] absolute top-1/2 h-3.5 -translate-y-1/2 rounded-inset border text-left transition-colors hover:brightness-95 active:brightness-90 {barTone(
															task.status
														)}"
														style={`left: ${pos.left}%; width: ${pos.width}%`}
														onclick={() => ctx.open('tasks', task.id)}
													>
														<div
															class="h-full rounded-inset {fillTone(task.status)}"
															style={`width: ${actualPct}%`}
														></div>
													</button>
												{/if}
											{:else}
												<span class="timeline-unscheduled px-2 text-tiny text-muted-foreground">
													{t('timeline.unscheduled')}
												</span>
											{/if}
										</div>
									</div>
								{/if}
							{/each}

							{#if rowWin.on && rowWin.after > 0}
								<div aria-hidden="true" class="border-t-0!" style:height="{rowWin.after}px"></div>
							{/if}
						</div>
					</div>
				</div>
			</Scroll>
		{/if}
	</Surface>
{/if}

<style>
	.timeline-canvas {
		--timeline-label-width: clamp(14rem, 32%, 22rem);
		--timeline-row-height: 1.875rem;
		min-width: 46rem;
		container-type: inline-size;
	}
	@media (max-width: 47.999rem) {
		.timeline-canvas {
			--timeline-label-width: clamp(9rem, 34%, 18rem);
			min-width: 38rem;
		}
		.timeline-secondary-tag {
			display: none;
		}
	}
	@media (pointer: coarse) {
		.timeline-canvas {
			--timeline-row-height: 2.75rem;
		}
	}
	.timeline-grid {
		display: grid;
		grid-template-columns: var(--timeline-label-width) minmax(24rem, 1fr);
	}
	.timeline-gridlines {
		left: var(--timeline-label-width);
	}
	.timeline-row {
		height: var(--timeline-row-height);
	}
	.timeline-unscheduled {
		line-height: var(--timeline-row-height);
	}
	.timeline-bar-hit::before {
		content: '';
		position: absolute;
		top: 50%;
		left: 50%;
		inline-size: max(100%, 2rem);
		block-size: var(--timeline-row-height);
		translate: -50% -50%;
	}
</style>
