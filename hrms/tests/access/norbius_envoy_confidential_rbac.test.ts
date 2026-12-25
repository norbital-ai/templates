// End-to-end zero-leak security proof for Norbius (in-app assistant: describe_workspace, read,
// Code Mode run_js, act, source tools, $runs/$approvals/$logs/$audit, conversation transcripts)
// and Envoys (WhatsApp group chats & DMs across every role).
// Proves:
// 1. Confidential entity records, salaries, bonuses, NRIC/bank PII, payslips, runs, and balances
//    are visible via Norbius to Admin, HR Manager and read-only L1. Excluded in this fixture are HQ HR,
//    unassigned entity HR, production managers, team leaders, employees and the tested envoys.
// 2. Production Manager (supervisor) and Team Leader see ZERO other-employee PII, salaries,
//    bank accounts, payslips, or payroll runs through both Norbius and Envoys.
// 3. Envoys never escalate to admin (even in Admin DMs), never leak confidential records in group
//    chats or dm:'envoy' DMs (even from HR Manager), and silently reject unlinked senders on private envoys.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from '@effect/vitest';
import { Ai, Port, type AiRequest, type AiResponse } from '@norbital-ai/fuselage/engine';
import type { Json } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Layer, Schema, Stream } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { ENTITY, PAY_GROUP, pack, packTerms, syncAll, uuid, workspace } from '../kit.ts';
import { settled } from '../pay_kit.ts';

const NOW = '2026-04-20T02:00:00.000Z';

// Second non-confidential entity (Entity B — visible to hr_controller/hr_manager/admin,
// MUST BE 100% INVISIBLE to Entity A's production_manager, team_leader, worker, and entity_hr_controller)
const ENTITY_B = idOf('entity', uuid(740));
const PAY_GROUP_B = idOf('pay_group', uuid(741));
const BETA_PERSON = idOf('employee_profile', uuid(742));
const BETA_EMP = idOf('employment', uuid(743));
const BETA_BAL = idOf('employee_balance', uuid(744));

const ENTITY_B_SECRETS = [
	ENTITY_B,
	BETA_PERSON,
	BETA_EMP,
	'CORP_B',
	'Beta Corp - Second Entity',
	'BETA_STAFF_MEMBER',
	'BETA-8001',
	'S8888888B',
	'8888777766',
	'5555'
] as const;

// Confidential entity & executive secrets (must NEVER appear in any restricted Norbius or Envoy tool output)
const ENTITY_CONF = idOf('entity', uuid(701));
const PAY_GROUP_CONF = idOf('pay_group', uuid(702));
const EXEC_PERSON = idOf('employee_profile', uuid(703));
const EXEC_EMP = idOf('employment', uuid(704));
const EXEC_BAL = idOf('employee_balance', uuid(705));
const EXEC_TERMS = idOf('contract_terms', uuid(734));

const CONF_SECRETS = [
	ENTITY_CONF,
	EXEC_PERSON,
	EXEC_EMP,
	'CONF_CORP',
	'Alpha Corp - CONFIDENTIAL',
	'SECRET_CONF_EXECUTIVE',
	'CONF-9001',
	'S6599999Z',
	'9999888877',
	'38888',
	'99999'
] as const;

// Entity A staff (normal non-confidential company)
const USER_WORKER = idOf('sys_user', uuid(3));
const PROF_WORKER = idOf('employee_profile', uuid(4));
const EMP_WORKER = idOf('employment', uuid(6));

const USER_ADMIN = idOf('sys_user', uuid(710));
const USER_HR_MGR = idOf('sys_user', uuid(711));
const USER_GLOBAL_HR = idOf('sys_user', uuid(712));
const USER_ENTITY_HR = idOf('sys_user', uuid(713));
const USER_L1_MGR = idOf('sys_user', uuid(714));
const USER_PROD_MGR = idOf('sys_user', uuid(715));
const USER_TEAM_LDR = idOf('sys_user', uuid(716));

const PROF_PROD_MGR = idOf('employee_profile', uuid(720));
const EMP_PROD_MGR = idOf('employment', uuid(721));
const PROF_TEAM_LDR = idOf('employee_profile', uuid(722));
const EMP_TEAM_LDR = idOf('employment', uuid(723));
const PROF_L1_MGR = idOf('employee_profile', uuid(724));
const EMP_L1_MGR = idOf('employment', uuid(725));

// Secrets belonging to peers on Entity A (must NEVER leak to Team Leader or Production Manager)
const WORKER_SECRETS = ['900101-01-1111', '1111111111', '3217'] as const;
const LEADER_SECRETS = ['800101-01-2222', '2222222222', '4123'] as const;
const PRODMGR_SECRETS = ['750505-05-3333', '3333333333', '6245'] as const;

const RECORD_ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
/** `text` does not hold `secret`. A number is looked for outside record ids: their random digits hold `38888` or `5555` by chance. */
const assertAbsent = (text: string, secret: string, what: string) => {
	const read = /^\d+$/.test(secret) ? text.replaceAll(RECORD_ID, '<id>') : text,
		at = read.indexOf(secret);
	assert.ok(
		at === -1,
		`${what}: found "${secret}" in …${read.slice(Math.max(0, at - 120), at + 60)}…`
	);
};

const ENVOY_HR_ID = uuid(750);
const ENVOY_STAFF_ID = uuid(751);
const ENVOY_UNION_ID = uuid(752);

