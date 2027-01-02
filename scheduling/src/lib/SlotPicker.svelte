<script lang="ts">
	import { DateTime } from 'effect';
	import { create_radio_group } from '@norbital-ai/ui/behaviors';
	import { Button, Icon } from '@norbital-ai/ui';
	import { Cluster, Grid, Inline, Scroll, Stack, Surface } from '@norbital-ai/ui/layout';
	import { epochMs } from '../service/pool/+service.ts';
	import { formatCalendarDate, formatInstant } from '../service/pool/io.ts';

	type Day = {
		readonly day: string;
		readonly starts: readonly string[];
	};
	type SlotCopy =
		| 'app.portal.morning'
		| 'app.portal.afternoon'
		| 'app.portal.evening'
		| 'app.portal.your_appointment'
		| 'app.portal.pick_a_time'
		| 'app.portal.starts_count'
		| 'app.portal.prev_days'
		| 'app.portal.next_days';

	let {
		days,
		minutes,
		value,
		after,
		locale,
		zone,
		onPick,
		t
	}: {
		days: readonly Day[];
		minutes: number;
		value: string | null;
		after?: string;
		locale: string;
		zone: string;
		onPick: (start: string | null) => void;
		t: (key: SlotCopy, values?: Record<string, string | number>) => string;
	} = $props();

	const visibleDays = $derived.by(() => {
		if (after === undefined) return days;
		const floor = epochMs(after);
		return days.map((d) => ({
			day: d.day,
			starts: d.starts.filter((s) => epochMs(s) > floor)
		}));
	});

	const starts = $derived(new Map(visibleDays.map((d) => [d.day, d.starts])));
	const firstDay = $derived(visibleDays[0]?.day ?? '');
	let picked = $state<string | null>(null);
	const day = $derived(
		(picked !== null && starts.has(picked) ? picked : null) ??
			visibleDays.find((d) => d.starts.length > 0)?.day ??
			firstDay
	);

	let stripEl = $state<HTMLElement | null>(null);
	let canScrollPrev = $state(false);
	let canScrollNext = $state(false);

	function updateStripScroll(): void {
		const el = stripEl;
		if (el === null) {
			canScrollPrev = false;
			canScrollNext = false;
			return;
		}
		canScrollPrev = el.scrollLeft > 4;
		canScrollNext = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
	}

	function scrollStrip(direction: -1 | 1): void {
		const el = stripEl;
		if (el === null) return;
		const step = Math.max(180, Math.round(el.clientWidth * 0.7));
		el.scrollBy({ left: direction * step, behavior: 'smooth' });
	}

	$effect(() => {
		void visibleDays.length;
		const el = stripEl;
		if (el === null) return;
		updateStripScroll();
		const observer = new ResizeObserver(updateStripScroll);
		observer.observe(el);
		return () => observer.disconnect();
	});

	const month = $derived.by(() => {
		const first = visibleDays.at(0);
		const last = visibleDays.at(-1);
		if (first === undefined || last === undefined) return '';
		const a = formatCalendarDate(first.day, { month: 'long', year: 'numeric' }, locale);
		const b = formatCalendarDate(last.day, { month: 'long', year: 'numeric' }, locale);
		return a === b ? a : `${formatCalendarDate(first.day, { month: 'long' }, locale)} – ${b}`;
	});

	const PARTS: readonly { readonly from: number; readonly key: SlotCopy }[] = [
		{ from: 0, key: 'app.portal.morning' },
		{ from: 12, key: 'app.portal.afternoon' },
		{ from: 17, key: 'app.portal.evening' }
	];

	const parts = $derived(
		PARTS.map((p, i) => ({
			key: p.key,
			starts: (starts.get(day) ?? []).filter((s) => {
				const h = DateTime.toParts(DateTime.makeZonedUnsafe(s, { timeZone: zone })).hour;
				return h >= p.from && h < (PARTS[i + 1]?.from ?? 24);
			})
		})).filter((p) => p.starts.length > 0)
	);

	const endIso = (start: string): string =>
		DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(start), { minutes }));

	const timeLabel = (iso: string): string =>
		formatInstant(iso, zone, { hour: 'numeric', minute: '2-digit' }, locale);

	const span = $derived(
		value === null || !starts.get(day)?.includes(value)
			? null
			: `${formatInstant(value, zone, { weekday: 'long', day: 'numeric', month: 'long' }, locale)} · ${timeLabel(value)} – ${timeLabel(endIso(value))}`
	);

	const dayGroup = create_radio_group({
		items: () => visibleDays.map((d) => d.day),
		value: () => day,
		disabled: (d) => (starts.get(d)?.length ?? 0) === 0,
		on_change: (next) => {
			picked = next;
			const dayStarts = starts.get(next) ?? [];
			if (value !== null && !dayStarts.includes(value)) onPick(null);
		},
		orientation: 'horizontal'
	});

	const slotGroup = create_radio_group({
		items: () => starts.get(day) ?? [],
		value: () => value ?? undefined,
		on_change: (next) => onPick(next),
		orientation: 'both'
	});
