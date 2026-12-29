// Pure zero-runtime-dep CRM message routing service.
export const ROUTING_THRESHOLDS = {
	sure: 0.85,
	likely: 0.6
} as const;

export const ROUTING_LIMITS = {
	messages: 50,
	contacts: 200,
	companies: 60,
	projects: 120,
	window: 30,
	decideConcurrency: 6,
	retryAfterMinutes: 5,
	contextWindowMinutes: 30,
	sure: ROUTING_THRESHOLDS.sure,
	likely: ROUTING_THRESHOLDS.likely
} as const;

export const ROUTE_TABLE = {
	classifierOff: {
		classification: 'ignored',
		classified_by: 'hard_filter',
		reason: 'Channel classifier is turned off for this connection.'
	},
	keptOut: {
		classification: 'ignored',
		classified_by: 'hard_filter',
		reason: 'The words of this connection’s filter keep the message out.'
	},
	evident: {
		classification: 'useful',
		classified_by: 'hard_filter',
		reason: 'Filed to the customer job the message names, or the customer’s only open job.'
	},
	retry: {
		classification: 'pending',
		classified_by: 'model',
		reason: 'Automatic routing is unavailable; classification will retry.'
	},
	job: {
		classification: 'useful',
		classified_by: 'model',
		reason: 'The message is about this job.'
	},
	customer: {
		classification: 'useful',
		classified_by: 'model',
		reason: 'The message is about the customer, not one of its jobs.'
	},
	ignored: {
		classification: 'ignored',
		classified_by: 'model',
		reason: 'Nothing in the message to act on or remember.'
	},
	review: {
		classification: 'review',
		classified_by: 'model',
		reason: 'It is not clear which job the message is about.'
	},
	stranger: {
		classification: 'review',
		classified_by: 'model',
		reason: 'The sender is not one of your contacts.'
	},
	beforeImport: {
		classification: 'ignored',
		classified_by: 'hard_filter',
		reason: 'Before the connection’s import start: excluded from classification.'
	}
} as const;

export type RoutingCompany<CompanyId extends string = string> = {
	readonly id: CompanyId;
	readonly name: string;
};

export type RoutingContact<ContactId extends string = string, CompanyId extends string = string> = {
	readonly id: ContactId;
	readonly company_id: CompanyId | null;
};

export type RoutingProject<ProjectId extends string = string, CompanyId extends string = string> = {
	readonly id: ProjectId;
	readonly name: string;
	readonly company_id: CompanyId;
	readonly status: string | null;
};

export type Reading = {
	readonly relevance: { readonly choice: string; readonly confidence: number };
	readonly company: { readonly choice: string; readonly confidence: number };
	readonly project: { readonly choice: string; readonly confidence: number };
	readonly needs_update: { readonly noul: number };
};

export type ClassifierOutcome =
	| { readonly kind: 'disabled' }
	| { readonly kind: 'kept_out' }
	| { readonly kind: 'ok'; readonly reading: Reading }
	| { readonly kind: 'unavailable'; readonly reason: string };

export type Route<
	CompanyId extends string = string,
	ContactId extends string = string,
	ProjectId extends string = string
> = {
	[K in keyof typeof ROUTE_TABLE]: { readonly kind: K; readonly reason: string } & Omit<
		(typeof ROUTE_TABLE)[K],
		'reason'
	> & {
			readonly company: CompanyId | null;
			readonly contact_id: ContactId | null;
			readonly project_id: ProjectId | null;
		};
}[keyof typeof ROUTE_TABLE];

export function evidentJob<
	ProjectId extends string,
	CompanyId extends string,
	P extends RoutingProject<ProjectId, CompanyId>
>(text: string, customer: CompanyId | null, projects: readonly P[]): P | undefined {
	if (customer === null) return undefined;
	const jobs = projects.filter((project) => project.company_id === customer);
	const lower = text.toLowerCase();
	const named = jobs.filter(
		(job) => job.name.trim() !== '' && lower.includes(job.name.trim().toLowerCase())
	);
	if (named.length > 0) return named.length === 1 ? named[0] : undefined;
	const open = jobs.filter((job) => job.status !== 'complete');
	return open.length === 1 ? open[0] : undefined;
}

export function route<
	CompanyId extends string,
	ContactId extends string,
	ProjectId extends string
>(input: {
	readonly classifier: ClassifierOutcome;
	readonly contact: RoutingContact<ContactId, CompanyId> | null;
	readonly evident: RoutingProject<ProjectId, CompanyId> | undefined;
	readonly companies: readonly RoutingCompany<CompanyId>[];
	readonly projects: readonly RoutingProject<ProjectId, CompanyId>[];
	readonly directoryComplete: boolean;
}): Route<CompanyId, ContactId, ProjectId> {
	const refs: {
		readonly company: CompanyId | null;
		readonly contact_id: ContactId | null;
		readonly project_id: ProjectId | null;
	} = {
		company: input.contact?.company_id ?? null,
		contact_id: input.contact?.id ?? null,
		project_id: null
	};
	if (input.classifier.kind === 'disabled')
		return { kind: 'classifierOff', ...ROUTE_TABLE.classifierOff, ...refs };
	if (input.classifier.kind === 'kept_out')
		return { kind: 'keptOut', ...ROUTE_TABLE.keptOut, ...refs };
	const evident: Route<CompanyId, ContactId, ProjectId> | undefined =
		input.evident === undefined
			? undefined
			: {
					kind: 'evident',
					...ROUTE_TABLE.evident,
					...refs,
					company: input.evident.company_id,
					project_id: input.evident.id
				};
	if (input.classifier.kind === 'unavailable')
		return (
			evident ?? { kind: 'retry', ...ROUTE_TABLE.retry, ...refs, reason: input.classifier.reason }
		);
	const { relevance, company, project } = input.classifier.reading;
	if (relevance.choice === 'ignored')
		return relevance.confidence >= ROUTING_THRESHOLDS.sure
			? { kind: 'ignored', ...ROUTE_TABLE.ignored, ...refs }
			: { kind: 'review', ...ROUTE_TABLE.review, ...refs };
	const customer =
		refs.company ??
		(input.directoryComplete && company.confidence >= ROUTING_THRESHOLDS.sure
			? (input.companies.find((one) => one.id === company.choice)?.id ?? null)
			: null);
	if (customer === null) return { kind: 'stranger', ...ROUTE_TABLE.stranger, ...refs };
	const filed = { ...refs, company: customer };
	if (input.directoryComplete && project.confidence >= ROUTING_THRESHOLDS.likely) {
		if (project.choice === 'none') return { kind: 'customer', ...ROUTE_TABLE.customer, ...filed };
		const job = input.projects.find(
			(one) => one.id === project.choice && one.company_id === customer
		);
		if (job !== undefined) return { kind: 'job', ...ROUTE_TABLE.job, ...filed, project_id: job.id };
	}
	return evident ?? { kind: 'review', ...ROUTE_TABLE.review, ...filed };
}