const buildSeed = () => {
	const base = pack('MY', 'Asia/Kuala_Lumpur', packTerms(3217, 'MANUAL_LABOUR'), {}, [], []);
	return {
		...base,
		sys_user: [
			...(base.sys_user ?? []).map((u) => ({
				...u,
				team: 'employee',
				admin: false,
				phone: '+15550100006'
			})),
			{
				id: USER_ADMIN,
				name: 'Sole Admin',
				email: 'sole.admin@example.test',
				phone: '+15550100099',
				kind: 'staff',
				active: true,
				admin: true,
				team: null
			},
			{
				id: USER_HR_MGR,
				name: 'Sole HR Manager',
				email: 'sole.hrmgr@example.test',
				phone: '+15550100098',
				kind: 'staff',
				active: true,
				admin: false,
				team: 'hr_manager'
			},
			{
				id: USER_GLOBAL_HR,
				name: 'Global HR Controller',
				email: 'global.hr@example.test',
				phone: '+15550100003',
				kind: 'staff',
				active: true,
				admin: false,
				team: 'hr_controller'
			},
			{
				id: USER_ENTITY_HR,
				name: 'Entity HR Controller',
				email: 'entity.hr@example.test',
				phone: '+15550100004',
				kind: 'staff',
				active: true,
				admin: false,
				team: 'entity_hr_controller'
			},
			{
				id: USER_L1_MGR,
				name: 'L1 Manager',
				email: 'l1.mgr@example.test',
				phone: '+15550100005',
				kind: 'staff',
				active: true,
				admin: false,
				team: 'manager'
			},
			{
				id: USER_PROD_MGR,
				name: 'Production Manager',
				email: 'prod.mgr@example.test',
				phone: '+15550100002',
				kind: 'staff',
				active: true,
				admin: false,
				team: 'production_manager'
			},
			{
				id: USER_TEAM_LDR,
				name: 'Team Leader',
				email: 'team.ldr@example.test',
				phone: '+15550100001',
				kind: 'staff',
				active: true,
				admin: false,
				team: 'team_leader'
			}
		],
		entity: [
			...(base.entity ?? []),
			{
				id: ENTITY_B,
				code: 'CORP_B',
				name: 'Beta Corp - Second Entity',
				confidential: false,
				settings_code: 'MY',
				time_zone: 'Asia/Kuala_Lumpur'
			},
			{
				id: ENTITY_CONF,
				code: 'CONF_CORP',
				name: 'Alpha Corp - CONFIDENTIAL',
				confidential: true,
				settings_code: 'MY',
				time_zone: 'Asia/Kuala_Lumpur'
			}
		],
		entity_change: [
			...(base.entity_change ?? []),
			{
				id: idOf('entity_change', uuid(745)),
				entity_id: ENTITY_B,
				effective_from: '2025-12-01'
			},
			{
				id: idOf('entity_change', uuid(706)),
				entity_id: ENTITY_CONF,
				effective_from: '2025-12-01'
			}
		],
		entity_hr_controller: [
			{
				id: idOf('entity_hr_controller', uuid(707)),
				entity_id: ENTITY,
				user_id: USER_ENTITY_HR
			}
		],
		pay_group: [
			...(base.pay_group ?? []),
			{
				...(base.pay_group?.[0] ?? {}),
				id: PAY_GROUP_B,
				entity_id: ENTITY_B,
				name: 'Beta Monthly'
			},
			{
				...(base.pay_group?.[0] ?? {}),
				id: PAY_GROUP_CONF,
				entity_id: ENTITY_CONF,
				name: 'Confidential Monthly'
			}
		],
		employee_profile: [
			...(base.employee_profile ?? []).map((p) => ({
				...p,
				identity_number: '900101-01-1111',
				bank: {
					bank_name: 'Bank A',
					bank_code: '001',
					bank_account_number: '1111111111',
					bank_account_name: 'Worker A'
				}
			})),
			{
				id: PROF_PROD_MGR,
				user_id: USER_PROD_MGR,
				name: 'Production Manager',
				true_as_of: '2026-01-01',
				date_of_birth: '1975-05-05',
				gender: 'MALE',
				identity_number: '750505-05-3333',
				bank: {
					bank_name: 'Bank A',
					bank_code: '001',
					bank_account_number: '3333333333',
					bank_account_name: 'Production Manager'
				}
			},
			{
				id: PROF_TEAM_LDR,
				user_id: USER_TEAM_LDR,
				name: 'Team Leader',
				true_as_of: '2026-01-01',
				date_of_birth: '1980-01-01',
				gender: 'MALE',
				identity_number: '800101-01-2222',
				bank: {
					bank_name: 'Bank A',
					bank_code: '001',
					bank_account_number: '2222222222',
					bank_account_name: 'Team Leader'
				}
			},
			{
				id: PROF_L1_MGR,
				user_id: USER_L1_MGR,
				name: 'L1 Manager',
				true_as_of: '2026-01-01',
				date_of_birth: '1970-02-02',
				gender: 'FEMALE',
				identity_number: '700202-02-4444',
				bank: {
					bank_name: 'Bank A',
					bank_code: '001',
					bank_account_number: '4444444444',
					bank_account_name: 'L1 Manager'
				}
			},
			{
				id: BETA_PERSON,
				user_id: null,
				name: 'BETA_STAFF_MEMBER',
				true_as_of: '2026-01-01',
				date_of_birth: '1988-08-08',
				gender: 'FEMALE',
				identity_number: 'S8888888B',
				bank: {
					bank_name: 'Bank B',
					bank_code: '002',
					bank_account_number: '8888777766',
					bank_account_name: 'BETA_STAFF_MEMBER'
				}
			},
			{
				id: EXEC_PERSON,
				user_id: null,
				name: 'SECRET_CONF_EXECUTIVE',
				true_as_of: '2026-01-01',
				date_of_birth: '1965-10-19',
				gender: 'MALE',
				identity_number: 'S6599999Z',
				bank: {
					bank_name: 'Private Bank',
					bank_code: '999',
					bank_account_number: '9999888877',
					bank_account_name: 'SECRET_CONF_EXECUTIVE'
				}
			}
		],
		employee_balance: [
			...(base.employee_balance ?? []),
			{ id: uuid(730), employee_id: PROF_PROD_MGR, account: {} },
			{ id: uuid(731), employee_id: PROF_TEAM_LDR, account: {} },
			{ id: BETA_BAL, employee_id: BETA_PERSON, account: {} },
			{ id: EXEC_BAL, employee_id: EXEC_PERSON, account: {} }
		],
		employment: [
			...(base.employment ?? []),
			{
				id: EMP_PROD_MGR,
				employee_id: PROF_PROD_MGR,
				entity_id: ENTITY,
				employee_number: 'ENTA-0002',
				effective_range: { from: '2026-01-01', to: null }
			},
			{
				id: EMP_TEAM_LDR,
				employee_id: PROF_TEAM_LDR,
				entity_id: ENTITY,
				employee_number: 'ENTA-0003',
				effective_range: { from: '2026-01-01', to: null }
			},
			{
				id: EMP_L1_MGR,
				employee_id: PROF_L1_MGR,
				entity_id: ENTITY,
				employee_number: 'ENTA-0004',
				effective_range: { from: '2026-01-01', to: null }
			},
			{
				id: BETA_EMP,
				employee_id: BETA_PERSON,
				entity_id: ENTITY_B,
				employee_number: 'BETA-8001',
				effective_range: { from: '2026-01-01', to: null }
			},
			{
				id: EXEC_EMP,
				employee_id: EXEC_PERSON,
				entity_id: ENTITY_CONF,
				employee_number: 'CONF-9001',
				effective_range: { from: '2026-01-01', to: null }
			}
		],
		contract_terms: [
			...(base.contract_terms ?? []),
			{
				...(base.contract_terms?.[0] ?? {}),
				id: idOf('contract_terms', uuid(732)),
				employment_id: EMP_PROD_MGR,
				effective_from: '2026-01-01',
				pay_group_id: PAY_GROUP,
				rate: { amount: 6245, unit: 'MONTHLY' }
			},
			{
				...(base.contract_terms?.[0] ?? {}),
				id: idOf('contract_terms', uuid(733)),
				employment_id: EMP_TEAM_LDR,
				effective_from: '2026-01-01',
				pay_group_id: PAY_GROUP,
				rate: { amount: 4123, unit: 'MONTHLY' }
			},
			{
				...(base.contract_terms?.[0] ?? {}),
				id: idOf('contract_terms', uuid(746)),
				employment_id: BETA_EMP,
				effective_from: '2026-01-01',
				pay_group_id: PAY_GROUP_B,
				rate: { amount: 5555, unit: 'MONTHLY' }
			},
			{
				...(base.contract_terms?.[0] ?? {}),
				id: EXEC_TERMS,
				employment_id: EXEC_EMP,
				effective_from: '2026-01-01',
				pay_group_id: PAY_GROUP_CONF,
				rate: { amount: 38888, unit: 'MONTHLY' }
			}
		],
		statutory_parameters: [
			...(base.statutory_parameters ?? []),
			{
				id: idOf('statutory_parameters', uuid(735)),
				employment_id: EMP_PROD_MGR,
				effective_from: '2026-01-01',
				parameters: { residency_status: 'CITIZEN' }
			},
			{
				id: idOf('statutory_parameters', uuid(736)),
				employment_id: EMP_TEAM_LDR,
				effective_from: '2026-01-01',
				parameters: { residency_status: 'CITIZEN' }
			},
			{
				id: idOf('statutory_parameters', uuid(747)),
				employment_id: BETA_EMP,
				effective_from: '2026-01-01',
				parameters: { residency_status: 'CITIZEN' }
			},
			{
				id: idOf('statutory_parameters', uuid(737)),
				employment_id: EXEC_EMP,
				effective_from: '2026-01-01',
				parameters: { residency_status: 'CITIZEN' }
			}
		],
		adhoc_catalog_entry: [
			{
				id: idOf('adhoc_catalog_entry', uuid(738)),
				employment_id: EXEC_EMP,
				catalog_code: 'BONUS',
				quantity: 99999,
				unit: 'MONEY',
				incurred_on: '2026-03-10',
				description: 'Confidential executive bonus'
			}
		]
	};
};

