<script lang="ts">
	import { Map, type MapPin, type Point, type UiContext } from '@norbital-ai/ui';
	import { Bound } from '@norbital-ai/ui/layout';

	/** A map of the points one record keeps. Until it has one, it opens on the zones the fleet works in. */
	let {
		ctx,
		key,
		line,
		pins,
		on_place
	}: {
		ctx: UiContext;
		key: string;
		line: readonly Point[];
		pins: readonly MapPin[];
		on_place?: ((point: Point) => void) | undefined;
	} = $props();
</script>

<Bound height="18rem">
	<Map
		{ctx}
		{key}
		of="geofences"
		at="center"
		label="name"
		where={pins.length > 0 ? { id: { in: [] } } : { active: { eq: true } }}
		plan={false}
		lasso={false}
		draggable={false}
		toolbar={false}
		on_open={() => {
			// a zone here only shows the way: opening it would leave the record being edited
		}}
		routes={line.length > 1 ? [{ id: key, points: [...line] }] : []}
		{pins}
		{...on_place === undefined ? {} : { on_place }}
	/>
</Bound>
