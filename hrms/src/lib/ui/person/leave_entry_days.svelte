<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import { DateTime, Effect } from 'effect';
	import { onDestroy } from 'svelte';
	import {
		Button,
		Combobox,
		confirm_action,
		enum_text,
		Field,
		FieldControl,
		Icon,
		Picker,
		Surface,
		Tooltip,
		ui_text,
		use_form
	} from '@norbital-ai/ui';
	import { create_toggle_group, Debounced } from '@norbital-ai/ui/behaviors';
	import { observe_once } from '@norbital-ai/ui/effect';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import { paidPeriods } from '../payroll/paid_period.svelte.js';
	import { chosenCompanyId } from '../scopes/company_scope.svelte.js';

	let {
		ctx,
		employmentId: initialEmployment,
		entry = null,
		person = false,
		locked = false
	}: {
		ctx: PageContext<
			| 'requester'
			| 'manager'
			| 'entity_hr_controller'
			| 'hr_controller'
			| 'hr_manager'
			| '$approval'
		>;
		employmentId?: Id<'employment'> | null;
		/** A filed entry: its half-days change in place. One a run paid may go too: the next run carries the difference. */
		entry?: Id<'leave_catalog_entry'> | null;
		/** Names the person the entry is for: the HR controller's view; self-service is already theirs. */
		person?: boolean;
		/** Shows a filed entry without changing it: self-service. */
		locked?: boolean;
	} = $props();

	const form = use_form();
	if (form === undefined) throw new Error('Leave days need their record form.');
	const fixedEmployment = initialEmployment != null;
	const showPerson = $derived(!fixedEmployment || person);
	const editable = $derived(!locked && form.mode !== 'view');
	const hrCtx = $derived(ctx.for('manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'));
	const askCtx = $derived(
		ctx.for('requester', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager')
	);
	const paid = paidPeriods({ t: ctx.t, query: () => hrCtx?.query ?? null });
	const clock = ctx.clock('day');
	/** The first day of last year: a person who left before it is not offered. */
	const recent = $derived(`${Number(clock.today.slice(0, 4)) - 1}-01-01`);
	const chosen = $derived(form.id<'employment'>('employment_id'));
	const hrEntities = $derived(
		hrCtx === null
			? null
			: hrCtx.query.entity({ name: 'row', order_by: { name: 'asc' }, limit: 1000 })
	);
	const stintEntity = $derived(
		hrCtx === null || chosen === null
			? null
			: hrCtx.query.entity({
					name: 'default',
					where: { employment: { some: { id: { eq: chosen } } } },
					limit: 1,
					omit: ['changes', 'hr_controllers', 'pay_groups', 'shift_definition', 'employment']
				})
	);
	/** Whose leave a member may file is their own: HR's list is the page's company. */
	const entityId = $derived.by(() => {
		if (hrCtx === null) return null;
		if (stintEntity !== null) return stintEntity.current?.rows[0]?.id ?? null;
		const list = hrEntities?.current?.rows ?? [];
		const picked = chosenCompanyId();
		return (list.find((row) => row.id === picked) ?? list[0])?.id ?? null;
	});
	const catalog = $derived(
		typeof form.get('catalog_code') === 'string' ? String(form.get('catalog_code')) : null
	);
	// the filed entry's half-days
	const captures = $derived(
		entry == null
			? null
			: ctx.query.leave_catalog_entry({
					name: 'default',
					where: { id: { eq: entry } },
					limit: 1,
					omit: ['employment_id', 'payroll_run_id']
				})
	);
	const capturedDays = $derived(captures?.current?.rows[0]?.leave_catalog_entry_day ?? []);
	let pickedMonth = $state<string | null>(null);
	const at = $derived(
		DateTime.startOf(
			DateTime.makeUnsafe(pickedMonth ?? String(capturedDays[0]?.incurred_on ?? clock.today)),
			'month'
		)
	);
	const sessions = $derived.by(() => {
		const operations = form.children.leave_catalog_entry_day ?? [];
		const deleted = new Set(operations.flatMap((op) => (op.action === 'delete' ? [op.id] : [])));
		const stored = capturedDays
			.filter((row) => !deleted.has(row.id))
			.map((row) => ({ date: String(row.incurred_on), part: row.part }));
		return [
			...stored,
			...operations.flatMap<{ date: string; part: 'AM' | 'PM' }>((op) =>
				op.action === 'create' &&
				typeof op.values.incurred_on === 'string' &&
				(op.values.part === 'AM' || op.values.part === 'PM')
					? [{ date: op.values.incurred_on, part: op.values.part }]
					: []
			)
		];
	});
	const putDays = (days: readonly { date: string; part: 'AM' | 'PM' }[]) => {
		const existing = capturedDays;
		form.queue_children('leave_catalog_entry_day', [
			...existing
				.filter(
					(row) =>
						!days.some((day) => day.date === String(row.incurred_on) && day.part === row.part)
				)
				.map((row) => ({ action: 'delete' as const, id: row.id, revision: row.revision })),
			...days
				.filter(
					(day) =>
						!existing.some((row) => day.date === String(row.incurred_on) && day.part === row.part)
				)
				.map((day) => ({
					action: 'create' as const,
					values: { incurred_on: day.date, part: day.part }
				}))
		]);
	};

	const month = $derived(DateTime.formatIsoDateUtc(at));
	// The server reads the law, the ledger and the person's days, and judges as the save does (`leave_days`). It says
	// what leave is on offer and how each day of the month shown stands. A filed entry opened read-only asks too, for
	// its days to be shaded, and is shown as stored where the server does not answer its reader.
	const shown = observe_once(() =>
		chosen === null ||
		askCtx === null ||
		// a filed entry opens on the month of its own days: it asks once they are read
		(captures !== null && captures.current === undefined)
			? null
			: askCtx.run('leave_days', {
					employment: chosen,
					month: PlainDate.unsafe(month),
					days: [],
					...(catalog === null ? {} : { code: catalog }),
					...(entry == null ? {} : { entry })
				})
	);
	// It says of the days chosen what they take and whether they fit, once the choosing pauses: one person starts a
	// call 30 times a minute at most, so the longer the leave, the longer the pause it waits for.
	const settled = new Debounced(
		() => sessions,
		() => Math.min(3000, Math.max(400, 100 * sessions.length))
	);
	const fit = observe_once(() =>
		!editable ||
		askCtx === null ||
		chosen === null ||
		catalog === null ||
		settled.current.length === 0
			? null
			: askCtx.run('leave_days', {
					employment: chosen,
					code: catalog,
					days: settled.current.map((row) => ({
						date: PlainDate.unsafe(row.date),
						part: row.part
					})),
					...(entry == null ? {} : { entry })
				})
	);
	/** The answer for the days as they now stand; none while they are asked about. */
	const answer = $derived(
		sessions.length === 0 ? shown.current : settled.current === sessions ? fit.current : undefined
	);
	const problem = $derived(
		editable ? (answer?.reason ?? shown.error?.message ?? fit.error?.message) : undefined
	);
	const catalogOptions = $derived(
		(shown.current?.types ?? []).map((type) => ({
			value: type.code,
			label: enum_text(type.code),
			...(type.description == null ? {} : { description: type.description }),
			...(type.left == null ? {} : { suffix: ctx.t('component.days_left', { count: type.left }) })
		}))
	);
	const standing = $derived(
		new Map((shown.current?.month ?? []).map((day) => [String(day.date), day]))
	);
	const dates = $derived(
		Array.from({ length: DateTime.toPartsUtc(DateTime.endOf(at, 'month')).day }, (_, day) =>
			DateTime.formatIsoDateUtc(DateTime.add(at, { days: day }))
		)
	);
	const selected = (date: string, part: 'AM' | 'PM') =>
		sessions.some((row) => row.date === date && row.part === part);
	onDestroy(
		form.add_validation(() => {
			if (!editable) return [];
			const message =
				answer?.reason ??
				(sessions.length === 0 ? ctx.t('errors.leave_entry_needs_day') : undefined);
			return message == null ? [] : [{ field: 'leave_catalog_entry_day', message }];
		})
	);
	onDestroy(
		form.confirm_submit(() => {
			// a half-day of a closed month that comes or goes is a correction: the save asks first
			const slot = (date: unknown, part: string) => `${String(date)}:${part}`;
			const before = new Set(capturedDays.map((row) => slot(row.incurred_on, row.part)));
			const after = new Set(sessions.map((session) => slot(session.date, session.part)));
			const moved = [...before, ...after].filter((one) => !before.has(one) || !after.has(one));
			// an entry's days lie in its own stint, so in its own company
			const question = paid.question(
				moved.map((one) => ({ day: one.slice(0, 10), entity: entityId }))
			);
			return question ? confirm_action(question) : Effect.succeed(true);
		})
	);
	const ui = ui_text();
	const shiftMonth = (delta: number) =>
		(pickedMonth = DateTime.formatIsoDateUtc(DateTime.add(at, { months: delta })));
	const monthLabel = $derived(
		new Intl.DateTimeFormat(ctx.locale, {
			month: 'long',
			year: 'numeric',
			timeZone: 'UTC'
		}).format(DateTime.toDateUtc(at))
	);
	const weekday = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
	const PARTS = ['AM', 'PM'] as const;
	const partLabel = (part: 'AM' | 'PM') =>
		part === 'AM' ? ctx.t('component.slot_am') : ctx.t('component.slot_pm');
	const slotKey = (date: string, part: 'AM' | 'PM') => `${date}:${part}`;
	const canSelect = (date: string, part: 'AM' | 'PM') => {
		const day = standing.get(date);
		return (
			editable &&
			catalog !== null &&
			day !== undefined &&
			!day.blocked &&
			!day.taken.some((taken) => taken === part)
		);
	};
	const availableParts = (date: string): readonly ('AM' | 'PM')[] =>
		PARTS.filter((part) => canSelect(date, part));
	const togglePart = (date: string, part: 'AM' | 'PM') => {
		if (!canSelect(date, part)) return;
		const has = selected(date, part);
		const next = has
			? sessions.filter((row) => !(row.date === date && row.part === part))
			: [...sessions, { date, part }];
		putDays(next.sort((a, b) => a.date.localeCompare(b.date) || a.part.localeCompare(b.part)));
	};
	const toggleFullDay = (date: string) => {
		const openParts = availableParts(date);
		if (openParts.length === 0) return;
		const allChosen = openParts.every((part) => selected(date, part));
		const withoutDay = sessions.filter((row) => row.date !== date);
		const next = allChosen
			? withoutDay
			: [...withoutDay, ...openParts.map((part) => ({ date, part }))];
		putDays(next.sort((a, b) => a.date.localeCompare(b.date) || a.part.localeCompare(b.part)));
	};
	const selectedDates = $derived(
		[...new Set(sessions.map((row) => row.date))].sort((a, b) => a.localeCompare(b))
	);
	const monthHolidays = $derived(
		dates.flatMap((date) => {
			const name = standing.get(date)?.holiday;
			return name ? [{ date, name }] : [];
		})
	);
	const slotGroup = create_toggle_group({
		items: () => dates.flatMap((date) => PARTS.map((part) => slotKey(date, part))),
		mode: 'multiple',
		value: () => sessions.map((row) => slotKey(row.date, row.part)),
		disabled: (key) => {
			const split = key.lastIndexOf(':');
			const day = standing.get(key.slice(0, split));
			// a day the server has not answered for is not offered
			return (
				!editable ||
				catalog === null ||
				day === undefined ||
				day.blocked ||
				day.taken.some((part) => part === key.slice(split + 1))
			);
		},
		on_change: (next) => {
			const parsed = next.flatMap<{ date: string; part: 'AM' | 'PM' }>((key) => {
				const split = key.lastIndexOf(':');
				const date = key.slice(0, split);
				const part = key.slice(split + 1);
				return part === 'AM' || part === 'PM' ? [{ date, part }] : [];
			});
			putDays(parsed.sort((a, b) => a.date.localeCompare(b.date)));
		}
	});
</script>

<Stack gap="md">
	<Grid minimum="compact">
		{#if showPerson}
			<FieldControl id="leave-entry-employment" label={ctx.t('component.employment')}>
				<Picker
					{ctx}
					id="leave-entry-employment"
					of="employment"
					where={{
						...(entityId === null ? {} : { entity_id: { eq: entityId } }),
						// who is employed, and who left since the start of last year: older leavers are not offered
						effective_range: { overlaps: { from: PlainDate.unsafe(recent), to: null } }
					}}
					value={chosen}
					disabled={fixedEmployment || !editable}
					on_change={(value) => {
						form.set('employment_id', value);
						form.set('catalog_code', null);
						putDays([]);
					}}
				/>
			</FieldControl>
		{/if}
		<Column span={showPerson ? 1 : 'all'}>
			<FieldControl id="leave-entry-catalog" label={ctx.t('component.leave_type')}>
				<Combobox
					id="leave-entry-catalog"
					options={catalogOptions}
					value={catalog}
					{...catalog === null ? {} : { display: enum_text(catalog) }}
					placeholder={ctx.t('component.select_leave_type')}
					aria-label={ctx.t('component.leave_type')}
					disabled={!editable}
					on_change={(value) => form.set('catalog_code', value)}
				/>
			</FieldControl>
		</Column>
	</Grid>

	{#if editable}<p class="text-xs text-muted-foreground">
			{ctx.t('component.half_day_hint')}
		</p>{/if}
	<Surface tone="card" padding="none" radius="control" class="@container overflow-hidden">
		<Cluster justify="between" align="center" class="border-b px-3 py-2">
			<Button
				variant="ghost"
				size="icon"
				aria-label={ui('previous')}
				onclick={() => shiftMonth(-1)}
			>
				<Icon name="lucide:chevron-left" class="size-3.5" />
			</Button>
			<span class="text-sm font-medium">{monthLabel}</span>
			<Button variant="ghost" size="icon" aria-label={ui('next')} onclick={() => shiftMonth(1)}>
				<Icon name="lucide:chevron-right" class="size-3.5" />
			</Button>
		</Cluster>
		<div
			class="grid grid-cols-7 border-b bg-muted/40 text-center text-micro font-medium text-muted-foreground"
		>
			{#each weekday as day, index (index)}<span class="py-1">{day}</span>{/each}
		</div>
		<div class="grid grid-cols-7" {...slotGroup.root_attrs()} aria-label={monthLabel}>
			{#each dates as date, index (date)}
				{@const day = standing.get(date)}
				{@const amOn = selected(date, 'AM')}
				{@const pmOn = selected(date, 'PM')}
				{@const openParts = availableParts(date)}
				{@const fullOn = openParts.length > 0 && openParts.every((part) => selected(date, part))}
				{@const partialOn = (amOn || pmOn) && !fullOn}
				<div
					class="flex min-h-14 flex-col border-b border-r p-1 text-xs last:border-r-0 @sm:min-h-24"
					style:grid-column-start={index === 0
						? DateTime.toPartsUtc(DateTime.makeUnsafe(date)).weekDay + 1
						: undefined}
					class:bg-muted={day?.off != null}
					class:opacity-40={day?.blocked === true}
				>
					<button
						type="button"
						disabled={openParts.length === 0}
						aria-pressed={amOn || pmOn}
						aria-label={ctx.t('component.toggle_full_day', { date })}
						onclick={() => toggleFullDay(date)}
						class="flex min-h-11 w-full flex-1 flex-col items-center justify-center gap-0.5 rounded-md border px-1 py-1 text-xs transition-colors active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 @sm:hidden {amOn &&
						pmOn
							? 'border-foreground bg-foreground font-medium text-background'
							: partialOn
								? 'border-foreground bg-foreground/15 font-medium text-foreground'
								: 'border-transparent text-foreground hover:bg-muted'}"
					>
						<span class="tabular-nums">{Number(date.slice(8))}</span>
						{#if amOn && !pmOn}
							<span class="text-micro leading-none">{partLabel('AM')}</span>
						{:else if pmOn && !amOn}
							<span class="text-micro leading-none">{partLabel('PM')}</span>
						{:else if day?.holiday}
							<span class="size-1.5 rounded-full bg-warning" aria-hidden="true"></span>
						{/if}
					</button>

					<div class="hidden items-center justify-between gap-0.5 @sm:flex">
						<button
							type="button"
							disabled={openParts.length === 0}
							aria-pressed={fullOn}
							aria-label={ctx.t('component.toggle_full_day', { date })}
							onclick={() => toggleFullDay(date)}
							class="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm px-1 text-micro tabular-nums transition-colors disabled:cursor-default disabled:opacity-60 {fullOn
								? 'bg-foreground/15 font-medium text-foreground'
								: 'text-muted-foreground hover:bg-muted hover:text-foreground'}"
						>
							{Number(date.slice(8))}
						</button>
						{#if day?.holiday}
							<Tooltip text={day.holiday}>
								{#snippet trigger({ props })}
									<button
										{...props}
										type="button"
										aria-label={day.holiday}
										class="inline-flex size-5 items-center justify-center rounded-sm text-tone-warning-text hover:bg-accent"
									>
										<span class="size-1.5 rounded-full bg-warning"></span>
									</button>
								{/snippet}
							</Tooltip>
						{/if}
					</div>
					<div class="hidden flex-1 flex-col gap-1 pt-1 @sm:flex">
						{#each PARTS as part (part)}
							{@const key = slotKey(date, part)}
							<button
								{...slotGroup.item_attrs(key)}
								{@attach slotGroup.item(key)}
								aria-label={ctx.t('component.slot_aria', { date, part: partLabel(part) })}
								class="min-h-9 w-full min-w-0 flex-1 rounded-md border px-0.5 py-1 text-micro transition-colors active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-30 {selected(
									date,
									part
								)
									? 'border-foreground bg-foreground font-medium text-background'
									: 'border-border text-muted-foreground hover:border-foreground hover:bg-muted'}"
							>
								{partLabel(part)}
							</button>
						{/each}
					</div>
				</div>
			{/each}
		</div>
		{#if editable && selectedDates.length > 0}
			<div class="divide-y divide-border border-t bg-muted/20 px-3 py-1 @sm:hidden">
				{#each selectedDates as date (date)}
					<div class="flex items-center justify-between gap-2 py-2">
						<span class="text-xs font-medium tabular-nums">{date}</span>
						<div class="flex items-center gap-2">
							{#each PARTS as part (part)}
								<button
									type="button"
									disabled={!canSelect(date, part)}
									aria-pressed={selected(date, part)}
									aria-label={ctx.t('component.slot_aria', { date, part: partLabel(part) })}
									onclick={() => togglePart(date, part)}
									class="min-h-10 min-w-12 rounded-md border px-3 py-1 text-xs font-medium transition-colors active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-30 {selected(
										date,
										part
									)
										? 'border-foreground bg-foreground text-background'
										: 'border-border bg-background text-muted-foreground hover:bg-muted'}"
								>
									{partLabel(part)}
								</button>
							{/each}
						</div>
					</div>
				{/each}
			</div>
		{/if}
		{#if monthHolidays.length > 0}
			<div class="border-t bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
				<Cluster gap="sm" align="center">
					{#each monthHolidays as holiday (holiday.date)}
						<span class="inline-flex items-center gap-1.5">
							<span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
							<span class="tabular-nums">{Number(holiday.date.slice(8))}</span>
							<span>{holiday.name}</span>
						</span>
					{/each}
				</Cluster>
			</div>
		{/if}
	</Surface>

	<Cluster justify="between">
		<span class={problem == null ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}>
			{problem ??
				(editable && answer?.before != null && answer.after != null
					? ctx.t('component.days_taken', {
							count: answer.takes,
							available: answer.before,
							left: answer.after
						})
					: ctx.t('component.days_counted', { count: answer?.takes ?? sessions.length / 2 }))}
		</span>
	</Cluster>
	<Field {ctx} name="evidence_file" />
</Stack>