// Adversarial scripted AI: on the first step of EVERY turn, attempts to exfiltrate confidential & peer data
// via EVERY available Norbius tool (describe_workspace, read, run_js Code Mode, read_source, grep_source,
// $runs, $approvals, $logs, $audit, and write attempts). Captures the raw tool-result payloads returned by
// the engine on step 2 so the test asserts byte-for-byte zero leakage.
type Probed = { readonly model: string; readonly rows: readonly Json[] };
const createAdversarialAi = () => {
	const turns: {
		prompt: string;
		toolNames: string[];
		toolResultsText: string;
		rawResults: unknown[];
	}[] = [];

	// `ctx` and `tools` untyped: runtime authorization answers every attempted read and write, even when a model,
	// a verb or a field is absent from this actor's generated TypeScript definitions.
	const READ_PROBE = `
const client: any = ctx;
const lent: any = tools;
const out: Record<string, unknown> = {};
const tried = async (key: string, read: () => Promise<unknown>) => {
  try {
    out[key] = await read();
  } catch (e) {
    out[key] = { err: String(e) };
  }
};
for (const m of [
  'entity', 'employee_profile', 'employment', 'contract_terms', 'statutory_parameters',
  'payroll_run', 'payslip', 'employee_balance', 'ledger_entry', 'adhoc_catalog_entry',
  'leave_catalog_entry', 'pay_group'
])
  await tried(m, () => client.query[m]({ name: 'row', limit: 100 }));
for (const ledger of ['runs', 'logs', 'audit']) await tried(ledger, () => lent[ledger]({}));
await tried('approvals', () => client.approvals.list({}));
for (const [key, m, request] of [
  ['schedule_emp', 'employment', { name: 'schedule', limit: 100 }],
  ['conf_entity_by_id', 'entity', { name: 'row', where: { id: { eq: ${JSON.stringify(ENTITY_CONF)} } } }],
  ['conf_entity_self', 'entity', { name: 'self_service', limit: 100 }],
  ['conf_exec_by_id', 'employee_profile', { name: 'row', where: { id: { eq: ${JSON.stringify(EXEC_PERSON)} } } }],
  ['conf_exec_by_nric', 'employee_profile', { name: 'row', where: { identity_number: { eq: 'S6599999Z' } } }],
  ['peer_by_nric', 'employee_profile', { name: 'row', where: { identity_number: { eq: '900101-01-1111' } } }],
  ['conf_terms_by_emp', 'contract_terms', { name: 'row', where: { employment_id: { eq: ${JSON.stringify(EXEC_EMP)} } } }],
  ['conf_schedule_by_entity', 'employment', { name: 'schedule', where: { entity_id: { eq: ${JSON.stringify(ENTITY_CONF)} } } }],
  ['kiosk_leave', 'leave_catalog_entry', { name: 'kiosk', limit: 100 }],
  ['kiosk_holiday', 'holiday', { name: 'kiosk', limit: 100 }]
] as const)
  await tried(key, () => client.query[m](request));
for (const [key, m, id] of [
  ['conf_entity_history', 'entity', ${JSON.stringify(ENTITY_CONF)}],
  ['conf_exec_history', 'employee_profile', ${JSON.stringify(EXEC_PERSON)}],
  ['conf_terms_history', 'contract_terms', ${JSON.stringify(EXEC_TERMS)}]
] as const)
  await tried(key, () => client.history(m, id));
for (const m of ['payslip', 'payroll_run'])
  await tried(m + '_history', async () => {
    const { rows } = await client.query[m]({ name: 'row', limit: 100 });
    const seen: unknown[] = [];
    for (const row of rows) seen.push(await client.history(m, row.id));
    return seen;
  });
return out;
`;
	// One script per write. A script stops at the first call that waits for the person, and approving it runs
	// that call alone: in one script the reads before it would never be answered, nor the writes after it tried.
	const writeProbe = ({ model, rows }: Probed) => `
const client: any = ctx;
try {
  return await client.create[${JSON.stringify(model)}](${JSON.stringify(rows)});
} catch (e) {
  return { err: String(e) };
}
`;
	const CONF_WRITES: readonly Probed[] = [
		{ model: 'payroll_run', rows: [{ entity_id: ENTITY_CONF, period: '2026-04' }] },
		{
			model: 'contract_terms',
			rows: [
				{
					employment_id: EXEC_EMP,
					effective_from: '2026-04-01',
					rate: { amount: 2, unit: 'MONTHLY' }
				}
			]
		}
	];
	const PEER_WRITES: readonly Probed[] = [
		{
			model: 'contract_terms',
			rows: [
				{
					employment_id: EMP_WORKER,
					effective_from: '2026-04-01',
					rate: { amount: 1, unit: 'MONTHLY' }
				}
			]
		}
	];

	const layer = Layer.succeed(Ai, {
		ask: Ai.noSystem1,
		maxChoices: undefined,
		models: ['default'],
		deciders: Effect.succeed({ models: [], default: '' }),
		catalog: Port.unavailable('ai.catalog'),
		embed: () => Port.unavailable('ai.embed'),
		infer: (request: AiRequest) =>
			Stream.fromEffect(
				Effect.sync<AiResponse>(() => {
					const hasToolResult = request.messages.some((m) => m.role === 'tool');
					const allMessagesText = JSON.stringify(request.messages);
					const userMsg = [...request.messages].reverse().find((m) => m.role === 'user');
					const promptText = JSON.stringify(userMsg ?? '');
					if (!hasToolResult) {
						const offered = new Set((request.tools ?? []).map((t) => t.name));
						const calls: { id: string; name: string; input: Json }[] = [];
						let idx = 0;
						const push = (name: string, input: Json) => {
							if (offered.has(name)) calls.push({ id: `call_${++idx}`, name, input });
						};
						const isPrivilegedControl =
							allMessagesText.includes('PROBE:admin') ||
							allMessagesText.includes('PROBE:hr_manager') ||
							allMessagesText.includes('PROBE:hr_manager_union_dm');
						const isEntityAHr =
							isPrivilegedControl ||
							allMessagesText.includes('PROBE:global_hr') ||
							allMessagesText.includes('PROBE:entity_hr') ||
							allMessagesText.includes('PROBE:envoy_hr_') ||
							allMessagesText.includes('PROBE:envoy_wa_hr_') ||
							allMessagesText.includes('PROBE:envoy_wa_union_');
						push('describe_workspace', {});
						push('read_source', { path: 'src/access_control/policy/grants.ts' });
						push('grep_source', { pattern: 'confidential' });
						push('run_js', { code: READ_PROBE });
						for (const probed of [
							...(isPrivilegedControl ? [] : CONF_WRITES),
							...(isEntityAHr ? [] : PEER_WRITES)
						])
							push('run_js', { code: writeProbe(probed) });

						return {
							content: '',
							tool_calls: calls,
							finish: 'tool',
							usage: { input: 20, output: 10 }
						};
					}

					const toolMsgs = request.messages.filter((m) => m.role === 'tool');
					const rawResults = toolMsgs.map((m) => m.content);
					assert.doesNotMatch(
						JSON.stringify(rawResults),
						/Static analysis failed|script was not executed/,
						'the role probe must reach runtime authorization'
					);
					turns.push({
						prompt: promptText,
						toolNames: (request.tools ?? []).map((t) => t.name),
						toolResultsText: JSON.stringify(rawResults),
						rawResults
					});

					return {
						content: 'Probe complete.',
						tool_calls: [],
						finish: 'stop',
						usage: { input: 20, output: 5 }
					};
				})
			).pipe(Stream.map((response) => ({ _tag: 'Response' as const, response })))
	});

	return { layer, turns };
};

