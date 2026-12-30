// Ready-made requests that show what the tools can do together.
const args = (properties, required = []) => ({ type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([k, description]) => [k, { type: 'string', description }])), required });

export const PROMPTS = [
  {
    name: 'debug_webhook', title: 'Find out why a webhook failed', description: 'Finds the latest failure and proposes a fix',
    args: args({ endpoint: 'Name or slug of the webhook' }, ['endpoint']),
    text: ({ endpoint }) => `Find the endpoint "${endpoint}" in Sidegate and look at its latest failed requests (statuses 4xx and 5xx, and outcomes unauthorized, rate_limited and forward_failed). Say in which step the latest one failed: authentication, signature, rate limit, rule or forwarding. Explain the cause in plain words and propose the smallest fix. Do not change anything before I agree.`,
  },
  {
    name: 'test_webhook_handler', title: 'Test my webhook handler', description: 'Sends signed events to a local server and checks the answers',
    args: args({ endpoint: 'Name or slug of the webhook', url: 'Address of my handler, for example http://localhost:3000/webhook', events: 'Events to send, for example payment.succeeded' }, ['endpoint', 'url']),
    text: ({ endpoint, url, events }) => `Test the webhook handler at ${url} using the Sidegate endpoint "${endpoint}"${events ? ` with these events: ${events}` : ''}. Send the events straight to that address: give it as target together with the endpoint, whose secret signs them. If they come back as not signed, tell me the secret is missing and give me the link to type it. Send each event with a valid signature, then the same event twice, then one with a wrong signature. Report what the handler answered, whether duplicates were handled, and whether the bad signature was refused.`,
  },
  {
    name: 'write_tests', title: 'Write end-to-end tests', description: 'Plans, writes and runs tests of an API or a flow',
    args: args({ subject: 'What to test: a flow, an endpoint, a description or an OpenAPI document', url: 'Address of the app, for example http://localhost:3000' }, ['subject']),
    text: ({ subject, url }) => `Write end-to-end tests in Sidegate for the following${url ? `, running at ${url}` : ''}. First look at the existing tests, webhooks and mocks. Then show me a short plan: the main path, the errors that matter, what happens when another service fails (use a mock for it), and repeated or badly signed events where there are webhooks. After I confirm, keep addresses in a test environment, write the tests with save_test, run them with run_tests, and tell me for every failure whether the test or the app is wrong. Do not weaken a check to make it pass.\n\n${subject}`,
  },
  {
    name: 'build_workflow', title: 'Put a flow on a canvas', description: 'Connects tests in the order of a real flow, with what happens when one fails',
    args: args({ flow: 'What happens, from beginning to end, for example: an order is placed, paid and refunded' }, ['flow']),
    text: ({ flow }) => `Build a workflow in Sidegate for the flow below. First look at the existing tests, webhooks, mocks and workflows. Then show me the order as a short list: which test runs after which, what each hands on to the next (a value it saves), and what should run when one fails. After I confirm, write the tests that are missing with save_test, small enough that each says one thing, connect them with save_workflow, run it with run_workflow, and tell me what happened, with the address where I can see it on the canvas.\n\n${flow}`,
  },
  {
    name: 'create_mock_from_docs', title: 'Create a mock from documentation', description: 'Plans and creates mocks for an API',
    args: args({ documentation: 'Documentation, an OpenAPI document, or a description' }, ['documentation']),
    text: ({ documentation }) => `Plan Sidegate mocks for the API below. List each route with its success and error scenarios and the rule that selects each one, and show me the plan. After I confirm, create them and check every scenario with send_test_event.\n\n${documentation}`,
  },
  {
    name: 'setup_signature_verification', title: 'Verify signatures of a provider', description: 'Turns on signature checks and tests them',
    args: args({ endpoint: 'Name or slug of the webhook', provider: 'For example stripe, github or mercadopago' }, ['endpoint', 'provider']),
    text: ({ endpoint, provider }) => `Turn on signature checks for the Sidegate endpoint "${endpoint}" with provider ${provider}. I will type the secret in Sidegate myself: give me the link and wait. Then send one correctly signed and one unsigned test event and confirm the first is accepted and the second refused.`,
  },
  {
    name: 'investigate_delivery', title: 'Why did a callback fail?', description: 'Explains the last failed callback of a mock',
    args: args({ endpoint: 'Name or slug of the mock' }, ['endpoint']),
    text: ({ endpoint }) => `Look at the latest callback runs of the Sidegate mock "${endpoint}". For the last one with failures, explain each attempt, whether trying again could help, and what to change in the destination or the retry settings.`,
  },
  {
    name: 'review_before_exposing', title: 'Check before going public', description: 'Lists what would be reachable without protection',
    args: args({}),
    text: () => 'Before I turn on public access in Sidegate, list every endpoint that would become reachable and mark those without authentication, signature checks or a rate limit. Recommend what to protect first. Do not turn public access on yourself.',
  },
];
