import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class HeartbellApi implements ICredentialType {
	name = 'heartbellApi';

	displayName = 'Heartbell API';

	icon: Icon = { light: 'file:../icons/heartbell.svg', dark: 'file:../icons/heartbell.dark.svg' };

	documentationUrl = 'https://heartbell.dev/llms.txt';

	properties: INodeProperties[] = [
		{
			displayName: 'Account Token',
			name: 'token',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			description:
				'Your account token (hb_...). Leave empty to start without an account: the first Create or Update Check makes one and returns its token once. Save it here: without it, every run makes a new account.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://heartbell.dev',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.token}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/v1/account',
			method: 'GET',
		},
	};
}