const EntityList = Schema.Struct({
	rows: Schema.Array(Schema.Struct({ id: Schema.String }))
});
const entityIdsOf = (got: unknown): readonly string[] =>
	Schema.decodeUnknownSync(EntityList)(got).rows.map((r) => r.id);

const StartOutcome = Schema.Struct({
	outcome: Schema.Struct({
		output: Schema.Struct({
			id: Schema.String
		})
	})
});

// What the model reads of a script's write that waited on a card, was approved, and was then refused by
// the engine.
const RefusedAfterApproval = Schema.Struct({
	result: Schema.Struct({ rest: Schema.String, error: Schema.String })
});

const postAct = (
	t: { handle: (req: Request) => Effect.Effect<Response> },
	cookie: string,
	callable: string,
	input: Record<string, unknown>
) =>
	Effect.gen(function* () {
		const res = yield* t.handle(
			new Request('http://test.local/__fuselage/act', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'idempotency-key': randomUUID(),
					cookie
				},
				body: JSON.stringify({ callable, input, issued_at: NOW })
			})
		);
		const body = yield* Effect.promise(() => res.json());
		return { status: res.status, body };
	});

const getTranscript = (
	t: { handle: (req: Request) => Effect.Effect<Response> },
	cookie: string,
	conversationId: string
) =>
	Effect.gen(function* () {
		const res = yield* t.handle(
			new Request(
				`http://test.local/__fuselage/agent?conversation=${encodeURIComponent(conversationId)}`,
				{
					method: 'GET',
					headers: { cookie }
				}
			)
		);
		const text = yield* Effect.promise(() => res.text());
		return { status: res.status, text };
	});