</script>

<Stack gap="lg">
	<Stack gap="sm">
		<Cluster justify="between" align="center" gap="xs">
			<p class="text-label">{month}</p>
			{#if canScrollPrev || canScrollNext}
				<Inline gap="xs" align="center">
					<Button
						variant="outline"
						size="icon"
						disabled={!canScrollPrev}
						aria-label={t('app.portal.prev_days')}
						onclick={() => scrollStrip(-1)}
					>
						<Icon name="lucide:chevron-left" class="size-4" />
					</Button>
					<Button
						variant="outline"
						size="icon"
						disabled={!canScrollNext}
						aria-label={t('app.portal.next_days')}
						onclick={() => scrollStrip(1)}
					>
						<Icon name="lucide:chevron-right" class="size-4" />
					</Button>
				</Inline>
			{/if}
		</Cluster>
		<Scroll
			axis="x"
			layout="inline"
			gap="xs"
			snap="proximity"
			name={month}
			bind:ref={stripEl}
			onscroll={updateStripScroll}
			{...dayGroup.root_attrs()}
			aria-label={month}
		>
			{#each visibleDays as d (d.day)}
				{@const open = d.starts.length}
				{@const selected = d.day === day}
				{@const dayLabel = formatCalendarDate(
					d.day,
					{ weekday: 'long', day: 'numeric', month: 'long' },
					locale
				)}
				<button
					{...dayGroup.item_attrs(d.day)}
					{@attach dayGroup.item(d.day)}
					disabled={open === 0}
					aria-label={open === 0
						? dayLabel
						: `${dayLabel}, ${t('app.portal.starts_count', { count: open })}`}
					class={[
						'min-h-14 min-w-15 shrink-0 snap-start rounded-control border px-2 py-1.5 text-center transition-[color,background-color,border-color,transform] active:scale-[0.98] disabled:cursor-not-allowed disabled:border-dashed disabled:bg-transparent disabled:text-content-tertiary',
						selected
							? 'border-brand bg-brand text-brand-foreground'
							: 'border-border-control bg-surface-card text-content-primary hover:bg-surface-hover active:bg-surface-active'
					]}
				>
					<Stack as="span" gap="none" align="center">
						<span class="whitespace-nowrap text-meta">
							{formatCalendarDate(d.day, { weekday: 'short' }, locale)}
						</span>
						<span class="text-subhead tabular-nums">
							{formatCalendarDate(d.day, { day: 'numeric' }, locale)}
						</span>
						<span
							class={[
								'whitespace-nowrap text-micro tabular-nums',
								selected ? 'text-brand-foreground/90' : 'text-muted-foreground'
							]}
						>
							{open === 0 ? '—' : open}
						</span>
					</Stack>
				</button>
			{/each}
		</Scroll>
	</Stack>

	{#if day !== ''}
		<Stack
			gap="md"
			{...slotGroup.root_attrs()}
			aria-label={formatCalendarDate(
				day,
				{ weekday: 'long', day: 'numeric', month: 'long' },
				locale
			)}
		>
			<p class="text-label">
				{formatCalendarDate(day, { weekday: 'long', day: 'numeric', month: 'long' }, locale)}
			</p>
			{#each parts as part (part.key)}
				<Stack gap="sm">
					<p class="text-overline">
						{t(part.key)} · {part.starts.length}
					</p>
					<Grid tracks="repeat(auto-fill, minmax(6.5rem, 1fr))" gap="sm">
						{#each part.starts as s (s)}
							{@const active = value === s}
							<button
								{...slotGroup.item_attrs(s)}
								{@attach slotGroup.item(s)}
								class={[
									'min-h-11 rounded-control border px-2 py-1.5 text-center tabular-nums transition-[color,background-color,border-color,transform] active:scale-[0.98]',
									active
										? 'border-brand bg-brand text-brand-foreground'
										: 'border-border-control bg-surface-card text-content-primary hover:border-brand hover:bg-surface-hover active:bg-surface-active'
								]}
							>
								<Stack as="span" gap="none" align="center">
									<span class="text-label">{timeLabel(s)}</span>
									<span
										class={active
											? 'text-meta text-brand-foreground'
											: 'text-meta text-muted-foreground'}
									>
										– {timeLabel(endIso(s))}
									</span>
								</Stack>
							</button>
						{/each}
					</Grid>
				</Stack>
			{/each}
		</Stack>
	{/if}

	<Surface tone="subtle" padding="sm" radius="control" role="status">
		<Stack gap="xs">
			<p class="text-caption">{t('app.portal.your_appointment')}</p>
			<p class={span === null ? 'text-meta text-muted-foreground' : 'text-label'}>
				{span ?? t('app.portal.pick_a_time')}
			</p>
		</Stack>
	</Surface>
</Stack>
