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
		ui_text,
		use_form
	} from '@norbital-ai/ui';
	import { create_toggle_group } from '@norbital-ai/ui/behaviors';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import {
		accountsOf,
		eventsOf,
		leftOn,
		unlimited
	} from '../../../data/model/employee_profile/employee_balance/service/core.js';
	import { isJsonObject, jsonObject, type JsonObject } from '../../foundation.js';
	import { inForce } from '../../dated.js';
	import { leaveOffDay } from '../../../data/model/roster_entry/service/attendance.js';
	import {
		knownOf,
		leaveOff,
		leaveShort,
		leaveTaken
	} from '../../../data/model/employee_profile/employee_balance/service/service.js';
	import {
		PARAMETER_FIELDS,
		PROFILE_FIELDS,
		STINT_FIELDS,
		TERM_FIELDS,
		chainOf,
		leaveDaysOf,
		startsOf,
		termsChange
	} from '../../../data/model/employee_profile/service/person.js';
	import { pageLaws } from '../law.svelte.js';
	import { isHr } from '../scopes/hr_viewer.js';
	import { paidPeriods } from '../payroll/paid_period.svelte.js';

	let {
		ctx,
		entityId,
		employmentId: initialEmployment,
		entry = null,
		catalogCode = null,
		person = false,
		locked = false
	}: {
		ctx: PageContext;
		entityId: Id<'entity'>;
		employmentId?: Id<'employment'> | null;
		/** A filed entry: its half-days change in place. One a run paid may go too: the next run carries the difference. */
		entry?: Id<'leave_catalog_entry'> | null;
		catalogCode?: string | null;
		/** Names the person the entry is for: the HR controller's view; self-service is already theirs. */
		person?: boolean;
		/** Shows a filed entry without changing it: self-service. */
		locked?: boolean;
	} = $props();

	const form = use_form();
	if (form === undefined) throw new Error('Leave days need their record form.');
	const fixedEmployment = initialEmployment != null;
	const showPerson = $derived(!fixedEmployment || person);
	// a filed entry keeps its leave type
	const editable = $derived(!locked && form.mode !== 'view');
	const paid = paidPeriods(ctx);
	const clock = ctx.clock('day');
	const today = $derived(clock.today);
	/** The first day of last year: a person who left before it is not offered. */
	const recent = $derived(`${Number(clock.today.slice(0, 4)) - 1}-01-01`);
	const chosen = $derived(form.id<'employment'>('employment_id'));
	const catalog = $derived(
		typeof form.get('catalog_code') === 'string' ? String(form.get('catalog_code')) : null
	);
	// the filed entry's half-days
	const captures = $derived(
		entry == null
			? null
			: ctx.query({
					leave_catalog_entry: {
						where: { id: { eq: entry } },
						fields: ['catalog_code'],
						limit: 1,
						leave_catalog_entry_day: {
							fields: ['id', 'revision', 'incurred_on', 'part', 'payroll_run_id'],
							order_by: { incurred_on: 'asc' },
							limit: 10000
						}
					}
				})
	);
	const capturedDays = $derived(
		captures?.current?.leave_catalog_entry.rows[0]?.leave_catalog_entry_day ?? []
	);
	let pickedMonth = $state<string | null>(null);
	const at = $derived(
		DateTime.startOf(
			DateTime.makeUnsafe(pickedMonth ?? String(capturedDays[0]?.incurred_on ?? clock.today)),
			'month'
		)
	);
	const sealed = $derived(
		new Set(
			capturedDays
				.filter((row) => row.payroll_run_id != null)
				.map((row) => `${String(row.incurred_on)}:${row.part}`)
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

	// the chosen stint, with what its leave is judged by
	const chosenStint = $derived(
		chosen === null
			? null
			: ctx.query({
					employment: {
						where: { id: { eq: chosen }, entity_id: { eq: entityId } },
						fields: [
							'employee_number',
							'employee_id',
							'entity_id',
							'effective_range',
							'service_started_on',
							'events'
						],
						limit: 1,
						employee_id: {
							fields: ['name', 'cumulative_service'],
							dependants: { fields: ['relation', 'born_on'], limit: 1000 }
						},
						entity_id: { fields: ['settings_code'] },
						terms: {
							fields: [
								'employment_id',
								'effective_from',
								'normal_hours_per_day',
								'normal_days_per_week',
								'pay_group_id',
								'shift_pattern_id',
								'clears'
							],
							limit: 10000
						}
					}
				})
	);
	const contract = $derived(chosenStint?.current?.employment.rows[0] ?? null);
	// leave is taken under the law in force today, of the stint's company
	const code = $derived(contract?.entity_id?.settings_code);
	const laws = pageLaws(ctx, () => (code === undefined ? [] : [code]));
	const law = $derived(laws.on(code, String(today)));
	// everything of the person the write's checks read: their stints with dated rows, balance, leave and what it posted
	const stints = $derived.by(() => {
		const who = contract?.employee_id?.id;
		if (who == null) return null;
		const theirs = { employment_id: { is: { employee_id: { eq: who } } } };
		return ctx.query({
			employment: {
				where: { employee_id: { eq: who } },
				fields: [...STINT_FIELDS],
				limit: 1000,
				entity_id: { fields: ['settings_code'] }
			},
			contract_terms: {
				where: theirs,
				fields: ['id', 'employment_id', 'effective_from', 'clears', 'signed_on', ...TERM_FIELDS],
				limit: 10000
			},
			statutory_parameters: {
				where: theirs,
				fields: ['id', 'employment_id', 'effective_from', 'clears', ...PARAMETER_FIELDS],
				limit: 10000
			},
			employee_profile: { where: { id: { eq: who } }, fields: [...PROFILE_FIELDS], limit: 1 },
			dependant: { where: { employee_id: { eq: who } }, limit: 1000 },
			employee_balance: {
				where: { employee_id: { eq: who } },
				fields: ['employee_id', 'account', 'revision'],
				limit: 1
			},
			leave_catalog_entry: {
				where: theirs,
				limit: 10000,
				leave_catalog_entry_day: {
					fields: ['leave_entry_id', 'incurred_on', 'part', 'payroll_run_id'],
					limit: 10000
				}
			}
		});
	});
	// what their leave posted, on their one balance
	const posted = $derived.by(() => {
		const balance = stints?.current?.employee_balance.rows[0]?.id;
		return balance === undefined
			? null
			: ctx.query({
					ledger_entry: {
						where: { balance_id: { eq: balance }, source: { like: 'leave_catalog_entry:%' } },
						fields: [
							'balance_id',
							'source',
							'operation',
							'account',
							'code',
							'period',
							'measure',
							'amount',
							'unit',
							'effective_on'
						],
						limit: 10000
					}
				});
	});
	const leaveAccount = $derived(
		accountsOf(stints?.current?.employee_balance.rows[0]?.account ?? {})
	);
	const subject = $derived.by(() => {
		if (contract === null || law === undefined) return null;
		const { chain, lineage } = chainOf((stints?.current?.employment.rows ?? []).map(jsonObject));
		const own = chain.find((row) => row.id === contract.id);
		return own === undefined
			? null
			: {
					scope: law.code,
					started: startsOf(own, chain, lineage, contract.employee_id?.cumulative_service === true)
						.service_started_on,
					events: eventsOf(
						jsonObject({
							events: contract.events ?? [],
							family: contract.employee_id?.dependants ?? []
						})
					)
				};
	});
	const recordDays = $derived(entry == null ? 0 : capturedDays.length / 2);
	const availableFor = (row: JsonObject) => {
		const lookup = jsonObject(row.lookup ?? {});
		if (unlimited(lookup)) return Infinity;
		const target = Array.isArray(lookup.accounts) ? lookup.accounts.find(isJsonObject) : undefined;
		const code = typeof target?.code === 'string' ? target.code : String(row.code);
		const counted = jsonObject(catalogRows.find((item) => item.code === code)?.lookup ?? lookup);
		const left =
			subject === null ? 0 : leftOn(leaveAccount, 'leave', code, counted, subject, String(today));
		// a row that counts in hours offers them as days of the agreed normal day
		const agreed = inForce((contract?.terms ?? []).map(jsonObject).map(termsChange), String(today))
			.state.normal_hours_per_day;
		const dayHours = counted.unit === 'HOUR' && typeof agreed === 'number' ? agreed : 0;
		return (
			(dayHours > 0 ? left / dayHours : left) +
			(entry != null && catalogCode === row.code ? recordDays : 0)
		);
	};
	const isNoCap = (row: JsonObject) => unlimited(jsonObject(row.lookup ?? {}));
	const catalogRows = $derived.by(() => {
		const rows = (law?.rows.leave_catalog ?? []).toSorted((one, other) =>
			String(one.code).localeCompare(String(other.code))
		);
		if (catalogCode == null || rows.some((row) => row.code === catalogCode)) return rows;
		// a filed entry keeps its own leave type, even one the law has since dropped: its row on the entry's first day
		const first = capturedDays[0]?.incurred_on;
		const own =
			first == null
				? undefined
				: laws.on(code, String(first))?.rows.leave_catalog.find((row) => row.code === catalogCode);
		return own === undefined ? rows : [...rows, own];
	});
	const catalogOptions = $derived(
		catalogRows
			.filter((row) => availableFor(row) > 0)
			.map((row) => ({
				value: String(row.code),
				label: enum_text(String(row.code)),
				...(typeof row.description === 'string' ? { description: row.description } : {}),
				...(isNoCap(row)
					? {}
					: { suffix: ctx.t('component.days_left', { count: availableFor(row) }) })
			}))
	);
	const monthStart = $derived(DateTime.formatIsoDateUtc(at));
	const monthEnd = $derived(DateTime.formatIsoDateUtc(DateTime.endOf(at, 'month')));
	const dates = $derived(
		Array.from({ length: DateTime.toPartsUtc(DateTime.endOf(at, 'month')).day }, (_, day) =>
			DateTime.formatIsoDateUtc(DateTime.add(at, { days: day }))
		)
	);
	// the holidays of the days judged: the month shown and every day chosen
	const holidayFrom = $derived(
		[monthStart, ...sessions.map((row) => row.date)].reduce((a, b) => (a < b ? a : b))
	);
	const holidayTo = $derived(
		[monthEnd, ...sessions.map((row) => row.date)].reduce((a, b) => (a > b ? a : b))
	);
	const holidayRows = $derived(
		ctx.query({
			holiday: {
				where: {
					entity_id: { eq: entityId },
					published_at: { is_null: false },
					date: { gte: PlainDate.unsafe(holidayFrom), lte: PlainDate.unsafe(holidayTo) }
				},
				fields: ['date', 'name', 'published_at', 'employee_id', 'replaces', 'given_to'],
				limit: 10000
			}
		})
	);
	const planRows = $derived(
		ctx.query({
			pay_group: {
				where: { entity_id: { eq: entityId } },
				fields: ['payment_schedule'],
				limit: 1000
			},
			shift_pattern: {
				where: { entity_id: { eq: entityId } },
				fields: ['pattern', 'effective_range'],
				limit: 10000
			},
			shift_definition: {
				where: { entity_id: { eq: entityId } },
				fields: ['variant'],
				limit: 10000
			}
		})
	);
	// the employer a leave row's rule reads, for a leave year judged by its rule: only HR reads it, so an employee's
	// balance is judged by the write alone
	const employer = $derived(
		isHr(ctx)
			? ctx.query({
					entity: { where: { id: { eq: entityId } }, fields: ['id', 'settings_code'], limit: 1 },
					entity_change: { where: { entity_id: { eq: entityId } }, limit: 10000 }
				})
			: null
	);
	// the person's roster a month either side of the one shown, as the server reads it
	const rostered = $derived(
		chosen === null
			? null
			: ctx.query({
					roster_entry: {
						where: {
							employment_id: { eq: chosen },
							work_date: {
								gte: PlainDate.unsafe(DateTime.formatIsoDateUtc(DateTime.add(at, { months: -1 }))),
								lte: PlainDate.unsafe(
									DateTime.formatIsoDateUtc(
										DateTime.add(DateTime.endOf(at, 'month'), { months: 1 })
									)
								)
							}
						},
						fields: ['employment_id', 'work_date', 'shift_definition_id'],
						limit: 10000
					}
				})
	);
	// why no leave falls on a day: the check the server refuses with, on the rows it reads
	const own = $derived(
		contract === null || planRows.current === undefined || holidayRows.current === undefined
			? null
			: leaveDaysOf(
					{ stint: jsonObject(contract), terms: (contract.terms ?? []).map(jsonObject) },
					{
						holiday: holidayRows.current.holiday.rows.map(jsonObject),
						pay_group: planRows.current.pay_group.rows.map(jsonObject),
						shift_pattern: planRows.current.shift_pattern.rows.map(jsonObject),
						shift_definition: planRows.current.shift_definition.rows.map(jsonObject),
						roster_entry: (rostered?.current?.roster_entry.rows ?? []).map(jsonObject)
					}
				)
	);
	const off = (date: string) => (own === null ? undefined : leaveOffDay(date, own));
	const holidayByDate = $derived(
		new Map((holidayRows.current?.holiday.rows ?? []).map((row) => [String(row.date), row.name]))
	);
	// what the write's checks read, from this page's rows: the same functions judge here and there
	const known = $derived.by(() => {
		const found = stints?.current;
		// no balance row, nothing posted; one whose rows are still loading is not known yet
		if (found === undefined || planRows.current === undefined || holidayRows.current === undefined)
			return null;
		if (posted !== null && posted.current === undefined) return null;
		if (employer !== null && employer.current === undefined) return null;
		const rows = (list: readonly object[]) => list.map(jsonObject);
		return knownOf(
			{
				employment: rows(found.employment.rows),
				contract_terms: rows(found.contract_terms.rows),
				statutory_parameters: rows(found.statutory_parameters.rows),
				employee_profile: rows(found.employee_profile.rows),
				dependant: rows(found.dependant.rows),
				employee_balance: rows(found.employee_balance.rows),
				ledger_entry: rows(posted?.current?.ledger_entry.rows ?? []),
				holiday: rows(holidayRows.current.holiday.rows),
				pay_group: rows(planRows.current.pay_group.rows),
				shift_pattern: rows(planRows.current.shift_pattern.rows),
				shift_definition: rows(planRows.current.shift_definition.rows),
				roster_entry: rows(rostered?.current?.roster_entry.rows ?? []),
				entity: rows(employer?.current?.entity.rows ?? []),
				entity_change: rows(employer?.current?.entity_change.rows ?? [])
			},
			rows(found.leave_catalog_entry.rows),
			found.leave_catalog_entry.rows.flatMap((row) => rows(row.leave_catalog_entry_day ?? [])),
			laws.on
		);
	});
	// the filed entry as stored: what this change replaces
	const replaced = $derived((known?.entries ?? []).filter((row) => row.id === entry));
	const who = $derived(String(contract?.employee_id?.id));
	const taken = $derived(known === null ? new Set<string>() : leaveTaken(known, replaced));
	const occupied = (date: string, part: 'AM' | 'PM') => taken.has(`${who}/${date}/${part}`);
	// why the days chosen may not be saved, in the write's own words
	const problem = $derived.by(() => {
		if (known === null || chosen === null || catalog === null || sessions.length === 0)
			return undefined;
		const stored = replaced[0];
		const filed = new Set(capturedDays.map((row) => `${String(row.incurred_on)}:${row.part}`));
		const proposed = (days: typeof sessions) =>
			jsonObject({
				...(stored ?? { entity_id: entityId, employment_id: chosen }),
				catalog_code: catalog,
				days
			});
		// only the days this change adds answer for the day they fall on: a day already filed stands
		return (
			leaveOff(known, [
				proposed(sessions.filter((row) => !filed.has(`${row.date}:${row.part}`)))
			]) ??
			(employer === null
				? undefined
				: leaveShort(known, [proposed(sessions)], String(today), replaced))
		);
	});
	// an entry's days may run across the person's stints: any of them answers for its dates
	const stintOn = (date: string) =>
		(stints?.current?.employment.rows ?? []).find(
			({ effective_range: range }) =>
				String(range.from) <= date && (range.to == null || date <= String(range.to))
		);
	const chosenCatalog = $derived(catalogRows.find((row) => row.code === catalog) ?? null);
	// a row counted in calendar days takes every day; any other falls only on a day the person works
	const calendar = $derived(jsonObject(chosenCatalog?.lookup ?? {}).unit === 'CALENDAR_DAY');
	const blocked = (date: string) =>
		stintOn(date) === undefined || (!calendar && off(date) !== undefined);
	// a half-day a payroll run paid: it may still be removed, and the next run carries the difference
	const isSealed = (date: string, part: 'AM' | 'PM') => sealed.has(`${date}:${part}`);
	const selected = (date: string, part: 'AM' | 'PM') =>
		sessions.some((row) => row.date === date && row.part === part);
	const availableDays = $derived(chosenCatalog === null ? 0 : availableFor(chosenCatalog));
	const selectedDays = $derived(sessions.length / 2);
	onDestroy(
		form.add_validation(() => {
			if (!editable) return [];
			const message =
				problem ?? (sessions.length === 0 ? ctx.t('errors.leave_entry_needs_day') : undefined);
			return message === undefined ? [] : [{ field: 'leave_catalog_entry_day', message }];
		})
	);
	onDestroy(
		form.confirm_submit(() => {
			// a half-day a run paid that goes, or any half-day dated in a paid period, is a correction: the save asks first
			const existing = capturedDays;
			const kept = new Set(sessions.map((session) => `${session.date}:${session.part}`));
			const removed = existing.filter(
				(row) => row.payroll_run_id != null && !kept.has(`${String(row.incurred_on)}:${row.part}`)
			);
			const added = sessions.filter(
				(session) =>
					!existing.some(
						(row) => String(row.incurred_on) === session.date && row.part === session.part
					)
			);
			const question = paid.question(
				[
					...removed.map((row) => String(row.incurred_on)),
					...added.map((session) => session.date)
				].map((day) => ({ day, entity: stintOn(day)?.entity_id })),
				removed.length > 0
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
	const slotGroup = create_toggle_group({
		items: () => dates.flatMap((date) => PARTS.map((part) => slotKey(date, part))),
		mode: 'multiple',
		value: () => sessions.map((row) => slotKey(row.date, row.part)),
		disabled: (key) => {
			const split = key.lastIndexOf(':');
			const date = key.slice(0, split);
			const part = key.slice(split + 1);
			if (part !== 'AM' && part !== 'PM') return true;
			return !editable || catalog === null || blocked(date) || occupied(date, part);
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
						entity_id: { eq: entityId },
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
	<Surface tone="card" padding="none" radius="control" class="overflow-hidden">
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
				{@const holiday = off(date) === 'HOLIDAY' ? holidayByDate.get(date) : undefined}
				<div
					class="flex min-h-24 flex-col border-b border-r p-1 text-xs last:border-r-0"
					style:grid-column-start={index === 0
						? DateTime.toPartsUtc(DateTime.makeUnsafe(date)).weekDay + 1
						: undefined}
					class:bg-muted={off(date) !== undefined}
					class:opacity-40={blocked(date)}
					title={holiday}
				>
					<span class="block text-micro tabular-nums text-muted-foreground">
						{Number(date.slice(8))}
					</span>
					<div class="mt-1 flex flex-1 flex-col gap-0.5">
						{#each PARTS as part (part)}
							{@const key = slotKey(date, part)}
							<button
								{...slotGroup.item_attrs(key)}
								{@attach slotGroup.item(key)}
								aria-label={ctx.t('component.slot_aria', { date, part: partLabel(part) })}
								class="min-h-9 w-full min-w-0 flex-1 rounded-md border px-0.5 py-1 text-micro transition-colors disabled:cursor-not-allowed disabled:opacity-30 {selected(
									date,
									part
								)
									? 'border-foreground bg-foreground font-medium text-background'
									: 'border-border text-muted-foreground hover:border-foreground hover:bg-muted'}"
								title={entry != null && isSealed(date, part)
									? ctx.t('component.half_day_paid')
									: undefined}
							>
								{partLabel(part)}
							</button>
						{/each}
					</div>
				</div>
			{/each}
		</div>
	</Surface>

	<Cluster justify="between">
		<span
			class={problem === undefined ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}
		>
			{(editable ? problem : undefined) ??
				(editable && Number.isFinite(availableDays)
					? ctx.t('component.days_selected', { count: selectedDays, available: availableDays })
					: ctx.t('component.days_counted', { count: selectedDays }))}
		</span>
	</Cluster>
	<Field {ctx} name="evidence_file" />
</Stack>