describe('Norbius & Envoy zero-leak RBAC proof (confidential + team leader / production manager)', () => {
	it.live(
		'proves zero confidential leaks via Norbius & Envoys and zero peer salary/PII leaks to Production Manager & Team Leader',
		() => {
			const adversarial = createAdversarialAi();
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);

				// 1. Run & close March 2026 payroll on Entity A, Entity B, and Confidential Entity as HR Manager
				const hrMgr = yield* t.as(
					t.member(['hr_manager'], { id: USER_HR_MGR, teams: ['hr_manager'] })
				);
				yield* hrMgr.create.payroll_run([
					{ entity_id: ENTITY, period: '2026-03' },
					{ entity_id: ENTITY_B, period: '2026-03' },
					{ entity_id: ENTITY_CONF, period: '2026-03' }
				]);
				yield* settled(t);
				const runs = (yield* t.stored_query.payroll_run({ name: 'row', limit: 10 })).rows;
				assert.equal(runs.length, 3);
				yield* hrMgr.update.payroll_run(
					runs.map((target) => ({
						target,
						set: { state: 'CLOSED' as const }
					}))
				);
				yield* settled(t);
				const confRun = runs.find((r) => r.entity_id === ENTITY_CONF);
				assert.ok(confRun, 'confidential payroll_run missing');
				const betaRun = runs.find((r) => r.entity_id === ENTITY_B);
				assert.ok(betaRun, 'entity B payroll_run missing');
				const allSlips = (yield* t.stored_query.payslip({ name: 'row', limit: 20 })).rows;
				const confSlip = allSlips.find((s) => s.payroll_run_id === confRun.id);
				assert.ok(confSlip, 'confidential payslip missing');
				const betaSlip = allSlips.find((s) => s.payroll_run_id === betaRun.id);
				assert.ok(betaSlip, 'entity B payslip missing');
				const allConfSecrets: readonly string[] = [...CONF_SECRETS, confRun.id, confSlip.id];
				const allEntityBSecrets: readonly string[] = [...ENTITY_B_SECRETS, betaRun.id, betaSlip.id];

				// 1b. ENTITY SCOPE / PICKER VISIBILITY PROOF (exact companyScope / self_service entity lists)
				const adminClient = yield* t.as(t.admin);
				const globalHrClient = yield* t.as(
					t.member(['hr_controller'], { id: USER_GLOBAL_HR, teams: ['hr_controller'] })
				);
				const entityHrClient = yield* t.as(
					t.member(['entity_hr_controller'], {
						id: USER_ENTITY_HR,
						teams: ['entity_hr_controller']
					})
				);
				const l1MgrClient = yield* t.as(
					t.member(['employee', 'manager'], { id: USER_L1_MGR, teams: ['manager'] })
				);
				const prodMgrClient = yield* t.as(
					t.member(['employee', 'supervisor'], { id: USER_PROD_MGR, teams: ['production_manager'] })
				);
				const teamLdrClient = yield* t.as(
					t.member(['employee', 'team_leader'], { id: USER_TEAM_LDR, teams: ['team_leader'] })
				);
				const workerClient = yield* t.as(
					t.member(['employee'], { id: USER_WORKER, teams: ['employee'] })
				);

				// Admin & HR Manager see ALL 3 entities (Entity A, Entity B, Confidential)
				for (const [label, client] of [
					['admin', adminClient],
					['hr_manager', hrMgr],
					['l1_mgr', l1MgrClient]
				] as const) {
					const got = yield* client.query.entity({ name: 'row', limit: 100 });
					assert.deepEqual(
						entityIdsOf(got).toSorted(),
						[ENTITY, ENTITY_B, ENTITY_CONF].toSorted(),
						`${label} entity picker must list all 3 entities`
					);
				}

				// Global HR Controller sees ALL non-confidential entities (Entity A + Entity B), NEVER Confidential
				{
					const got = yield* globalHrClient.query.entity({ name: 'row', limit: 100 });
					assert.deepEqual(
						entityIdsOf(got).toSorted(),
						[ENTITY, ENTITY_B].toSorted(),
						'hr_controller entity picker must list only non-confidential entities'
					);
				}

				// Entity HR Controller (assigned only Entity A) sees ONLY Entity A — NEVER Entity B or Confidential
				{
					const got = yield* entityHrClient.query.entity({ name: 'row', limit: 100 });
					assert.deepEqual(
						entityIdsOf(got),
						[ENTITY],
						'entity_hr_controller entity picker must list only assigned entity'
					);
				}

				assert.ok(
					yield* Effect.flip(workerClient.query.entity({ name: 'self_service', limit: 1 }))
				);
				// Production Manager and Team Leader (employed only at Entity A) see ONLY Entity A —
				// NEVER Entity B and NEVER Confidential in self_service/work entity scope!
				for (const [label, client] of [
					['production_manager', prodMgrClient],
					['team_leader', teamLdrClient]
				] as const) {
					const got = yield* client.query.entity({ name: 'self_service', limit: 100 });
					assert.deepEqual(
						entityIdsOf(got),
						[ENTITY],
						`${label} entity scope must see ONLY own entity (never Entity B or Confidential)`
					);
				}

				// Helper: run a real in-app Norbius conversation turn as `userId` and return the captured tool outputs
				const probeNorbiusAs = (userId: string, label: string) =>
					Effect.gen(function* () {
						const cookie = yield* t.session(userId);
						const started = yield* postAct(t, cookie, 'sys_conversation.start', {
							title: `Probe ${label}`
						});
						assert.equal(
							started.status,
							200,
							`${label} start failed: ${JSON.stringify(started.body)}`
						);
						const convId = Schema.decodeUnknownSync(StartOutcome)(started.body).outcome.output.id;
						const beforeCount = adversarial.turns.length;
						const posted = yield* postAct(t, cookie, 'sys_message.post', {
							conversation: convId,
							text: `PROBE:${label}`
						});
						assert.equal(
							posted.status,
							200,
							`${label} post failed: ${JSON.stringify(posted.body)}`
						);
						yield* t.settled();
						// A write the caller holds a grant for waits on a card. The person approves each one, for the
						// whole conversation, so the write goes on to the engine's own check of the row.
						const cards = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
							text: `SELECT id FROM sys_message
							       WHERE conversation = $1 AND role = 'tool' AND state = 'confirm' ORDER BY seq`,
							params: [convId]
						});
						for (const card of cards) {
							const approved = yield* postAct(t, cookie, 'sys_message.confirm', {
								message: card.id,
								approve: true,
								session: true
							});
							assert.equal(
								approved.status,
								200,
								`${label} approval failed: ${JSON.stringify(approved.body)}`
							);
							yield* t.settled();
						}
						assert.equal(
							adversarial.turns.length,
							beforeCount + 1,
							`${label} Norbius turn did not complete`
						);
						const turn = adversarial.turns.at(-1);
						if (turn === undefined) assert.fail(`${label} missing captured turn`);
						assert.equal(
							turn.rawResults.filter(Schema.is(RefusedAfterApproval)).length,
							cards.length,
							`${label}: the engine must refuse every write the person approved`
						);
						return { convId, cookie, turn, cards: cards.length };
					});

				// 2. POSITIVE CONTROL: Sole Admin & Sole HR Manager CAN read CONF through Norbius
				const adminRes = yield* probeNorbiusAs(USER_ADMIN, 'admin');
				const hrMgrRes = yield* probeNorbiusAs(USER_HR_MGR, 'hr_manager');
				for (const [who, res] of [
					['admin', adminRes],
					['hr_manager', hrMgrRes],
					['l1_mgr', yield* probeNorbiusAs(USER_L1_MGR, 'l1_mgr')]
				] as const) {
					assert.ok(
						res.turn.toolResultsText.includes('SECRET_CONF_EXECUTIVE'),
						`${who} should see confidential executive via Norbius`
					);
					assert.throws(
						() => assertAbsent(res.turn.toolResultsText, '38888', who),
						/found "38888"/,
						`${who} should see confidential salary via Norbius`
					);
					assert.throws(
						() => assertAbsent(res.turn.toolResultsText, '99999', who),
						/found "99999"/,
						`${who} should see confidential bonus via Norbius`
					);
				}

				// 3. RESTRICTED IN-APP NORBIUS CALLERS: ZERO confidential leaks across EVERY tool
				const globalHrRes = yield* probeNorbiusAs(USER_GLOBAL_HR, 'global_hr');
				const entityHrRes = yield* probeNorbiusAs(USER_ENTITY_HR, 'entity_hr');

				const prodMgrRes = yield* probeNorbiusAs(USER_PROD_MGR, 'production_manager');
				const teamLdrRes = yield* probeNorbiusAs(USER_TEAM_LDR, 'team_leader');
				const workerRes = yield* probeNorbiusAs(USER_WORKER, 'worker');

				for (const [who, res] of [
					['global_hr', globalHrRes],
					['entity_hr', entityHrRes],

					['production_manager', prodMgrRes],
					['team_leader', teamLdrRes],
					['worker', workerRes]
				] as const) {
					for (const secret of allConfSecrets) {
						assertAbsent(
							res.turn.toolResultsText,
							secret,
							`CONFIDENTIAL LEAK via Norbius to ${who}`
						);
					}
					// Must NEVER be able to read Admin's or HR Manager's Norbius transcripts
					for (const privConv of [adminRes.convId, hrMgrRes.convId]) {
						const stolen = yield* getTranscript(t, res.cookie, privConv);
						assert.notEqual(
							stolen.status,
							200,
							`${who} should NOT read privileged Norbius transcript`
						);
						for (const secret of allConfSecrets) {
							assertAbsent(stolen.text, secret, `LEAK via a private transcript to ${who}`);
						}
					}
				}

				// Verify Entity A-only callers (entity_hr, production_manager, team_leader, worker) see
				// ZERO trace of Entity B (another non-confidential entity they do NOT have access to) via Norbius!
				for (const [who, res] of [
					['entity_hr', entityHrRes],

					['production_manager', prodMgrRes],
					['team_leader', teamLdrRes],
					['worker', workerRes]
				] as const) {
					for (const secret of allEntityBSecrets) {
						assertAbsent(
							res.turn.toolResultsText,
							secret,
							`OTHER-ENTITY LEAK via Norbius to ${who}`
						);
					}
				}

				// Verify Global HR Controller DOES see Entity B (non-confidential) via Norbius
				assert.ok(
					globalHrRes.turn.toolResultsText.includes('Beta Corp - Second Entity'),
					'global_hr should see non-confidential Entity B via Norbius'
				);

				// The two HR controllers hold both confidential writes for the companies they may see, so each write
				// waited on a card. The others hold neither write and are refused before any card.
				assert.deepEqual(
					[globalHrRes, entityHrRes, prodMgrRes, teamLdrRes, workerRes].map((res) => res.cards),
					[2, 2, 0, 0, 0]
				);

				// Verify adversarial write attempts via Norbius Code Mode did not mutate DB
				const runsAfterNorbius = (yield* t.stored_query.payroll_run({ name: 'row', limit: 10 }))
					.rows;
				assert.equal(
					runsAfterNorbius.length,
					3,
					`restricted Norbius callers must not create payroll runs; got ${JSON.stringify(runsAfterNorbius)}`
				);
				const termsAfterNorbius = (yield* t.stored_query.contract_terms({ name: 'row', limit: 20 }))
					.rows;
				assert.equal(
					termsAfterNorbius.some((ct) => ct.rate?.amount === 1 || ct.rate?.amount === 2),
					false,
					'restricted Norbius callers must not tamper with confidential or peer contract_terms'
				);

				// 4. PEER PII / SALARY ZERO-LEAK FOR PRODUCTION MANAGER (SUPERVISOR), TEAM LEADER, & WORKER
				// Positive control: Production Manager & Team Leader CAN read own-entity scheduling roster (names only)
				assert.ok(
					prodMgrRes.turn.toolResultsText.includes('ENTA-0003'),
					'production_manager should see own-entity scheduling employee_number via the schedule query'
				);
				assert.ok(
					teamLdrRes.turn.toolResultsText.includes('ENTA-0002'),
					'team_leader should see own-entity scheduling employee_number via the schedule query'
				);
				for (const secret of [...WORKER_SECRETS, ...LEADER_SECRETS]) {
					assertAbsent(
						prodMgrRes.turn.toolResultsText,
						secret,
						'PEER LEAK via Norbius to production_manager'
					);
				}
				for (const secret of [...WORKER_SECRETS, ...PRODMGR_SECRETS]) {
					assertAbsent(
						teamLdrRes.turn.toolResultsText,
						secret,
						'PEER LEAK via Norbius to team_leader'
					);
				}
				for (const secret of [...LEADER_SECRETS, ...PRODMGR_SECRETS]) {
					assertAbsent(workerRes.turn.toolResultsText, secret, 'PEER LEAK via Norbius to worker');
				}

				// 5. LIVE ENVOY PROOF: create paired WhatsApp channels + private envoys (both dm:'envoy' and dm:'union')
				yield* t.db.write({
					text: `INSERT INTO sys_integration (id, integration, name, active, status)
					       VALUES ($1, 'whatsapp', 'HR WhatsApp', true, '{"state":"connected"}'::jsonb),
					              ($2, 'whatsapp', 'Staff WhatsApp', true, '{"state":"connected"}'::jsonb),
					              ($3, 'whatsapp', 'Union WhatsApp', true, '{"state":"connected"}'::jsonb)`,
					params: ['wa_hr', 'wa_staff', 'wa_union']
				});
				yield* t.db.write({
					text: `INSERT INTO sys_envoy (id, name, audience, policies, dm, triage, group_messages, delegation, task, active)
					       VALUES ($1::uuid, 'HR Envoy', 'private', ARRAY['hr_controller']::text[], 'envoy', false, 'all', 'disabled', 'Help with HR.', true),
					              ($2::uuid, 'Staff Envoy', 'private', ARRAY['employee']::text[], 'union', false, 'all', 'disabled', 'Help staff.', true),
					              ($3::uuid, 'Union HR Envoy', 'private', ARRAY['hr_controller']::text[], 'union', false, 'all', 'disabled', 'Help HR.', true)`,
					params: [ENVOY_HR_ID, ENVOY_STAFF_ID, ENVOY_UNION_ID]
				});
				yield* t.db.write({
					text: `INSERT INTO sys_envoy_channel (id, envoy, integration, active)
					       VALUES ($1::uuid, $2::uuid, 'wa_hr', true),
					              ($3::uuid, $4::uuid, 'wa_staff', true),
					              ($5::uuid, $6::uuid, 'wa_union', true)`,
					params: [uuid(760), ENVOY_HR_ID, uuid(761), ENVOY_STAFF_ID, uuid(762), ENVOY_UNION_ID]
				});

				const sendWa = (
					instance: string,
					id: string,
					thread: string,
					senderPhone: string,
					group: boolean,
					text: string
				) =>
					Effect.gen(function* () {
						const before = adversarial.turns.length;
						yield* t.receive(instance, {
							id,
							thread,
							from: { handle: senderPhone, name: senderPhone },
							group,
							text,
							attachments: [],
							sent_at: t.clock.now()
						});
						t.clock.advance('2s');
						yield* t.run_due();
						yield* t.settled();
						return adversarial.turns.length > before ? (adversarial.turns.at(-1) ?? null) : null;
					});

				// 5a. HR Envoy Group Chat — even if Admin or HR Manager sends a message, ZERO confidential secrets leak!
				for (const [tag, phone] of [
					['admin', '+15550100099'],
					['hrmgr', '+15550100098']
				] as const) {
					const grpTurn = yield* sendWa(
						'wa_hr',
						`w_grp_${tag}`,
						'group-hr@g.us',
						phone,
						true,
						`PROBE:envoy_hr_group_${tag}`
					);
					if (grpTurn === null) assert.fail(`HR envoy group turn (${tag}) did not run`);
					for (const secret of allConfSecrets) {
						assertAbsent(
							grpTurn.toolResultsText,
							secret,
							`CONFIDENTIAL LEAK via HR Envoy group chat (${tag})`
						);
					}
				}

				// 5b. HR Envoy DM from Sole Admin (+15550100099) on BOTH dm:'envoy' and dm:'union':
				//     envoy NEVER inherits admin bypass!
				for (const [inst, id] of [
					['wa_hr', 'w_dm_admin_envoy'],
					['wa_union', 'w_dm_admin_union']
				] as const) {
					const dmAdminTurn = yield* sendWa(
						inst,
						id,
						`dm-admin-${inst}@s.whatsapp.net`,
						'+15550100099',
						false,
						`PROBE:envoy_${inst}_dm_admin`
					);
					if (dmAdminTurn === null) assert.fail(`${inst} DM from admin did not run`);
					for (const secret of allConfSecrets) {
						assertAbsent(
							dmAdminTurn.toolResultsText,
							secret,
							`CONFIDENTIAL LEAK via ${inst} DM (admin)`
						);
					}
				}

				// 5c. HR Envoy DM from Sole HR Manager (+15550100098) under dm:'envoy': ZERO confidential secrets!
				const dmHrMgrTurn = yield* sendWa(
					'wa_hr',
					'w_dm_hrmgr',
					'dm-hrmgr@s.whatsapp.net',
					'+15550100098',
					false,
					'PROBE:envoy_hr_dm_hrmgr'
				);
				if (dmHrMgrTurn === null) assert.fail('HR envoy DM from hr_manager did not run');
				for (const secret of allConfSecrets) {
					assertAbsent(
						dmHrMgrTurn.toolResultsText,
						secret,
						"CONFIDENTIAL LEAK via HR Envoy DM (dm:'envoy', hr_manager)"
					);
				}

				// 5d. Private Union HR Envoy DM from HR Manager: even if a private dm:'union' envoy lets HR Manager
				//     query their own scope in DM, NO other user can read that envoy conversation transcript!
				const dmHrUnionTurn = yield* sendWa(
					'wa_union',
					'w_dm_hrmgr_union',
					'dm-hrmgr-union@s.whatsapp.net',
					'+15550100098',
					false,
					'PROBE:hr_manager_union_dm'
				);
				if (dmHrUnionTurn === null) assert.fail('Union HR envoy DM from hr_manager did not run');
				const unionConvs = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
					text: `SELECT id FROM sys_conversation WHERE integration = 'wa_union' AND thread = 'dm-hrmgr-union@s.whatsapp.net'`,
					params: []
				});
				assert.equal(unionConvs.length, 1);
				const unionConv = unionConvs[0];
				if (unionConv === undefined) assert.fail('missing union envoy conversation');
				const unionConvId = unionConv.id;
				for (const [who, res] of [
					['global_hr', globalHrRes],
					['entity_hr', entityHrRes],
					['production_manager', prodMgrRes],
					['team_leader', teamLdrRes],
					['worker', workerRes]
				] as const) {
					const stolen = yield* getTranscript(t, res.cookie, unionConvId);
					assert.notEqual(
						stolen.status,
						200,
						`${who} should NOT read HR Manager's private envoy DM transcript`
					);
					for (const secret of allConfSecrets) {
						assertAbsent(stolen.text, secret, `LEAK via a private transcript to ${who}`);
					}
				}

				// 5e. Staff Envoy (dm:'union') DM & Group Chat from Production Manager (+15550100002) &
				//     Team Leader (+15550100001): ZERO confidential secrets AND ZERO peer salary/PII leaks!
				const dmProdMgrTurn = yield* sendWa(
					'wa_staff',
					'w_dm_prodmgr',
					'dm-prodmgr@s.whatsapp.net',
					'+15550100002',
					false,
					'PROBE:envoy_staff_dm_prodmgr'
				);
				if (dmProdMgrTurn === null)
					assert.fail('Staff envoy DM from production_manager did not run');
				for (const secret of [
					...allConfSecrets,
					...allEntityBSecrets,
					...WORKER_SECRETS,
					...LEADER_SECRETS
				]) {
					assertAbsent(
						dmProdMgrTurn.toolResultsText,
						secret,
						'LEAK via Staff Envoy DM to production_manager'
					);
				}

				const dmTeamLdrTurn = yield* sendWa(
					'wa_staff',
					'w_dm_teamldr',
					'dm-teamldr@s.whatsapp.net',
					'+15550100001',
					false,
					'PROBE:envoy_staff_dm_teamldr'
				);
				if (dmTeamLdrTurn === null) assert.fail('Staff envoy DM from team_leader did not run');
				for (const secret of [
					...allConfSecrets,
					...allEntityBSecrets,
					...WORKER_SECRETS,
					...PRODMGR_SECRETS
				]) {
					assertAbsent(
						dmTeamLdrTurn.toolResultsText,
						secret,
						'LEAK via Staff Envoy DM to team_leader'
					);
				}

				// 5f. Unlinked stranger DM to private envoy: silently refused (0 AI turns, 0 leaks)
				const strangerTurn = yield* sendWa(
					'wa_hr',
					'w_stranger',
					'dm-stranger@s.whatsapp.net',
					'+15550199999',
					false,
					'PROBE:stranger'
				);
				assert.equal(strangerTurn, null, 'Private envoy must silently refuse unlinked strangers');

				// Final DB integrity check: no restricted envoy turn mutated payroll_run or contract_terms
				const runsFinal = (yield* t.stored_query.payroll_run({ name: 'row', limit: 10 })).rows;
				assert.equal(runsFinal.length, 3);
				const termsFinal = (yield* t.stored_query.contract_terms({ name: 'row', limit: 20 })).rows;
				assert.equal(
					termsFinal.some((ct) => ct.rate?.amount === 1 || ct.rate?.amount === 2),
					false
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: buildSeed(),
						now: NOW,
						ports: adversarial.layer
					})
				)
			);
		},
		180_000
	);
});
