// Thin Effect Schema decoding adapter for Apollo contact pages; pure normalization lives in `./+service.js`.
import { Option, Schema } from 'effect';
import type { Json } from '@norbital-ai/fuselage';
import { mapApolloContact } from './+service.js';

const ApolloContact = Schema.Struct({
	id: Schema.String,
	updated_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
	name: Schema.optionalKey(Schema.NullOr(Schema.String)),
	title: Schema.optionalKey(Schema.NullOr(Schema.String)),
	email: Schema.optionalKey(Schema.NullOr(Schema.String)),
	organization_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
	phone_numbers: Schema.optionalKey(
		Schema.NullOr(
			Schema.Array(
				Schema.Struct({ sanitized_number: Schema.optionalKey(Schema.NullOr(Schema.String)) })
			)
		)
	),
	organization: Schema.optionalKey(
		Schema.NullOr(
			Schema.Struct({
				name: Schema.optionalKey(Schema.NullOr(Schema.String)),
				website_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
				primary_domain: Schema.optionalKey(Schema.NullOr(Schema.String)),
				industry: Schema.optionalKey(Schema.NullOr(Schema.String))
			})
		)
	)
});

export const ApolloPage = Schema.Struct({
	contacts: Schema.Array(Schema.Json),
	pagination: Schema.optionalKey(Schema.Struct({ total_pages: Schema.optionalKey(Schema.Number) }))
});

export const apolloContactRows = (contacts: readonly Json[]) =>
	contacts.flatMap((raw) =>
		Option.match(Schema.decodeUnknownOption(ApolloContact)(raw), {
			onNone: () => [],
			onSome: (contact) => {
				const mapped = mapApolloContact(contact);
				return mapped === null ? [] : [mapped];
			}
		})
	);
