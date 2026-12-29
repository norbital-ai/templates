// Pure zero-runtime-dep delivery channel resolution service.
import type { ConnectionState } from '@norbital-ai/fuselage';

export const CHAT_DRIVERS = ['whatsapp', 'telegram', 'slack', 'discord'] as const;
export type ChatDriver = (typeof CHAT_DRIVERS)[number];

export const HANDLE_FIELD_BY_DRIVER = {
	whatsapp: 'phone',
	telegram: 'telegram',
	slack: 'slack',
	discord: 'discord'
} as const satisfies Record<ChatDriver, 'phone' | 'telegram' | 'slack' | 'discord'>;

export type EnvoySummary = { readonly id: string; readonly name: string };
export type EnvoyChannelBinding = { readonly envoy: string; readonly integration: string };
/** One of the workspace's chat connections, as its row holds it. */
export type ChatAccount = {
	readonly id: string;
	readonly name: string;
	readonly integration: ChatDriver;
	readonly state: ConnectionState;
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

export const resolveDeliveryChannel = <A extends ChatAccount>(input: {
	readonly envoys: readonly EnvoySummary[];
	readonly bindings: readonly EnvoyChannelBinding[];
	readonly integrations: readonly A[];
	readonly selectedId: string | null;
}): {
	readonly channels: readonly ChatChannel<A['id']>[];
	readonly resolution: DeliveryResolution<A['id']>;
} => {
	const envoyNames = new Map(input.envoys.map((envoy) => [envoy.id, envoy.name]));
	const channels = input.integrations.map((account): ChatChannel<A['id']> => {
		const envoys = input.bindings.flatMap((binding) => {
			if (binding.integration !== account.id) return [];
			const name = envoyNames.get(binding.envoy);
			return name === undefined ? [] : [name];
		});
		return {
			id: account.id,
			name: account.name,
			integration: account.integration,
			label: `${account.name} (${account.integration})`,
			connected: account.state === 'connected',
			envoys,
			deployed: envoys.length > 0
		};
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

export type DeliveryPlan<Id extends string = string> = {
	readonly via: readonly Id[];
	readonly logLine: string | null;
	readonly warning: {
		readonly category: 'delivery';
		readonly subject: string;
		readonly message: string;
	} | null;
};

export const summarizeDeliveryResolution = <Id extends string>(
	resolution: DeliveryResolution<Id>,
	subscriberCount: number
): DeliveryPlan<Id> => {
	const via: readonly Id[] =
		resolution.kind === 'selected_ready' || resolution.kind === 'auto_single'
			? [resolution.channel.id]
			: [];
	let message = '';
	let warningSubject: string | null = null;
	switch (resolution.kind) {
		case 'selected_ready':
		case 'auto_single':
			message = `${subscriberCount} subscriber(s) sent through ${resolution.channel.label}`;
			break;
		case 'selected_not_deployed':
			message = `${subscriberCount} subscriber(s) notified in the app only: ${resolution.channel.label} has no active envoy deployed`;
			warningSubject = resolution.channel.name;
			break;
		case 'selected_unpaired':
			message = `${subscriberCount} subscriber(s) notified in the app only: selected delivery channel${resolution.channel ? ` ${resolution.channel.name}` : ''} is not connected`;
			warningSubject = resolution.channel?.name ?? 'Delivery channel';
			break;
		case 'multiple_connected':
			message = `${subscriberCount} subscriber(s) notified in the app only: ${resolution.count} connected envoy channels found — choose one in Configuration`;
			warningSubject = 'Delivery channel';
			break;
		case 'unpaired_envoy':
			message = `${subscriberCount} subscriber(s) notified in the app only: envoy channel is not connected yet`;
			warningSubject = 'Delivery channel';
			break;
		case 'no_envoy':
			message = `${subscriberCount} subscriber(s) notified in the app only: no envoy is deployed on a chat account`;
			break;
	}
	return {
		via,
		logLine: subscriberCount > 0 ? message : null,
		warning:
			subscriberCount > 0 && warningSubject !== null
				? { category: 'delivery', subject: warningSubject, message }
				: null
	};
};
