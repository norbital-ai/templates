<script lang="ts">
	// When the order form folds a product away and when it marks one as new: two picks, and one line saying what they
	// would do to today's products. A rule written by hand (Norbius writes one when asked) stays as "Own rule".
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, Field, Form, type FieldEditor, type FormState } from '@norbital-ai/ui';
	import { Result } from 'effect';
	import {
		DEFAULT_HIDDEN_WHEN,
		DEFAULT_NEW_WHEN,
		listedProducts
	} from '../../service/product_rules/+service.js';
	import { productList, productListReads, productMarks } from '../../service/product_rules/io.js';
	import ListState from '../../lib/ui/list-state.svelte';
	import SettingRow from '../../lib/ui/setting-row.svelte';

	let { ctx }: { ctx: PageContext<'configuration'> } = $props();
	const day = ctx.clock('day');
	const settings = ctx.query.commercial_settings({
		name: 'default',
		where: { code: { eq: 'default' } },
		limit: 1
	});
	const rules = $derived(settings.current?.rows[0]);
	const listCtx = $derived(ctx.with({ query: { order_lines: 'default', products: 'listed' } }));
	const list = $derived(listCtx !== null ? productListReads(listCtx) : null);
	const answer = $derived(list !== null ? productList(list) : null);
	const failure = $derived(
		list !== null ? Object.values(list).find((read) => read.error)?.error : undefined
	);
	const products = $derived(answer ? listedProducts(answer, day.today) : null);

	const RULES = ['product_hidden_when', 'product_new_when'] as const;
	const unordered = (months: number) =>
		`months_since_last_order >= ${months} && months_since_added >= ${months}`;
	/** The rules most workspaces want, so that few people ever write one. */
	const CHOICES = {
		product_hidden_when: [
			{ months: null, rule: 'false' },
			{ months: 6, rule: unordered(6) },
			{ months: 12, rule: DEFAULT_HIDDEN_WHEN },
			{ months: 24, rule: unordered(24) }
		],
		product_new_when: [
			{ months: null, rule: 'false' },
			{ months: 1, rule: DEFAULT_NEW_WHEN },
			{ months: 3, rule: 'months_since_added < 3' }
		]
	} as const;
	const span = new Intl.NumberFormat(ctx.locale, {
		style: 'unit',
		unit: 'month',
		unitDisplay: 'long'
	});
	const text = (value: unknown) => (typeof value === 'string' ? value : '');
	const choices = (name: (typeof RULES)[number], typed: string) => [
		...CHOICES[name].map(({ months, rule }) => ({
			value: rule,
			label:
				months === null
					? ctx.t('settings.product_rules.never')
					: ctx.t(
							name === 'product_hidden_when'
								? 'settings.product_rules.unordered'
								: 'settings.product_rules.came',
							{ span: span.format(months) }
						)
		})),
		...(CHOICES[name].some(({ rule }) => rule === typed)
			? []
			: [{ value: typed, label: ctx.t('settings.product_rules.own') }])
	];
	/** What the rules as typed would do to today's products, or why one cannot be read. */
	const outcome = (form: FormState) => {
		if (listCtx === null) return '';
		// whoever sets the rules without reading orders is told so here, and can still set them
		if (failure) return failure.message;
		if (!products) return ctx.t('component.reports_loading');
		const marks = productMarks(products, {
			hidden_when: text(form.get('product_hidden_when')),
			new_when: text(form.get('product_new_when'))
		});
		if (Result.isFailure(marks))
			return ctx.t('settings.product_rules.fault', { fault: marks.failure });
		const count = (mark: 'hidden' | 'new') =>
			[...marks.success.values()].filter((of) => of === mark).length;
		return ctx.t('settings.product_rules.preview', {
			total: String(products.length),
			shown: String(products.length - count('hidden')),
			hidden: String(count('hidden')),
			fresh: String(count('new'))
		});
	};
</script>

{#snippet rule(field: FieldEditor)}
	{@const name = RULES.find((one) => one === field.name)}
	{@const typed = text(field.value)}
	{#if name}
		<Combobox
			id={field.id}
			searchable={false}
			disabled={field.disabled}
			options={choices(name, typed)}
			value={typed}
			on_change={(next) => {
				if (next !== null) field.on_change(next);
			}}
		/>
	{/if}
{/snippet}

{#if rules}
	<Form {ctx} of="commercial_settings" mode="update" id={rules.id} record={rules}>
		{#snippet children(form)}
			<div class="@container pt-2">
				<div class="divide-y divide-border/60">
					{#each RULES as name (name)}
						{@const title = ctx.t(`models.commercial_settings.fields.${name}`)}
						<SettingRow {title} hint={ctx.t(`models.commercial_settings.help.${name}`)}>
							<Field {ctx} {name} label={title} dense editor={rule} />
						</SettingRow>
					{/each}
				</div>
				<!-- always one line, whatever it says: the rows above never move -->
				<p class="truncate pt-3 text-meta" role="status">{outcome(form)}</p>
			</div>
		{/snippet}
	</Form>
{:else}
	<ListState
		{ctx}
		failure={settings.error?.message ?? null}
		loading={settings.loading}
		title={ctx.t('dashboard.unavailable')}
	/>
{/if}
