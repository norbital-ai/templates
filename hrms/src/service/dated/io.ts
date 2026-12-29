import { id_of, PlainDate } from '@norbital-ai/fuselage';
import { DateTime, Option, Schema } from 'effect';
import type { factWrites } from './+service.js';

export const JsonObject = Schema.Record(Schema.String, Schema.Json);
export type JsonObject = typeof JsonObject.Type;

export const Day = Schema.declare(
	(value): value is PlainDate => typeof value === 'string' && PlainDate.parse(value) !== undefined,
	{ expected: 'a date' }
);

/** The day an instant falls on in a zone. */
export const dayIn = (at: number, timeZone: string): PlainDate =>
	PlainDate.unsafe(DateTime.formatIsoDate(DateTime.makeZonedUnsafe(at, { timeZone })));

/** A field a write may leave out, or empty. */
export const mayHold = <S extends Schema.Top>(value: S) => Schema.optionalKey(Schema.NullOr(value));

/**
 * The rows of `factWrites` as the writes of the dated model `of` take them, each value read as the kind its field holds.
 * `unfinished`: a row does not read yet, such as a rate without its amount, and a form that holds one is not saved.
 */
export const factRows = <const Of extends Parameters<typeof id_of>[0], Created, Changed>(
	of: Of,
	created: Schema.ConstraintDecoder<Created>,
	changed: Schema.ConstraintDecoder<Changed>
) => {
	const whole = { onExcessProperty: 'error' } as const;
	const targetOf = Schema.decodeUnknownOption(
		Schema.Struct({ id: id_of(of), revision: Schema.Int })
	);
	const createdOf = Schema.decodeUnknownOption(created);
	const changedOf = Schema.decodeUnknownOption(changed);
	return (writes: Pick<ReturnType<typeof factWrites>, 'create' | 'update' | 'delete'>) => {
		const create = writes.create.map((row) => createdOf(row, whole));
		const update = writes.update.map(({ target, set }) =>
			Option.all({ target: targetOf(target), set: changedOf(set, whole) })
		);
		return {
			create: create.flatMap(Option.toArray),
			update: update.flatMap(Option.toArray),
			delete: writes.delete.flatMap(({ target }) =>
				Option.toArray(Option.map(targetOf(target), (stored) => ({ target: stored })))
			),
			unfinished: create.some(Option.isNone) || update.some(Option.isNone)
		};
	};
};
