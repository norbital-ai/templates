import { Schema } from 'effect';
import { id_of } from '@norbital-ai/fuselage';
import { isJsonObject, type Json } from '../../../../service/foundation/+service.js';
import { BoxItem } from './tax_return.js';

export const TaxJsonObject = Schema.Record(Schema.String, Schema.Json);

/**
 * A person on a company's tax form, as they stood on the last day of the year they worked: what the forms print of
 * them and nothing else of the person (`personIn`). A filing task stores them so.
 */
export const TaxPerson = Schema.Struct({
	id: Schema.String,
	origin: id_of('entity'),
	number: Schema.String,
	name: Schema.String,
	/** The first and last day of service, where the year holds it. */
	joined: Schema.NullOr(Schema.String),
	left: Schema.NullOr(Schema.String),
	/** The stint on that day, as every formula reads one (`employmentOn`). */
	employment: TaxJsonObject,
	profile: TaxJsonObject,
	dependants: Schema.Array(TaxJsonObject),
	items: Schema.Array(BoxItem)
});
export type TaxPerson = typeof TaxPerson.Type;

/** A company's year for its tax forms: what each person was paid, box by box, and how they and the company stood at its end. */
export const TaxYear = Schema.Struct({
	year: Schema.String,
	company: Schema.Struct({
		name: Schema.String,
		address: Schema.String,
		/** What the law asks of the company itself, as at the end of the year. */
		parameters: TaxJsonObject
	}),
	people: Schema.Array(TaxPerson),
	/** Whether the year's last regular run is closed, and how many payslips count in the year. */
	closing: Schema.Boolean,
	slips: Schema.Number
});
export type TaxYear = typeof TaxYear.Type;
export type TaxCompany = TaxYear['company'];

export const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** The value at a path of a fact, or nothing. */
export const at = (fact: Json | undefined, ...path: readonly string[]): Json | undefined =>
	path.reduce<Json | undefined>(
		(value, key) => (isJsonObject(value) ? value[key] : undefined),
		fact
	);

/** Whose pay is taxed as a fee, off the yearly form of wages. Singapore's takes a board member's fees. */
const FEES: Readonly<Record<string, readonly string[]>> = {
	SG: ['CONSULTANT'],
	ID: ['INTERN', 'APPRENTICE', 'CONSULTANT', 'PAYEE']
};
export const paysFee = (country: string, engagement: string) =>
	(FEES[country] ?? ['CONSULTANT', 'PAYEE']).includes(engagement);
