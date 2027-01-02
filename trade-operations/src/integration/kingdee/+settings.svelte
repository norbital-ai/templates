<!-- What a Kingdee connection does, each thing a choice in plain words. The names to pick from are read from Kingdee itself,
so nobody types an internal ID; the account identity each feature is pinned to is filled in here and never shown. -->
<script lang="ts">
	import type { IntegrationSettingsProps } from '@norbital-ai/fuselage/page';
	import { Badge, Button, Combobox, FieldControl, format, Icon, Input } from '@norbital-ai/ui';
	import { Stack, Surface } from '@norbital-ai/ui/layout';
	import { Predicate, Result, Schema } from 'effect';
	import type { Snippet } from 'svelte';
	import SettingRow from '../../lib/ui/setting-row.svelte';
	import { CurrencyBindings, SettlementRules, kingdeeCreditPolicies } from './configuration.js';

	let { ctx, connection, value, on_change, disabled }: IntegrationSettingsProps = $props();

	const directoryRead = $derived(
		connection === null
			? null
			: ctx.query.kingdee_directories({
					name: 'default',
					where: { source: { eq: connection } },
					limit: 1
				})
	);
	const directoryRow = $derived(directoryRead?.current?.rows[0]);
	const kingdee = $derived(
		directoryRow === undefined
			? undefined
			: {
					account: { id: directoryRow.account_id, name: directoryRow.account_name },
					users: directoryRow.users,
					employees: directoryRow.employees,
					terms: directoryRow.terms,
					currencies: directoryRow.currencies
				}
	);
	const control = $derived(
		connection === null
			? null
			: ctx.query.credit_controls({
					name: 'row',
					where: { source: { eq: connection } },
					limit: 1
				})
	);
	const enforced = $derived(control?.current?.rows[0]);

	const READS = [
		'stockAvailabilityAccount',
		'stockLotCostAccount',
		'deliveryCostAccount',
		'purchaseAccount',
		'purchaseListingAccount',
		'invoiceAnalysisAccount'
	] as const;
	const PINS = [
		...READS,
		'receivablesAccount',
		'payablesAccount',
		'creditAccount',
		'writeAccount'
	] as const;
	type Pin = (typeof PINS)[number];
	const text = (field: string): string => {
		const held = value[field];
		return Predicate.isString(held) ? held.trim() : '';
	};
	const set = (next: typeof value) => on_change({ ...value, ...next });
	/** The account set every feature that is on was pinned to, and whether this login opens it. */
	const pinned = $derived([
		...new Set(PINS.flatMap((field) => (text(field) === '' ? [] : [text(field).toLowerCase()])))
	]);
	const account = $derived(kingdee?.account.id ?? pinned[0] ?? null);
	const elsewhere = $derived(
		kingdee !== undefined && pinned.some((identity) => identity !== kingdee.account.id)
	);
	const pin = (field: Pin, on: boolean) => set({ [field]: on ? account : null });
	const pinAll = () =>
		set(
			Object.fromEntries(PINS.flatMap((field) => (text(field) === '' ? [] : [[field, account]])))
		);

	const BALANCES = [
		{ field: 'receivablesAccount', left: 'receivablesExcludedContacts' },
		{ field: 'payablesAccount', left: 'payablesExcludedContacts' }
	] as const;
	const onOff = $derived([
		{ value: 'on', label: ctx.t('kingdee_settings.read') },
		{ value: 'off', label: ctx.t('kingdee_settings.off') }
	]);
	const named = (list: readonly { id: string; name: string }[] | undefined, held: string) => {
		const options = (list ?? []).map(({ id, name }) => ({ value: id, label: name }));
		return held === '' || options.some((option) => option.value === held)
			? options
			: [...options, { value: held, label: held }];
	};

	const currencies = $derived(
		Result.getOrElse(
			Schema.decodeUnknownResult(Schema.fromJsonString(CurrencyBindings))(
				text('currencyBindings') || '{}'
			),
			(): typeof CurrencyBindings.Type => ({})
		)
	);
	const base = $derived(text('baseCurrency') || 'CNY');
	/** Kingdee often numbers the yuan RMB; the workspace knows it by its ISO code. */
	const iso = (code: string) => (code.toUpperCase() === 'RMB' ? 'CNY' : code.toUpperCase());
	const currencyOptions = $derived.by(() => {
		const known = new Map(
			(kingdee?.currencies ?? [])
				.filter(({ code }) => /^[A-Z]{3}$/.test(iso(code)))
				.map(({ id, code, name }) => [iso(code), { id, name }])
		);
		for (const [code, { id }] of Object.entries(currencies))
			if (!known.has(code)) known.set(code, { id, name: code });
		return known;
	});
	const bind = (codes: readonly string[], from = base) => ({
		currencyBindings: JSON.stringify(
			Object.fromEntries(
				[...new Set([from, ...codes])].flatMap((code) => {
					const id = currencyOptions.get(code)?.id;
					return id === undefined ? [] : [[code, { id, base: code === from }]];
				})
			)
		)
	});

	const rules = $derived(
		Result.getOrElse(
			Schema.decodeUnknownResult(Schema.fromJsonString(SettlementRules))(
				text('settlementRules') || '{}'
			),
			(): typeof SettlementRules.Type => ({})
		)
	);
	const termName = (id: string) => kingdee?.terms.find((term) => term.id === id)?.name ?? id;
	const setRules = (next: typeof rules) => set({ settlementRules: JSON.stringify(next) });
	const when = (at: string) =>
		format({ kind: 'instant' }, at, {
			locale: ctx.locale,
			...(ctx.tz == null ? {} : { zone: ctx.tz })
		});
