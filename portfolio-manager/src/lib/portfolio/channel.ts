import { Option, Schema } from 'effect';

export const CHAT_DRIVERS = ['whatsapp', 'telegram', 'slack', 'discord'] as const;
export type ChatDriver = (typeof CHAT_DRIVERS)[number];
const CHAT_DRIVER_SET: ReadonlySet<string> = new Set(CHAT_DRIVERS);

export const isChatDriver = (value: string): value is ChatDriver => CHAT_DRIVER_SET.has(value);

export const HANDLE_FIELD_BY_DRIVER = {
	whatsapp: 'phone',
	telegram: 'telegram',
	slack: 'slack',
	discord: 'discord'
} as const satisfies Record<ChatDriver, 'phone' | 'telegram' | 'slack' | 'discord'>;

const IntegrationStatus = Schema.Struct({
	state: Schema.Literals([
		'unpaired',
		'connecting',
		'pairing',
		'connected',
		'reconnecting',
		'error'
	])
});
const decodeIntegrationStatus = Schema.decodeUnknownOption(IntegrationStatus);

export const isConnected = (status: unknown): boolean =>
	Option.match(decodeIntegrationStatus(status), {
		onNone: () => false,
		onSome: (decoded) => decoded.state === 'connected'
	});

export type EnvoySummary = { readonly id: string; readonly name: string };
export type EnvoyChannelBinding = { readonly envoy: string; readonly integration: string };
export type IntegrationSummary<Id extends string = string> = {
	readonly id: Id;
	readonly name: string;
	readonly integration: string;
	readonly status: unknown;
};

export type ChatChannel<Id extends string = string> = {
	readonly id: Id;
	readonly name: string;
	readonly integration: ChatDriver;
	readonly label: string;
	readonly connected: boolean;
	readonly envoys: readonly string[];
	readonly deployed: boolean;
};

export type DeliveryResolution<Id extends string = string> =
	| { readonly kind: 'selected_ready'; readonly channel: ChatChannel<Id> }
	| { readonly kind: 'selected_not_deployed'; readonly channel: ChatChannel<Id> }
	| { readonly kind: 'selected_unpaired'; readonly channel: ChatChannel<Id> | null }
	| { readonly kind: 'auto_single'; readonly channel: ChatChannel<Id> }
	| { readonly kind: 'multiple_connected'; readonly count: number }
	| { readonly kind: 'unpaired_envoy' }
	| { readonly kind: 'no_envoy' };

export const resolveDeliveryChannel = <Id extends string>(input: {
	readonly envoys: readonly EnvoySummary[];
	readonly bindings: readonly EnvoyChannelBinding[];
	readonly integrations: readonly IntegrationSummary<Id>[];
	readonly selectedId: string | null;
}): {
	readonly channels: readonly ChatChannel<Id>[];
	readonly resolution: DeliveryResolution<Id>;
} => {
	const envoyNames = new Map(input.envoys.map((envoy) => [envoy.id, envoy.name]));
	const channels: ChatChannel<Id>[] = input.integrations.flatMap((account) => {
		if (!isChatDriver(account.integration)) return [];
		const envoys = input.bindings.flatMap((binding) => {
			if (binding.integration !== account.id) return [];
			const name = envoyNames.get(binding.envoy);
			return name === undefined ? [] : [name];
		});
		return [
			{
				id: account.id,
				name: account.name,
				integration: account.integration,
				label: `${account.name} (${account.integration})`,
				connected: isConnected(account.status),
				envoys,
				deployed: envoys.length > 0
			}
		];
	});

	const deployed = channels.filter((channel) => channel.deployed);
	const connected = deployed.filter((channel) => channel.connected);

	if (input.selectedId !== null) {
		const picked = channels.find((channel) => channel.id === input.selectedId) ?? null;
		if (picked === null)
			return { channels, resolution: { kind: 'selected_unpaired', channel: null } };
		if (!picked.deployed)
			return { channels, resolution: { kind: 'selected_not_deployed', channel: picked } };
		if (!picked.connected)
			return { channels, resolution: { kind: 'selected_unpaired', channel: picked } };
		return { channels, resolution: { kind: 'selected_ready', channel: picked } };
	}

	const [sole] = connected;
	if (connected.length === 1 && sole !== undefined)
		return { channels, resolution: { kind: 'auto_single', channel: sole } };
	if (connected.length > 1)
		return { channels, resolution: { kind: 'multiple_connected', count: connected.length } };
	if (deployed.length > 0) return { channels, resolution: { kind: 'unpaired_envoy' } };
	return { channels, resolution: { kind: 'no_envoy' } };
};
