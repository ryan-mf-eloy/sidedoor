// OpenAPI 3.1 document for the admin API, generated from specs.js.
import { ROUTES } from './specs.js';
import { toJsonSchema } from '../lib/schema.js';

export function openApiDocument(version) {
  const paths = {};
  for (const [key, spec] of Object.entries(ROUTES)) {
    const [method, pattern] = key.split(' ');
    const names = [...pattern.matchAll(/:(\w+)/g)].map((m) => m[1]);
    const operation = {
      summary: spec.summary,
      operationId: `${method.toLowerCase()}${pattern.replace(/[^a-zA-Z0-9]+(\w)?/g, (_all, c) => (c ? c.toUpperCase() : ''))}`,
      tags: [pattern.split('/')[1]],
      responses: { 200: { description: 'Success' }, default: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
    };
    if (names.length) operation.parameters = names.map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } }));
    if (spec.body && Object.keys(spec.body.properties || {}).length) operation.requestBody = { content: { 'application/json': { schema: toJsonSchema(spec.body) } } };
    (paths[pattern.replace(/:(\w+)/g, '{$1}')] ||= {})[method.toLowerCase()] = operation;
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Sidegate admin API', version, description: 'Local administration of webhooks, mocks and captured traffic.' },
    servers: [{ url: '/__sd/api/v1' }],
    paths,
    components: { schemas: { Error: { type: 'object', properties: { error: { type: 'string' }, code: { type: 'string' }, fields: { type: 'object', additionalProperties: { type: 'string' } } }, required: ['error', 'code'] } } },
  };
}