</script>

{#snippet row(title: string, hint: string, control: Snippet)}
	<SettingRow {title} {hint}>{@render control()}</SettingRow>
{/snippet}
{#snippet excluded(field: 'receivablesExcludedContacts' | 'payablesExcludedContacts')}
	<Input
		value={text(field)}
		{disabled}
		placeholder={ctx.t('kingdee_settings.excluded')}
		aria-label={ctx.t('kingdee_settings.excluded')}
		oninput={(event) => set({ [field]: event.currentTarget.value.trim() || null })}
	/>
{/snippet}

<div class="@container" data-kingdee-settings>
	<Stack gap="sm">
		<p class="truncate text-meta" role="status">
			{#if connection === null}
				{ctx.t('kingdee_settings.connect_first')}
			{:else if kingdee !== undefined}
				{ctx.t('kingdee_settings.opens', { name: kingdee.account.name })}
			{:else if directoryRead?.error !== undefined}
				{ctx.t('kingdee_settings.unread')}
			{:else}
				{ctx.t('kingdee_settings.reading')}
			{/if}
		</p>
		{#if elsewhere}
			<div
				role="alert"
				class="flex flex-wrap items-center gap-3 rounded-md bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-text"
			>
				<span class="min-w-0 flex-1">{ctx.t('kingdee_settings.elsewhere')}</span>
				<Button type="button" variant="outline" {disabled} onclick={pinAll}>
					{ctx.t('kingdee_settings.use_this')}
				</Button>
			</div>
		{/if}

		<Stack gap="lg">
			<section>
				<h4 class="text-overline">{ctx.t('kingdee_settings.incoming')}</h4>
				<div class="divide-y divide-border/60">
					{#each READS as field (field)}
						{#snippet reads()}
							<Combobox
								searchable={false}
								options={onOff}
								value={text(field) === '' ? 'off' : 'on'}
								disabled={disabled || account === null}
								aria-label={ctx.t(`kingdee_settings.${field}`)}
								on_change={(next) => pin(field, next === 'on')}
							/>
						{/snippet}
						{@render row(
							ctx.t(`kingdee_settings.${field}`),
							ctx.t(`kingdee_settings.${field}.hint`),
							reads
						)}
					{/each}
					{#each BALANCES as { field, left } (field)}
						{#snippet balances()}
							<Combobox
								searchable={false}
								options={onOff}
								value={text(field) === '' ? 'off' : 'on'}
								disabled={disabled || account === null}
								aria-label={ctx.t(`kingdee_settings.${field}`)}
								on_change={(next) => pin(field, next === 'on')}
							/>
							{#if text(field) !== ''}{@render excluded(left)}{/if}
						{/snippet}
						{@render row(
							ctx.t(`kingdee_settings.${field}`),
							ctx.t(`kingdee_settings.${field}.hint`),
							balances
						)}
					{/each}
					{#snippet credit()}
						<Combobox
							searchable={false}
							options={[
								...kingdeeCreditPolicies.map((policy) => ({
									value: policy,
									label: ctx.t(`kingdee_settings.credit.${policy}`)
								})),
								{ value: 'off', label: ctx.t('kingdee_settings.off') }
							]}
							value={text('creditAccount') === '' ? 'off' : text('creditPolicy') || 'off'}
							disabled={disabled || account === null}
							aria-label={ctx.t('kingdee_settings.credit')}
							on_change={(next) =>
								set(
									next === null || next === 'off'
										? { creditAccount: null, creditPolicy: null }
										: { creditAccount: account, creditPolicy: next }
								)}
						/>
						{#if text('creditAccount') !== '' && enforced}
							<p class="text-meta">
								<Badge
									inline
									variant={(enforced.enforcement === 'block' ||
										enforced.enforcement === 'password') &&
									enforced.control_scope !== 'none'
										? 'success'
										: 'warning'}
								>
									{ctx.t(`models.credit_controls.fields.enforcement.${enforced.enforcement}`)}
								</Badge>
								{ctx.t(`models.credit_controls.fields.control_scope.${enforced.control_scope}`)}
								· {ctx.t('kingdee_settings.credit_checked', { when: when(enforced.observed_at) })}
								{#if !enforced.customer_targeted && enforced.enforcement !== 'disabled'}
									· {ctx.t('component.credit_control_customer_unchecked')}
								{/if}
							</p>
						{/if}
					{/snippet}
					{@render row(
						ctx.t('kingdee_settings.credit'),
						ctx.t('kingdee_settings.credit.hint'),
						credit
					)}
				</div>
			</section>

			<section>
				<h4 class="text-overline">{ctx.t('kingdee_settings.outgoing')}</h4>
				<div class="divide-y divide-border/60">
					{#snippet orders()}
						<Combobox
							searchable={false}
							options={[
								{ value: 'on', label: ctx.t('kingdee_settings.orders.create') },
								{ value: 'off', label: ctx.t('kingdee_settings.orders.read') }
							]}
							value={text('writeAccount') === '' ? 'off' : 'on'}
							disabled={disabled || account === null}
							aria-label={ctx.t('kingdee_settings.orders')}
							on_change={(next) =>
								set(
									next === 'on'
										? { writeAccount: account, ...bind(Object.keys(currencies)) }
										: { writeAccount: null, directWriteCreditLimit: false }
								)}
						/>
					{/snippet}
					{@render row(
						ctx.t('kingdee_settings.orders'),
						ctx.t('kingdee_settings.orders.hint'),
						orders
					)}
					{#if text('writeAccount') !== ''}
						{#snippet biller()}
							<Combobox
								options={named(kingdee?.users, text('billerId'))}
								value={text('billerId') || null}
								placeholder={ctx.t('kingdee_settings.choose_person')}
								{disabled}
								aria-label={ctx.t('kingdee_settings.biller')}
								on_change={(next) => set({ billerId: next })}
							/>
						{/snippet}
						{@render row(
							ctx.t('kingdee_settings.biller'),
							ctx.t('kingdee_settings.biller.hint'),
							biller
						)}
						{#snippet approver()}
							<Combobox
								clearable
								options={named(kingdee?.users, text('approverId'))}
								value={text('approverId') || null}
								placeholder={ctx.t('kingdee_settings.same_person')}
								{disabled}
								aria-label={ctx.t('kingdee_settings.approver')}
								on_change={(next) => set({ approverId: next })}
							/>
						{/snippet}
						{@render row(
							ctx.t('kingdee_settings.approver'),
							ctx.t('kingdee_settings.approver.hint'),
							approver
						)}
						{#snippet money()}
							<Combobox
								multiple
								options={[...currencyOptions].map(([code, { name }]) => ({
									value: code,
									label: code,
									description: name
								}))}
								value={Object.keys(currencies)}
								{disabled}
								aria-label={ctx.t('kingdee_settings.currencies')}
								on_change={(next) => set(bind(next))}
							/>
						{/snippet}
						{@render row(
							ctx.t('kingdee_settings.currencies'),
							ctx.t('kingdee_settings.currencies.hint', { base }),
							money
						)}
						<details class="group/terms py-2.5">
							<summary
								class="flex cursor-pointer list-none items-center gap-3 rounded-sm outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
							>
								<span class="min-w-0 flex-1">
									<span class="block text-sm">
										{ctx.t('kingdee_settings.terms', { count: Object.keys(rules).length })}
									</span>
									<span class="block text-meta">{ctx.t('kingdee_settings.terms.hint')}</span>
								</span>
								<Icon
									name="lucide:chevron-down"
									class="size-4 shrink-0 text-muted-foreground transition-transform group-open/terms:rotate-180"
								/>
							</summary>
							<ul class="flex flex-col gap-2 pt-2">
								{#each Object.entries(rules) as [id, rule] (id)}
									<li>
										<Surface tone="subtle" padding="sm" radius="control">
											<div
												class="grid items-end gap-2 @xl:grid-cols-[minmax(0,1fr)_7rem_14rem_auto] @xl:items-center @xl:[&_label]:sr-only"
											>
												<div class="flex min-w-0 items-center justify-between gap-2 @xl:contents">
													<span class="min-w-0 flex-1 truncate text-sm font-medium @xl:font-normal">
														{termName(id)}
													</span>
													<div class="shrink-0 @xl:order-last">
														<Button
															type="button"
															variant="ghost"
															size="icon"
															{disabled}
															aria-label={ctx.t('kingdee_settings.terms.remove')}
															onclick={() =>
																setRules(
																	Object.fromEntries(
																		Object.entries(rules).filter(([key]) => key !== id)
																	)
																)}
														>
															<Icon name="lucide:x" class="size-4" />
														</Button>
													</div>
												</div>
												<FieldControl
													id={`kingdee-term-days-${id}`}
													label={ctx.t('kingdee_settings.terms.days')}
												>
													<Input
														id={`kingdee-term-days-${id}`}
														type="number"
														inputmode="numeric"
														autocomplete="off"
														enterkeyhint="next"
														min="0"
														max="3660"
														value={String(rule.creditDays)}
														{disabled}
														aria-label={ctx.t('kingdee_settings.terms.days')}
														onchange={(event) => {
															const creditDays = Math.min(
																3660,
																Math.max(0, Math.trunc(Number(event.currentTarget.value) || 0))
															);
															setRules({ ...rules, [id]: { ...rule, creditDays } });
														}}
													/>
												</FieldControl>
												<FieldControl
													id={`kingdee-term-from-${id}`}
													label={ctx.t('kingdee_settings.terms.from')}
												>
													<Combobox
														id={`kingdee-term-from-${id}`}
														searchable={false}
														options={[
															{ value: 'day', label: ctx.t('kingdee_settings.terms.from_day') },
															{ value: 'month', label: ctx.t('kingdee_settings.terms.from_month') }
														]}
														value={rule.fromMonthEnd ? 'month' : 'day'}
														{disabled}
														aria-label={ctx.t('kingdee_settings.terms.from')}
														on_change={(next) =>
															setRules({
																...rules,
																[id]: { ...rule, fromMonthEnd: next === 'month' }
															})}
													/>
												</FieldControl>
											</div>
										</Surface>
									</li>
								{/each}
								<li class="@xl:w-72">
									<Combobox
										options={(kingdee?.terms ?? [])
											.filter(({ id }) => !Object.hasOwn(rules, id))
											.map(({ id, name }) => ({ value: id, label: name }))}
										value={null}
										placeholder={ctx.t('kingdee_settings.terms.add')}
										disabled={disabled || kingdee === undefined}
										aria-label={ctx.t('kingdee_settings.terms.add')}
										on_change={(next) => {
											if (next !== null)
												setRules({ ...rules, [next]: { creditDays: 0, fromMonthEnd: false } });
										}}
									/>
								</li>
							</ul>
						</details>
						{#snippet limits()}
							<Combobox
								searchable={false}
								options={[
									{ value: 'on', label: ctx.t('kingdee_settings.limits.on') },
									{ value: 'off', label: ctx.t('kingdee_settings.limits.off') }
								]}
								value={value['directWriteCreditLimit'] === true ? 'on' : 'off'}
								{disabled}
								aria-label={ctx.t('kingdee_settings.limits')}
								on_change={(next) => set({ directWriteCreditLimit: next === 'on' })}
							/>
						{/snippet}
						{@render row(
							ctx.t('kingdee_settings.limits'),
							ctx.t('kingdee_settings.limits.hint'),
							limits
						)}
					{/if}
				</div>
			</section>

			<section>
				<h4 class="text-overline">{ctx.t('kingdee_settings.rest')}</h4>
				<div class="divide-y divide-border/60">
					{#snippet owner()}
						<Combobox
							clearable
							options={named(kingdee?.employees, text('defaultEmployeeId'))}
							value={text('defaultEmployeeId') || null}
							placeholder={ctx.t('kingdee_settings.owner.nobody')}
							{disabled}
							aria-label={ctx.t('kingdee_settings.owner')}
							on_change={(next) => set({ defaultEmployeeId: next })}
						/>
					{/snippet}
					{@render row(
						ctx.t('kingdee_settings.owner'),
						ctx.t('kingdee_settings.owner.hint'),
						owner
					)}
					{#snippet currency()}
						<Combobox
							options={[...new Set([base, ...currencyOptions.keys()])].map((code) => ({
								value: code,
								label: code,
								...(currencyOptions.has(code)
									? { description: currencyOptions.get(code)?.name ?? code }
									: {})
							}))}
							value={base}
							{disabled}
							aria-label={ctx.t('kingdee_settings.base')}
							on_change={(next) => {
								if (next !== null)
									set({ baseCurrency: next, ...bind(Object.keys(currencies), next) });
							}}
						/>
					{/snippet}
					{@render row(
						ctx.t('kingdee_settings.base'),
						ctx.t('kingdee_settings.base.hint'),
						currency
					)}
					{#snippet branch()}
						<Input
							value={text('branchNo')}
							maxlength={20}
							{disabled}
							aria-label={ctx.t('kingdee_settings.branch')}
							oninput={(event) => set({ branchNo: event.currentTarget.value })}
						/>
					{/snippet}
					{@render row(
						ctx.t('kingdee_settings.branch'),
						ctx.t('kingdee_settings.branch.hint'),
						branch
					)}
					{#snippet behind()}
						{@const minutes =
							typeof value['maxWindowMinutes'] === 'number' ? value['maxWindowMinutes'] : 15}
						<Combobox
							searchable={false}
							options={[...new Set([5, 15, 30, 60, 120, minutes])]
								.toSorted((a, b) => a - b)
								.map((count) => ({
									value: String(count),
									label: ctx.t('kingdee_settings.behind.minutes', { count })
								}))}
							value={String(minutes)}
							{disabled}
							aria-label={ctx.t('kingdee_settings.behind')}
							on_change={(next) => {
								if (next !== null) set({ maxWindowMinutes: Number(next) });
							}}
						/>
					{/snippet}
					{@render row(
						ctx.t('kingdee_settings.behind'),
						ctx.t('kingdee_settings.behind.hint'),
						behind
					)}
				</div>
			</section>
		</Stack>
	</Stack>
</div>
