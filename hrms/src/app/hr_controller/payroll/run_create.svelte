<script lang="ts">
	/**
	 * A new payroll run for one pay group of the entity in scope. An on-cycle run names its group and cycle. An
	 * off-cycle run names who and what for: it pays the open ad hoc and claim entries those pick out, and no salary. It
	 * may also carry earlier periods that wait: the way someone no on-cycle run pays any more is paid what they are owed.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { ActInput, Id } from '@norbital-ai/fuselage';
	import {
		Button,
		Combobox,
		FieldControl,
		format,
		open_record,
		Sheet,
		Tabs,
		toast,
		use_act
	} from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import { DateTime } from 'effect';
	import { jsonObject } from '../../../lib/foundation.js';
	import {
		cycleOn,
		cycleStarted,
		cyclesIn
	} from '../../../data/model/payroll_run/service/pay_cycle.js';
	import { periodLabel } from '../../../lib/ui/format/period_label.js';
	import { pageLaws } from '../../../lib/ui/law.svelte.js';

	let {
		ctx,
		companyId,
		open = $bindable(false)
	}: { ctx: PageContext; companyId: Id<'entity'>; open?: boolean } = $props();

	const today = ctx.clock().today;
	const known = $derived(
		ctx.query({
			pay_group: {
				where: { entity_id: { eq: companyId } },
				fields: ['name', 'payment_schedule'],
				order_by: { name: 'asc' },
				limit: 100
			},
			entity: { where: { id: { eq: companyId } }, fields: ['settings_code'], limit: 1 }
		})
	);
	const code = $derived(known?.current?.entity.rows[0]?.settings_code);
	const laws = pageLaws(ctx, () => (code === undefined ? [] : [code]));
	// the ad hoc rows of the company's law today that an off-cycle run may pay, each with its description
	const offCycleCodes = $derived(
		new Map(
			(laws.on(code, String(today))?.rows.adhoc_catalog ?? []).flatMap(
				(row): [string, string | null][] =>
					row.off_cycle_eligible === true
						? [[String(row.code), typeof row.description === 'string' ? row.description : null]]
						: []
			)
		)
	);
	// the run is for one pay group: the company's only one is chosen for HR, several are a choice
	const groups = $derived(known?.current?.pay_group.rows ?? []);
	let chosen = $state<Id<'pay_group'> | null>(null);
	const group = $derived(
		groups.find((row) => row.id === chosen) ?? (groups.length === 1 ? groups[0] : undefined)
	);
	const groupOptions = $derived(groups.map((row) => ({ value: row.id, label: row.name })));
	const schedule = $derived(jsonObject(group?.payment_schedule ?? {}));
	// the group's latest on-cycle run
	const latestRun = $derived(
		group === undefined
			? null
			: ctx.query({
					payroll_run: {
						where: {
							entity_id: { eq: companyId },
							pay_group_id: { eq: group.id },
							kind: { eq: 'ON_CYCLE' }
						},
						fields: ['period'],
						order_by: { period: 'desc' },
						limit: 1
					}
				})
	);
	/** An earlier cycle would rewrite the year to date of runs already made; null until it is read. */
	const latest = $derived(
		latestRun?.current === undefined ? null : (latestRun.current.payroll_run.rows[0]?.period ?? '')
	);
	const cycles = $derived(
		latest === null
			? []
			: Array.from({ length: 13 }, (_, back) =>
					DateTime.formatIsoDateUtc(
						DateTime.subtract(DateTime.startOf(DateTime.makeUnsafe(today), 'month'), {
							months: back
						})
					).slice(0, 7)
				)
					.flatMap((month) => cyclesIn(schedule, month).toReversed())
					.filter((cycle) => cycleStarted(cycle, today) && cycle.key > latest)
					.map((cycle) => ({
						value: cycle.key,
						label: periodLabel(ctx, cycle.key),
						description: format(
							{ kind: 'period', of: 'date' },
							{ from: cycle.from, to: cycle.to },
							{
								locale: ctx.locale
							}
						)
					}))
	);
	let cycle = $state<string | null>(null);

	// the open ad hoc entries of the rows an off-cycle run may pay
	const listed = $derived(
		open && offCycleCodes.size > 0
			? ctx.query({
					adhoc_catalog_entry: {
						where: {
							entity_id: { eq: companyId },
							payroll_run_id: { is_null: true },
							catalog_code: { in: [...offCycleCodes.keys()] }
						},
						fields: ['catalog_code', 'employment_id', 'quantity', 'revision'],
						limit: 10000,
						employment_id: {
							fields: ['employee_number', 'employee_id', 'effective_range'],
							employee_id: { fields: ['name'] }
						}
					}
				})
			: null
	);
	const entries = $derived(
		(listed?.current?.adhoc_catalog_entry.rows ?? []).flatMap((row) =>
			row.employment_id != null
				? [
						{
							adhoc: [{ id: row.id, revision: row.revision }],
							who: String(row.employment_id.id),
							employed: row.employment_id.effective_range,
							person: `${row.employment_id.employee_id?.name ?? ''} (${row.employment_id.employee_number})`,
							what: row.catalog_code
						}
					]
				: []
		)
	);
	const unique = (values: readonly string[]) =>
		[...new Set(values)]
			.toSorted()
			.map((value) => ({ value, label: offCycleCodes.get(value) ?? value, description: value }));
	let who = $state<string[]>([]);
	let what = $state<string[]>([]);
	const people = $derived(
		[...new Map(entries.map((entry) => [entry.who, entry.person]))].map(([value, label]) => ({
			value,
			label
		}))
	);
	const items = $derived(
		unique(entries.filter((row) => who.includes(row.who)).map((row) => row.what))
	);
	const paying = $derived(
		entries.filter((row) => who.includes(row.who) && what.includes(row.what))
	);

	// paid periods corrected since and still waiting for a run: an off-cycle run carries the ones HR names
	const waitingRows = $derived(
		open && group !== undefined
			? ctx.query({
					pay_amendment: {
						where: { pay_group_id: { eq: group.id }, payroll_run_id: { is_null: true } },
						fields: ['period', 'revision'],
						order_by: { period: 'asc' },
						limit: 10000
					}
				})
			: null
	);
	const waiting = $derived(
		(waitingRows?.current?.pay_amendment.rows ?? []).map((row) => ({
			value: String(row.id),
			link: { id: row.id, revision: row.revision },
			label: row.$label ?? row.period
		}))
	);
	let carried = $state<string[]>([]);

	const creation = use_act(ctx);
	const saving = $derived(creation.pending);
	const create = (row: ActInput<'payroll_run.create'>[number]) =>
		creation.run(ctx.act({ 'payroll_run.create': [row] }), {
			then: (outcome) => {
				if (outcome.kind !== 'committed') return;
				open = false;
				const created = outcome.records.find((r) => r.model === 'payroll_run');
				if (created) open_record('payroll_run', created.id);
			}
		});
	const runOnCycle = () => {
		if (cycle !== null && group !== undefined)
			create({ entity_id: companyId, pay_group_id: group.id, period: cycle, kind: 'ON_CYCLE' });
	};
	const runOffCycle = () => {
		// a run pays the stints in its period: a leaver is paid on the period of their last day
		const day = [today, ...paying.flatMap((row) => row.employed.to ?? [])]
			.map(String)
			.toSorted()[0];
		if (day === undefined || (paying.length === 0 && carried.length === 0)) return;
		if (paying.some((row) => String(row.employed.from) > day)) {
			toast.error(ctx.t('app.payroll.separate_runs'));
			return;
		}
		if (group === undefined) return;
		const period = cycleOn(schedule, day)?.key;
		if (period === undefined) {
			toast.error(ctx.t('component.error'));
			return;
		}
		create({
			entity_id: companyId,
			pay_group_id: group.id,
			period,
			kind: 'OFF_CYCLE',
			// the run links what it pays and the amendment rows it carries, each at the revision read
			adhoc: paying.flatMap((row) => row.adhoc),
			amendments: waiting.flatMap((row) => (carried.includes(row.value) ? [row.link] : []))
		});
	};
