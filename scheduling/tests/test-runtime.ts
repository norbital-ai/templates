import { input_schema, type Id } from '@norbital-ai/fuselage';
import type { Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
/** A fixture must actually contain the row or selected value its assertion uses. */
export const present = <A>(value: A | null | undefined): A => {
	if (value === null || value === undefined) throw new Error('Missing expected fixture value');
	return value;
};
/** A declared fixture ID passes the same UUID boundary as a host record reference. */
export const fixtureId = <C extends string>(model: C, value: unknown) => {
	const schema = input_schema({ kind: 'ref', to: model });
	const decoded = Schema.decodeUnknownSync(schema)(value);
	return Schema.decodeUnknownSync(
		Schema.declare<Id<C>>((input): input is Id<C> => Schema.is(Schema.toType(schema))(input))
	)(decoded);
};

export const AppointmentPage = Schema.Struct({
	rows: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			revision: Schema.Int,
			status: Schema.String,
			attention: Schema.String,
			eta_minutes: Schema.NullOr(Schema.Number),
			shift_check: Schema.String,
			provider: Schema.NullOr(Schema.String),
			proposed_provider: Schema.NullOr(Schema.String),
			started_at: Schema.NullOr(Schema.String),
			completed_at: Schema.NullOr(Schema.String),
			late_cancellation: Schema.Boolean
		})
	)
});

/** An appointment as an administrator reads it now. */
export const appointmentRow = Effect.fnUntraced(function* (t: Kit, target: Id<'appointments'>) {
	const admin = yield* t.as(t.admin);
	const page = yield* Schema.decodeUnknownEffect(AppointmentPage)(
		yield* admin.query.appointments({ name: 'row', where: { id: { eq: target } }, limit: 1 })
	);
	return present(page.rows[0]);
});
