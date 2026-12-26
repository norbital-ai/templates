import * as Schema from 'effect/Schema';

export class ReviewPersistenceFailed extends Schema.TaggedError<ReviewPersistenceFailed>()(
	'ReviewPersistenceFailed',
	{ message: Schema.String }
) {}

export class ReviewDecisionInvalid extends Schema.TaggedError<ReviewDecisionInvalid>()(
	'ReviewDecisionInvalid',
	{ message: Schema.String }
) {}

export class ReviewRunFailed extends Schema.TaggedError<ReviewRunFailed>()('ReviewRunFailed', {
	message: Schema.String
}) {}