</script>

{#snippet groupPicker(prefix: string)}
	{#if groups.length !== 1}
		{@const id = `${prefix}-pay-group`}
		<FieldControl {id} label={ctx.t('app.payroll.pay_group')}>
			<Combobox
				{id}
				class="w-full"
				options={groupOptions}
				value={group?.id ?? null}
				placeholder={ctx.t('app.payroll.pay_group')}
				on_change={(next) => {
					chosen = next;
					cycle = null;
				}}
			/>
		</FieldControl>
	{/if}
{/snippet}
{#snippet onCycle()}
	<Grid minimum="compact" gap="sm">
		{@render groupPicker('on-cycle')}
		{#if latest !== null && cycles.length === 0}
			<p role="status" class="col-span-full text-sm text-muted-foreground">
				{ctx.t('app.payroll.no_open_cycle')}
			</p>
		{:else}
			<FieldControl id="payroll-run-period" label={ctx.t('app.payroll.period')}>
				<Combobox
					id="payroll-run-period"
					class="w-full"
					options={cycles}
					value={cycle}
					placeholder={ctx.t('app.payroll.period')}
					on_change={(next) => (cycle = next)}
				/>
			</FieldControl>
			<Button
				class="col-span-full"
				disabled={saving || cycle === null || group === undefined}
				onclick={runOnCycle}
			>
				{ctx.t('app.payroll.create_run')}
			</Button>
		{/if}
	</Grid>
{/snippet}
{#snippet offCycleForm()}
	<Grid minimum="compact" gap="sm">
		{@render groupPicker('off-cycle')}
		{#if entries.length === 0 && waiting.length === 0}
			<p class="col-span-full text-meta">{ctx.t('app.payroll.no_adhoc_items')}</p>
		{:else}
			{#if waiting.length > 0}
				<FieldControl id="payroll-run-amended-carry" label={ctx.t('app.payroll.amended_carry')}>
					<Combobox
						id="payroll-run-amended-carry"
						multiple
						class="w-full"
						options={waiting}
						value={carried}
						placeholder={ctx.t('app.payroll.amended_carry')}
						on_change={(next) => (carried = [...next])}
					/>
				</FieldControl>
			{/if}
			<FieldControl id="payroll-run-adhoc-people" label={ctx.t('app.payroll.adhoc_people')}>
				<Combobox
					id="payroll-run-adhoc-people"
					multiple
					class="w-full"
					options={people}
					value={who}
					placeholder={ctx.t('app.payroll.adhoc_people')}
					on_change={(next) => (who = [...next])}
				/>
			</FieldControl>
			<FieldControl id="payroll-run-adhoc-items" label={ctx.t('app.payroll.adhoc_items')}>
				<Combobox
					id="payroll-run-adhoc-items"
					multiple
					class="w-full"
					options={items}
					value={what}
					placeholder={ctx.t('app.payroll.adhoc_items')}
					on_change={(next) => (what = [...next])}
				/>
			</FieldControl>
			<Button
				class="col-span-full"
				disabled={saving || (paying.length === 0 && carried.length === 0) || group === undefined}
				onclick={runOffCycle}
			>
				{ctx.t('app.payroll.create_run')}
			</Button>
		{/if}
	</Grid>
{/snippet}
<Sheet bind:open title={ctx.t('v2.create_run')}>
	<Tabs
		tabs={[
			{ name: 'on_cycle', title: ctx.t('v2.on_cycle'), body: onCycle },
			{ name: 'off_cycle', title: ctx.t('v2.off_cycle'), body: offCycleForm }
		]}
	/>
</Sheet>
