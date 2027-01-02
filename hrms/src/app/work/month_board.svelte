<!--
	The period at a glance: one row per roster, one narrow column per day. A cell opens the day's
	roster entry, or creates one for that roster and date.
-->
<script lang="ts">
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Icon,
		Popover,
		ApprovalAccent,
		Tooltip,
		cn,
		CustomView,
		RecordShell,
		Sheet,
		virtual_grid
	} from '@norbital-ai/ui';
	import { Cluster, Scroll } from '@norbital-ai/ui/layout';
	import { observe_once } from '@norbital-ai/ui/effect';
	import { Effect } from 'effect';
	import { isJsonObject, jsonObject } from '../../service/foundation/+service.js';
	import { idOf, restOf } from '../../service/reads/io.js';
	import { employmentOn, segmentsOf } from '../../data/model/employee_profile/service/person.js';
	import { downloadRosterWorkbook } from './roster_download.js';
	import DayCell from './day_cell.svelte';
	import {
		briefDayLabel,
		buildDays,
		createBoardIndex,
		datesBetween,
		dayKey,
		describeDay,
		hoursLabel,
		type Day,
		type Person
	} from '../../lib/ui/roster/month_board.js';

	type BoardEntry = (typeof boardEntries)[number];
	type BoardPerson = Person & {
		readonly number: string;
		readonly name: string;
		readonly entries: readonly BoardEntry[];
	};

	let {
		ctx,
		company,
		from,
		to,
		today,
		scheduleMode = false
	}: {
		ctx: AppPageContext<'work', 'work'>;
		company: {
			readonly id: Id<'entity'>;
			readonly name: string;
			readonly time_zone: string;
		};
		/** The first and last day shown, both inclusive. */
		from: string;
		to: string;
		today: string;
		/** Work's own-company schedule mode (non-HR team leaders & supervisors): uses named schedule queries and hides payroll exports. */
		scheduleMode?: boolean;
	} = $props();

	const WEEKDAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;
	const PERSON_REM = 10;
	const DAY_REM = 4.5;
	const ROW_REM = 3.75; // h-14 (3.5rem) + p-0.5 (0.25rem) + 1px bottom border
	let creating = $state<{ employmentId: Id<'employment'>; date: string } | null>(null);
	let pickedDay = $state<string | null>(null);

	const companyId = $derived(company.id);
	const fromDate = $derived(PlainDate.unsafe(from));
	const toDate = $derived(PlainDate.unsafe(to));
	const dates = $derived(datesBetween(from, to));
	const selectedDay = $derived(
		pickedDay !== null && dates.includes(pickedDay)
			? pickedDay
			: dates.includes(today)
				? today
				: (dates[0] ?? from)
	);
	const remPx = $derived(
		typeof document !== 'undefined'
			? parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
			: 16
	);
	const rowPx = $derived(Math.round(remPx * ROW_REM + 1));
	const dayPx = $derived(remPx * DAY_REM);

	const mode = $derived(
		ctx.match({
			hr: ['admin', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
			schedule: ['supervisor', 'team_leader']
		})
	);
	const canUpload = $derived(ctx.with({ create: ['roster_entry'] }) !== null);

	// Keyed by company only so month changes hit the live cache and never refetch shift definitions.
	const shiftDefinitions = $derived(
		ctx.query.shift_definition({
			name: 'kiosk',
			where: { entity_id: { eq: companyId } },
			// fuselage-check:allow page-read-limit -- one company's shifts, every one a choice on the board
			limit: 10000
		})
	);
	const shiftPatterns = $derived(
		ctx.query.shift_pattern({
			name: 'kiosk',
			where: { entity_id: { eq: companyId } },
			// fuselage-check:allow page-read-limit -- one company's patterns, every one a choice on the board
			limit: 10000
		})
	);
	const rosterWhere = $derived({
		employment_id: { is: { entity_id: { eq: companyId } } },
		work_date: { gte: fromDate, lte: toDate }
	});
	// Keyed by company + month; fires in parallel with the company's (no waterfall) and bounds stints and leave to the visible month.
	const stints = $derived(
		ctx.query.employment({
			name: 'board',
			where: {
				entity_id: { eq: companyId },
				effective_range: { overlaps: { from: fromDate, to: toDate } }
			},
			order_by: { employee_number: 'asc' },
			// fuselage-check:allow page-read-limit -- everyone employed that month has a line on the board
			limit: 10000
		})
	);
	/** The month's roster days: the query a viewer reads decides whether a day names its findings. */
	const rosterDays = $derived(
		mode.kind === 'schedule'
			? mode.ctx.query.roster_entry({
					name: 'day',
					where: rosterWhere,
					// fuselage-check:allow page-read-limit -- the board draws every day of the month for everyone, and reads on past this many
					limit: 10000
				})
			: mode.ctx.query.roster_entry({
					name: 'board',
					where: rosterWhere,
					// fuselage-check:allow page-read-limit -- the board draws every day of the month for everyone, and reads on past this many
					limit: 10000
				})
	);
	const holidays = $derived(
		ctx.query.holiday({
			name: 'kiosk',
			where: {
				entity_id: { eq: companyId },
				published_at: { is_null: false },
				or: [{ date: { gte: fromDate, lte: toDate } }, { replaces: { gte: fromDate, lte: toDate } }]
			},
			// fuselage-check:allow page-read-limit -- one company's holidays of one month
			limit: 10000
		})
	);
	const leave = $derived(
		mode.kind === 'schedule'
			? mode.ctx.query.leave_catalog_entry({
					name: 'kiosk',
					where: {
						employment_id: { is: { entity_id: { eq: companyId } } },
						encashment: { eq: false },
						leave_catalog_entry_day: { some: { incurred_on: { gte: fromDate, lte: toDate } } }
					},
					// fuselage-check:allow page-read-limit -- the board draws every leave of the month
					limit: 10000
				})
			: mode.ctx.query.leave_catalog_entry({
					name: 'board',
					where: {
						employment_id: { is: { entity_id: { eq: companyId } } },
						encashment: { eq: false },
						leave_catalog_entry_day: { some: { incurred_on: { gte: fromDate, lte: toDate } } }
					},
					// fuselage-check:allow page-read-limit -- the board draws every leave of the month
					limit: 10000
				})
	);
	const reads = $derived([shiftDefinitions, shiftPatterns, stints, rosterDays, holidays, leave]);

	// Automatically page past 10,000 roster entries (>~320 employees × 31 days) so large companies never truncate silently.
	const extraRosterEntries = observe_once(() => {
		const first = rosterDays.current;
		if (first?.next == null) return null;
		const where = rosterWhere;
		const active = mode;
		return active.kind === 'schedule'
			? restOf(first, (after) =>
					active.ctx.query.roster_entry({ name: 'day', where, limit: 10000, after })
				)
			: restOf(first, (after) =>
					active.ctx.query.roster_entry({ name: 'board', where, limit: 10000, after })
				);
	});

	const truncated = $derived(
		[stints, shiftDefinitions, shiftPatterns, holidays, leave].some(
			(read) => read.current?.next != null
		)
	);

	const stintById = $derived(
		new Map((stints.current?.rows ?? []).map((row) => [String(row.id), row]))
	);
	const boardEntries = $derived(
		[...(rosterDays.current?.rows ?? []), ...(extraRosterEntries.current ?? [])].flatMap(
			({ employment_id, ...entry }) =>
				employment_id === null ? [] : [{ ...entry, employment_id: employment_id.id }]
		)
	);
	const entriesByEmployment = $derived(
		Map.groupBy(boardEntries, (entry) => String(entry.employment_id))
	);
	const people = $derived.by(() => {
		const byPerson = new Map<string, NonNullable<typeof stints.current>['rows'][number][]>();
		// the read holds only the stints in the month: nobody stays on the board past the month they left
		for (const stint of stints.current?.rows ?? []) {
			const employee = String(stint.employee_id?.id);
			byPerson.set(employee, [...(byPerson.get(employee) ?? []), stint]);
		}
		return [...byPerson]
			.flatMap(([employee, rows]): BoardPerson[] => {
				const ordered = rows.toSorted((left, right) =>
					String(left.effective_range.from).localeCompare(String(right.effective_range.from))
				);
				// a stint runs one shift pattern between its changes of terms
				const spells = ordered.flatMap((stint) => {
					const parts = {
						stint: jsonObject({ id: stint.id, effective_range: stint.effective_range }),
						terms: (stint.terms ?? []).map(jsonObject),
						parameters: [],
						profile: {},
						dependants: []
					};
					return segmentsOf(parts).map((segment) => {
						const agreed = employmentOn(parts, segment.from).terms;
						const pattern = isJsonObject(agreed) ? agreed.shift_pattern_id : null;
						return {
							id: String(stint.id),
							from: segment.from,
							to: segment.to,
							patternId: typeof pattern === 'string' ? pattern : null
						};
					});
				});
				const latest = ordered.at(-1);
				const current = spells.at(-1);
				// a stint with no day in it has nothing to draw
				if (latest === undefined || current === undefined) return [];
				const entries = spells.flatMap(({ id }) => entriesByEmployment.get(id) ?? []);
				return [
					{
						...current,
						id: employee,
						employee,
						contracts: spells,
						number: latest.employee_number,
						name: latest.employee_id?.name ?? '',
						entries
					}
				];
			})
			.toSorted(
				(left, right) =>
					left.number.localeCompare(right.number) || left.name.localeCompare(right.name)
			);
	});
	const byId = $derived(new Map(people.map((person) => [person.id, person])));
	const entries = $derived(people.flatMap((person) => person.entries));
	const entryById = $derived(new Map(entries.map((entry) => [String(entry.id), entry])));
	// the zone the board's times are placed in, never the browser's
	const timeZone = $derived(company.time_zone);
	// the company's holidays head a column; a person's own shows on their row alone
	const holidayByDate = $derived(
		new Map(
			(holidays.current?.rows ?? [])
				.filter((row) => row.employee_id === null)
				.map((row) => [String(row.date).slice(0, 10), row.name])
		)
	);
	const selectedHoliday = $derived(holidayByDate.get(selectedDay) ?? null);
	const leaveRows = $derived(
		(leave.current?.rows ?? []).flatMap((row) => {
			const stint = stintById.get(String(row.employment_id?.id));
			const employee = stint?.employee_id?.id;
			return stint === undefined || employee == null
				? []
				: [
						{
							...row,
							employment_id: stint.id,
							...(scheduleMode ? { catalog_code: ctx.t('roster.leave') } : {}),
							days: row.leave_catalog_entry_day.flatMap(({ incurred_on, part }) =>
								incurred_on >= from && incurred_on <= to ? [{ date: incurred_on, part }] : []
							),
							employee: String(employee)
						}
					];
		})
	);
	const month = $derived({
		dates,
		people,
		entries,
		shifts: shiftDefinitions.current?.rows ?? [],
		patterns: shiftPatterns.current?.rows ?? [],
		holidays: holidays.current?.rows ?? [],
		leave: leaveRows,
		today
	});
	// Lazy memoized cell builder: only computes `Day` objects for the visible virtual slice.
	const boardIndex = $derived(createBoardIndex(month));
	const loading = $derived(
		reads.some((read) => read.current === undefined) || extraRosterEntries.loading
	);
	const error = $derived(
		reads.find((read) => read.error)?.error?.message ?? extraRosterEntries.error?.message
	);

	let filteredIds = $state.raw<readonly string[] | null>(null);
	const activeRows = $derived(
		filteredIds === null ? people : filteredIds.flatMap((id) => byId.get(id) ?? [])
	);

	// 2D fixed-stride virtualizer: O(1) math on both rows and day columns, zero per-row ResizeObserver.
	const grid = virtual_grid({
		rows: {
			count: () => activeRows.length,
			key: (i) => activeRows[i]?.id ?? String(i),
			size: () => rowPx,
			threshold: 15,
			overscan: 8
		},
		cols: {
			count: () => dates.length,
			key: (i) => dates[i] ?? String(i),
			size: () => dayPx,
			threshold: 14,
			overscan: 4,
			max_overscan: 8
		}
	});

	const visibleDates = $derived(grid.cols.slice(dates));
	const guideDay = $derived.by(() => {
		if (loading || !ctx.ui.landmarks) return null;
		for (const person of grid.rows.slice(activeRows)) {
			for (const date of visibleDates) {
				const day = boardIndex.day(person, date);
				if (day?.employed && day.entryId == null) return { person: person.id, date };
			}
		}
		return null;
	});
	const visibleColSpan = $derived(
		1 + (grid.cols.on ? 1 : 0) + visibleDates.length + (grid.cols.on && grid.cols.after > 0 ? 1 : 0)
	);

	// Lazily hydrate full cell tooltip & aria-label on hover/focus so fast scrolling never formats Intl strings.
	const fullDescriptions = new WeakMap<Day, string>();
	function hydrateTip(button: HTMLButtonElement, day: Day, person: BoardPerson, date: string) {
		let text = fullDescriptions.get(day);
		if (text === undefined) {
			text = describeDay(day, `${person.name} · ${date}`, timeZone, ctx.t);
			fullDescriptions.set(day, text);
		}
		if (button.title !== text) {
			button.title = text;
			button.setAttribute('aria-label', text);
		}
	}

	function syncShown(shown: readonly { readonly id: unknown }[]) {
		return () => {
			const sameAsAll =
				shown.length === people.length &&
				shown.every((row, index) => String(row.id) === people[index]?.id);
			const next = sameAsAll ? null : shown.map((row) => String(row.id));
			const unchanged =
				next === filteredIds ||
				(next !== null &&
					filteredIds !== null &&
					next.length === filteredIds.length &&
					next.every((id, index) => id === filteredIds?.[index]));
			if (!unchanged) {
				filteredIds = next;
				grid.rows.reset();
			}
		};
	}

	function nonEmployedReason(day: Day): string {
		return day.left != null
			? ctx.t(day.gone ? 'roster.left_on' : 'roster.leaving_on', { date: day.left })
			: ctx.t('roster.outside_employment');
	}

	function openDay(day: Day, person: BoardPerson) {
		if (!day.employed) return;
		if (day.entryId != null) {
			ctx.open('roster_entry', day.entryId);
			return;
		}
		if (!canUpload) return;
		if (day.employmentId == null) return;
		creating = { employmentId: idOf('employment', day.employmentId), date: day.date };
	}

	function downloadRoster() {
		const days = buildDays(month);
		const rows = people.flatMap((person) =>
			dates.flatMap((date) => {
				const day = days.get(dayKey(person.id, date));
				if (day?.employed !== true) return [];
				const entry = person.entries.find((row) => row.id === day.entryId);
				const closed = (intervals: Day['intervals'] | undefined) => {
					const first = intervals?.[0];
					return first?.end == null ? null : { start: first.start, end: first.end };
				};
				return [
					{
						number: person.number,
						name: person.name,
						date,
						shift: day.shift ?? day.projectedShift,
						planned: closed(entry?.planned_overtime_intervals),
						time_off: entry?.overtime_as_time_off === true,
						worked: closed(day.intervals)
					}
				];
			})
		);
		return Effect.tryPromise({
			try: () => downloadRosterWorkbook(from.slice(0, 7), rows, timeZone),
			catch: (err) => (err instanceof Error ? err : new Error(String(err)))
		});
	}
</script>

{#snippet incomplete()}
	<Popover.Root>
		<Popover.Trigger
			class="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-tone-warning-text hover:bg-accent active:bg-accent pointer-coarse:size-11"
			aria-label={ctx.t('app.hr_employee.calendar_incomplete')}
		>
			<Icon name="lucide:triangle-alert" class="size-4" />
		</Popover.Trigger>
		<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
			{ctx.t('app.hr_employee.calendar_incomplete')}
		</Popover.Content>
	</Popover.Root>
{/snippet}

{#if error != null}
	<p class="text-sm text-destructive" role="alert">{error}</p>
{:else}
	<CustomView
		{ctx}
		of={people.map(({ id, number, name }) => ({ id, number, name }))}
		fields={[
			{ field: 'number', label: ctx.t('models.employment.fields.employee_number') },
			{ field: 'name', label: ctx.t('roster.person') }
		]}
		key="roster-board"
		landmark="roster-board"
		model="roster_entry"
		toolbar={{
			...(truncated ? { trailing: incomplete } : {}),
			new: false,
			context: { entity_id: company.id, from: fromDate, to: toDate, schedule: scheduleMode },
			actions: [
				{
					landmark: 'workbook',
					run: downloadRoster,
					icon: 'lucide:download',
					name: ctx.t('roster.download_workbook'),
					disabled: () => (loading ? ctx.t('component.loading') : null)
				}
			]
		}}
	>
		{#snippet children(shown)}
			<div class="contents" {@attach syncShown(shown)}></div>
			{@render board(activeRows)}
		{/snippet}
		{#snippet empty()}
			{#if !loading}<p class="text-sm text-muted-foreground">{ctx.t('v2.no_rosters')}</p>{/if}
		{/snippet}
	</CustomView>
{/if}

{#snippet mobileDaySummary(day: Day)}
	<Cluster gap="xs" align="center">
		{#if day.shift != null}
			<Badge variant="outline">
				{day.shift}{#if day.plannedOvertimeMinutes > 0}
					+{hoursLabel(day.plannedOvertimeMinutes)}{/if}
			</Badge>
		{:else if day.projectedShift != null}
			<Badge variant="default">{day.projectedShift}</Badge>
		{/if}
		{#if day.leave != null}
			<Badge variant="info">{day.leave.label}{day.leave.half ? ' ½' : ''}</Badge>
		{/if}
		{#if day.holiday != null}
			<Badge variant="warning">{day.holiday}</Badge>
		{/if}
		{#if day.unclosed === 'forgotten'}
			<Badge variant={day.absent ? 'destructive' : 'warning'}>
				{ctx.t('roster.clock_out_missing')}
			</Badge>
		{:else if day.absent}
			<Badge variant="destructive">
				{ctx.t(day.intervals == null ? 'roster.attendance_missing' : 'roster.layer_awol')}
			</Badge>
		{:else if day.unclosed === 'open'}
			<Badge variant="warning">{ctx.t('roster.progress_open')}</Badge>
		{:else if day.percent != null}
			<Badge variant={day.percent < 100 ? 'warning' : 'success'}>{day.percent}%</Badge>
		{/if}
		{#if day.findings.length > 0}
			<Badge variant="warning">
				<Icon name="lucide:triangle-alert" class="size-3" />
				{day.findings.length}
			</Badge>
		{/if}
	</Cluster>
	{#if day.findings.length > 0}
		<p class="text-xs text-tone-warning-text">{day.findings[0]}</p>
	{/if}
{/snippet}

{#snippet board(rows: readonly BoardPerson[])}
	<div class="@container flex min-h-0 min-w-0 flex-1 flex-col">
		<div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2 @xl:hidden">
			<Scroll
				axis="x"
				snap="proximity"
				name={ctx.t('roster.day_strip')}
				fade={false}
				class="shrink-0"
			>
				<div class="flex items-center gap-1 pb-1">
					{#each dates as date (date)}
						{@const holiday = holidayByDate.get(date)}
						{@const wd = boardIndex.weekday(date)}
						{@const active = date === selectedDay}
						<button
							type="button"
							aria-pressed={active}
							aria-label={holiday ? `${date} · ${holiday}` : date}
							class={cn(
								'flex min-h-11 min-w-11 shrink-0 snap-start flex-col items-center justify-center rounded-md border px-2 py-1 text-center text-xs transition-colors active:scale-[0.98]',
								active
									? 'border-foreground bg-foreground text-background'
									: cn(
											'border-border bg-card text-foreground hover:bg-accent active:bg-accent',
											(wd === 0 || wd === 6) && 'bg-muted/60',
											holiday != null && 'border-tone-warning-border bg-warning/10',
											date === today && 'ring-1 ring-brand'
										)
							)}
							onclick={() => (pickedDay = date)}
						>
							<span
								class={cn('text-micro', active ? 'text-background/80' : 'text-muted-foreground')}
							>
								{holiday == null ? WEEKDAY_LETTERS[wd] : ctx.t('roster.public_holiday_mark')}
							</span>
							<span class="font-medium tabular-nums">{Number(date.slice(8, 10))}</span>
						</button>
					{/each}
				</div>
			</Scroll>
			{#if selectedHoliday !== null}
				<div
					class="flex items-center gap-2 rounded-md border border-tone-warning-border bg-warning/10 px-3 py-1.5 text-xs text-tone-warning-text"
				>
					<Icon name="lucide:calendar" class="size-3.5 shrink-0" />
					<span class="min-w-0 truncate">
						{ctx.t('roster.public_holiday')}: {selectedHoliday}
					</span>
				</div>
			{/if}
			<Scroll
				name={ctx.t('roster.board_scroll_name')}
				size="fill"
				fade={false}
				class="rounded-lg border bg-card"
			>
				<div class="divide-y divide-border" aria-busy={loading}>
					{#each rows as person (person.id)}
						{@const day = loading ? null : boardIndex.day(person, selectedDay)}
						{#if day == null}
							<div class="p-3">
								<span
									class="block h-10 w-full animate-pulse rounded-sm bg-muted motion-reduce:animate-none"
								></span>
							</div>
						{:else if !day.employed}
							<div class="flex items-center justify-between gap-3 bg-muted/20 px-3 py-2.5">
								<div class="min-w-0">
									<p class="truncate text-sm font-medium text-muted-foreground">{person.name}</p>
									<p class="truncate font-mono text-xs text-muted-foreground tabular-nums">
										{person.number}
									</p>
								</div>
								<span class="shrink-0 text-xs text-muted-foreground">
									{nonEmployedReason(day)}
								</span>
							</div>
						{:else if day.entryId != null || canUpload}
							<button
								type="button"
								class="relative flex min-h-14 w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-accent/50 active:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
								aria-label={describeDay(day, `${person.name} · ${selectedDay}`, timeZone, ctx.t)}
								aria-haspopup="dialog"
								onclick={() => openDay(day, person)}
							>
								<div class="flex min-w-0 flex-1 flex-col gap-1">
									<div class="flex min-w-0 items-baseline gap-2">
										<span class="truncate text-sm font-medium">{person.name}</span>
										<span class="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
											{person.number}
										</span>
									</div>
									{@render mobileDaySummary(day)}
								</div>
								<span class="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
									{#if day.entryId == null}
										<span>{ctx.t('roster.add_day')}</span>
										<Icon name="lucide:plus" class="size-4" />
									{:else}
										<Icon name="lucide:chevron-right" class="size-4" />
									{/if}
								</span>
								{#if day.entryId != null}<ApprovalAccent
										{ctx}
										row={entryById.get(day.entryId)}
									/>{/if}
							</button>
						{:else}
							<Popover.Root>
								<Popover.Trigger
									class="relative flex min-h-14 w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-accent/50 active:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
									aria-label={briefDayLabel(day, `${person.name} · ${selectedDay}`)}
								>
									<div class="flex min-w-0 flex-1 flex-col gap-1">
										<div class="flex min-w-0 items-baseline gap-2">
											<span class="truncate text-sm font-medium">{person.name}</span>
											<span class="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
												{person.number}
											</span>
										</div>
										{@render mobileDaySummary(day)}
									</div>
									<Icon name="lucide:info" class="size-4 shrink-0 text-muted-foreground" />
								</Popover.Trigger>
								<Popover.Content align="end" max_width={360} class="wrap-anywhere text-xs">
									{describeDay(day, `${person.name} · ${selectedDay}`, timeZone, ctx.t)}
								</Popover.Content>
							</Popover.Root>
						{/if}
					{/each}
				</div>
			</Scroll>
		</div>

		<div class="hidden min-h-0 min-w-0 flex-1 flex-col @xl:flex">
			<Scroll
				name={ctx.t('roster.board_scroll_name')}
				axis="both"
				size="fill"
				fade={false}
				class="rounded-lg border bg-card [overflow-anchor:none]"
			>
				<table
					class="table-fixed border-separate border-spacing-0 text-left text-xs"
					style:width={`${PERSON_REM + dates.length * DAY_REM}rem`}
					aria-busy={loading}
					aria-label={ctx.t('roster.board_scroll_name')}
				>
					<colgroup>
						<col style:width={`${PERSON_REM}rem`} />
						{#if grid.cols.on}<col style:width={`${grid.cols.before}px`} />{/if}
						{#each visibleDates as date (date)}<col style:width={`${DAY_REM}rem`} />{/each}
						{#if grid.cols.on && grid.cols.after > 0}<col
								style:width={`${grid.cols.after}px`}
							/>{/if}
					</colgroup>
					<thead>
						<tr>
							<th
								scope="col"
								class="sticky top-0 left-0 z-30 border-r border-b bg-card px-3 py-1.5 text-left"
							>
								<span class="block font-medium">{ctx.t('roster.person')}</span>
								<span class="block text-micro text-muted-foreground">
									{ctx.t('roster.plan_recorded')} · {ctx.t('component.work_day_actual')}
								</span>
							</th>
							{#if grid.cols.on}
								<th
									aria-hidden="true"
									class="border-0! p-0!"
									style:width={`${grid.cols.before}px`}
									{@attach grid.cols.anchor}
								></th>
							{/if}
							{#each visibleDates as date (date)}
								{@const holiday = holidayByDate.get(date)}
								{@const wd = boardIndex.weekday(date)}
								<th
									scope="col"
									class={cn(
										'sticky top-0 z-20 h-10 border-b bg-card text-center font-medium',
										(wd === 0 || wd === 6) && 'bg-muted',
										// a tint is an image over the solid colour: rows scroll beneath this header
										(holiday != null || date === today) && 'bg-linear-to-b',
										holiday != null && 'from-warning/10 to-warning/10',
										date === today && 'from-brand/10 to-brand/10',
										date < today && 'text-muted-foreground'
									)}
								>
									{#if holiday != null}
										<Tooltip text={holiday}>
											{#snippet trigger({ props })}
												<button
													{...props}
													type="button"
													aria-label={`${date} · ${holiday}`}
													class="flex size-full flex-col items-center justify-center rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
												>
													<span class="block text-meta">
														{ctx.t('roster.public_holiday_mark')}
													</span>
													<span class="block tabular-nums">{Number(date.slice(8, 10))}</span>
												</button>
											{/snippet}
										</Tooltip>
									{:else}
										<span class="block text-meta">{WEEKDAY_LETTERS[wd]}</span>
										<span class="block tabular-nums">{Number(date.slice(8, 10))}</span>
									{/if}
								</th>
							{/each}
							{#if grid.cols.on && grid.cols.after > 0}
								<th aria-hidden="true" class="border-0! p-0!" style:width={`${grid.cols.after}px`}
								></th>
							{/if}
						</tr>
					</thead>
					<tbody>
						{#if grid.rows.on}
							<tr aria-hidden="true" {@attach grid.rows.anchor}>
								<td
									colspan={visibleColSpan}
									class="border-0! p-0! leading-none"
									style:height={`${grid.rows.before}px`}
								></td>
							</tr>
						{/if}
						{#each grid.rows.slice(rows) as person (person.id)}
							<tr>
								<th
									scope="row"
									class="sticky left-0 z-10 border-r border-b bg-card px-3 py-1.5 text-left font-normal"
								>
									<span class="block truncate font-mono tabular-nums">{person.number}</span>
									<span class="block truncate text-micro text-muted-foreground">{person.name}</span>
								</th>
								{#if grid.cols.on}
									<td aria-hidden="true" class="border-0! p-0!"></td>
								{/if}
								{#each visibleDates as date (date)}
									{@const day = loading ? null : boardIndex.day(person, date)}
									<td class={cn('border-b p-0.5', date === today && 'bg-brand/5')}>
										{#if day == null}
											<span
												class="block h-14 w-full animate-pulse rounded-sm bg-muted motion-reduce:animate-none"
											></span>
										{:else if day.employed}
											<button
												type="button"
												class="relative block h-14 w-full cursor-pointer rounded-sm hover:ring-1 hover:ring-ring active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
												{@attach ctx.ui.landmarks?.anchor(
													guideDay?.person === person.id && guideDay.date === date
														? 'day'
														: undefined
												)}
												aria-label={briefDayLabel(day, `${person.name} · ${date}`)}
												aria-haspopup="dialog"
												onpointerenter={(e) => hydrateTip(e.currentTarget, day, person, date)}
												onfocus={(e) => hydrateTip(e.currentTarget, day, person, date)}
												onclick={() => openDay(day, person)}
											>
												<DayCell {ctx} {day} />
												{#if day.entryId != null}<ApprovalAccent
														{ctx}
														row={entryById.get(day.entryId)}
													/>{/if}
											</button>
										{:else}
											{@const reason = nonEmployedReason(day)}
											<Tooltip text={`${person.name} · ${date} · ${reason}`}>
												{#snippet trigger({ props })}
													<button
														{...props}
														type="button"
														class="relative block h-14 w-full rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
														aria-label={`${person.name} · ${date} · ${reason}`}
													>
														<DayCell {ctx} {day} />
													</button>
												{/snippet}
											</Tooltip>
										{/if}
									</td>
								{/each}
								{#if grid.cols.on && grid.cols.after > 0}
									<td aria-hidden="true" class="border-0! p-0!"></td>
								{/if}
							</tr>
						{/each}
						{#if grid.rows.on && grid.rows.after > 0}
							<tr aria-hidden="true">
								<td
									colspan={visibleColSpan}
									class="border-0! p-0! leading-none"
									style:height={`${grid.rows.after}px`}
								></td>
							</tr>
						{/if}
					</tbody>
				</table>
			</Scroll>
		</div>
	</div>
{/snippet}

{#if creating != null}
	<Sheet
		open
		on_open_change={(open) => !open && (creating = null)}
		title={ctx.t('models.roster_entry.singular')}
	>
		<RecordShell
			{ctx}
			of="roster_entry"
			mode="create"
			values={{
				employment_id: creating.employmentId,
				work_date: PlainDate.unsafe(creating.date)
			}}
			on_done={() => (creating = null)}
		/>
	</Sheet>
{/if}
