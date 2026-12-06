<script lang="ts">
	/**
	 * HR's manual adjustment of a person's balance: signed days on a leave row's entitlement (hours on a row that counts
	 * in hours), or money on a claim row's limit, of the law in force on the date. One immutable ledger row; the ledger
	 * works out its window.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import {
		Button,
		Combobox,
		Editor,
		Sheet,
		Textarea,
		notify_outcome,
		toast
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import { isJsonObject, type JsonObject } from '../../foundation.js';
	import { pageLaws } from '../law.svelte.js';

	let {
		ctx,
		employeeId,
		balanceId,
		onclose
	}: {
		ctx: PageContext;
		employeeId: Id<'employee_profile'>;
		balanceId: Id<'employee_balance'>;
		onclose: () => void;
	} = $props();
	const t = ctx.t;
	const clock = ctx.clock('day');
	let date = $state<PlainDate>(clock.today);
	let chosen = $state<string | null>(null);
	let amount = $state<number | null>(null);
	let note = $state('');
	let saving = $state(false);
	const stints = ctx.query({
		employment: {
			where: { employee_id: { eq: employeeId } },
			fields: ['effective_range', 'entity_id'],
			limit: 1000,
			entity_id: { fields: ['settings_code'] }
		}
	});
	const laws = pageLaws(ctx, () => [
		...new Set(
			(stints.current?.employment.rows ?? []).flatMap((row) => row.entity_id?.settings_code ?? [])
		)
	]);
	/** The law of the stint covering the date: its rows are the ones a balance can be adjusted on. */
	const law = $derived.by(() => {
		const day = String(date);
		const stint = (stints.current?.employment.rows ?? []).find(
			(row) =>
				String(row.effective_range.from) <= day &&
				(row.effective_range.to == null || day <= String(row.effective_range.to))
		);
		return laws.on(stint?.entity_id?.settings_code, day);
	});
	const optionsOf = (family: 'leave' | 'claim', group: string) =>
		(law?.rows[`${family}_catalog`] ?? [])
			.map((row) => ({
				value: `${family}:${String(row.code)}`,
				label: String(row.code),
				...(typeof row.description === 'string' ? { description: row.description } : {}),
				group
			}))
			.toSorted((one, other) => one.label.localeCompare(other.label));
	const options = $derived([
		...optionsOf('leave', t('balance.leave')),
		...optionsOf('claim', t('balance.claim'))
	]);
	const unitOf = (row: JsonObject | undefined) => {
		const lookup = row?.lookup;
		return isJsonObject(lookup) ? lookup.unit : undefined;
	};
	const account = $derived(chosen?.startsWith('claim:') ? 'claim' : 'leave');
	/** A leave row counts in days, or in hours where its lookup says so. */
	const unit = $derived(
		account === 'claim'
			? 'MONEY'
			: unitOf(law?.rows.leave_catalog.find((row) => `leave:${String(row.code)}` === chosen)) ===
				  'HOUR'
				? 'HOUR'
				: 'DAY'
	);
	const valid = $derived(
		chosen !== null &&
			options.some((option) => option.value === chosen) &&
			amount !== null &&
			amount !== 0 &&
			(unit !== 'DAY' || Number.isInteger(amount * 2)) &&
			note.trim() !== ''
	);
	function save() {
		if (!valid || chosen === null || amount === null) return;
		saving = true;
		fork(
			ctx
				.act({
					'ledger_entry.create': [
						{
							balance_id: balanceId,
							operation: amount < 0 ? 'DEDUCT' : 'ADD',
							account,
							code: chosen.slice(chosen.indexOf(':') + 1),
							measure: account === 'claim' ? 'limit' : 'entitled',
							amount: new Intl.NumberFormat('en', {
								useGrouping: false,
								maximumFractionDigits: 20
							}).format(Math.abs(amount)),
							unit,
							effective_on: date,
							note: note.trim()
						}
					]
				})
				.pipe(
					Effect.tap((outcome) =>
						Effect.sync(() => {
							notify_outcome(ctx, outcome);
							if (outcome.kind === 'committed') {
								toast.success(t('balance.adjusted'));
								onclose();
							}
						})
					),
					Effect.catch((error) =>
						Effect.sync(() =>
							toast.error(error instanceof Error ? error.message : t('component.error'))
						)
					),
					Effect.ensuring(Effect.sync(() => (saving = false)))
				)
		);
	}
</script>

<Sheet open title={t('balance.adjust')} on_open_change={(open) => !open && onclose()}>
	<Stack gap="md">
		<p class="text-muted-foreground text-sm">{t('balance.adjust_help')}</p>
		<label class="grid gap-1" for="balance-adjust-date">
			<span class="text-xs font-medium text-muted-foreground">{t('balance.date')}</span>
			<Editor
				{ctx}
				id="balance-adjust-date"
				name="effective_on"
				kind={{ kind: 'date' }}
				value={date}
				disabled={saving}
				on_change={(next) => next != null && (date = PlainDate.unsafe(String(next)))}
			/>
		</label>
		<label class="grid gap-1" for="balance-adjust-row">
			<span class="text-xs font-medium text-muted-foreground">{t('balance.row')}</span>
			<Combobox
				id="balance-adjust-row"
				{options}
				value={chosen}
				disabled={saving}
				status={stints.loading || laws.loading ? 'loading' : 'idle'}
				on_change={(next) => (chosen = next)}
			/>
		</label>
		<label class="grid gap-1" for="balance-adjust-amount">
			<span class="text-xs font-medium text-muted-foreground">
				{unit === 'MONEY'
					? t('balance.money')
					: unit === 'HOUR'
						? t('balance.hours')
						: t('balance.days')}
			</span>
			<Editor
				{ctx}
				id="balance-adjust-amount"
				name="amount"
				kind={{ kind: 'number' }}
				value={amount}
				disabled={saving}
				on_change={(next) => (amount = typeof next === 'number' ? next : null)}
			/>
		</label>
		<label class="grid gap-1" for="balance-adjust-note">
			<span class="text-xs font-medium text-muted-foreground">{t('balance.note')}</span>
			<Textarea id="balance-adjust-note" bind:value={note} disabled={saving} />
		</label>
		<Cluster gap="sm" justify="end">
			<Button variant="outline" disabled={saving} onclick={onclose}>{t('component.cancel')}</Button>
			<Button disabled={saving || !valid} onclick={save}>{t('balance.adjust')}</Button>
		</Cluster>
	</Stack>
</Sheet>
