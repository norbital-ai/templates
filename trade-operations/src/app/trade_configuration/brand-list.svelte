<script lang="ts">
	// Kingdee's brands and who handles each: read here, given on each member's profile
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { Schema } from 'effect';

	let { ctx }: { ctx: PageContext<'configuration'> } = $props();
	const People = Schema.Array(
		Schema.Struct({
			profile: Schema.NullOr(
				Schema.Struct({ user_id: Schema.NullOr(Schema.Struct({ name: Schema.String })) })
			)
		})
	);
	const namesOf = (value: unknown) =>
		value === undefined
			? []
			: Schema.decodeUnknownSync(People)(value).flatMap(
					({ profile }) => profile?.user_id?.name ?? []
				);
</script>

{#snippet peopleCell({ value }: { value: unknown })}
	{@const names = namesOf(value)}
	{#if names.length}{names.join(', ')}{:else}<span class="text-muted-foreground">
			{ctx.t('settings.brands.nobody')}
		</span>{/if}
{/snippet}

<Table
	{ctx}
	of="brands"
	key="brands"
	order_by="name"
	where={{ active: { eq: true } }}
	include={{
		people: { fields: ['brand'] },
		'people.profile': { fields: ['user_id'] },
		'people.profile.user_id': { fields: ['name'] }
	}}
	toolbar={{ title: false, description: ctx.t('settings.brands.description'), new: false }}
	columns={[
		'name',
		'source_number',
		{ field: 'people', label: ctx.t('settings.brands.people'), width: 320, cell: peopleCell }
	]}
/>
