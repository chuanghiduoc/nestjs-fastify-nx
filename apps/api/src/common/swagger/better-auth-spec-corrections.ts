import { z } from 'zod';
import { ORGANIZATION_RESULTS } from './better-auth-organization-results';

type JsonSchema = {
  properties?: Record<string, unknown>;
  required?: string[];
  allOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
};

interface Parameter {
  name?: string;
  in?: string;
  required?: boolean;
  schema?: unknown;
}

interface Operation {
  parameters?: Parameter[];
  requestBody?: { required?: boolean };
  responses?: Record<
    string,
    { description?: string; content?: Record<string, { schema?: Record<string, unknown> }> }
  >;
}

export interface AuthEndpoint {
  readonly path?: string;
  readonly options?: {
    readonly method?: string | readonly string[];
    readonly query?: z.ZodType;
    readonly body?: z.ZodType;
  };
}

export type AuthPaths = Record<string, unknown>;

const JSON_MEDIA_TYPE = 'application/json';
const GET_SESSION_PATH = '/get-session';
const DELETE_ORGANIZATION_PATH = '/organization/delete';
const ORGANIZATION_SCHEMA = { $ref: '#/components/schemas/Organization' } as const;
const NULLABLE_RESULTS = [
  ['post', '/organization/set-active'],
  ['post', '/organization/set-active-team'],
  ['get', '/organization/get-organization'],
  ['get', '/organization/get-full-organization'],
] as const;

export function correctAuthSpec(
  paths: AuthPaths,
  endpoints: readonly AuthEndpoint[],
  options: { readonly deferSessionRefresh: boolean },
): void {
  for (const endpoint of endpoints) alignWithEndpoint(paths, endpoint);

  for (const [method, path] of NULLABLE_RESULTS) {
    replaceResult(operationAt(paths, path, method), (schema) => ({
      nullable: true,
      allOf: [{ $ref: schema['$ref'] }],
    }));
  }
  replaceResult(operationAt(paths, DELETE_ORGANIZATION_PATH, 'post'), () => ORGANIZATION_SCHEMA);
  for (const [method, path, schema] of ORGANIZATION_RESULTS) {
    addResult(operationAt(paths, path, method), schema);
  }

  if (!options.deferSessionRefresh) {
    delete (paths[GET_SESSION_PATH] as Record<string, unknown> | undefined)?.['post'];
  }
}

function operationAt(paths: AuthPaths, path: string, method: string): Operation | undefined {
  return (paths[path] as Record<string, Operation> | undefined)?.[method];
}

function alignWithEndpoint(paths: AuthPaths, { path, options }: AuthEndpoint): void {
  if (!path || !options) return;
  const documentedPath = path.replace(/:([^/]+)/g, '{$1}');
  for (const method of [options.method ?? []].flat()) {
    const operation = operationAt(paths, documentedPath, method.toLowerCase());
    if (!operation) continue;
    if (options.query) alignQuery(operation, options.query);
    if (options.body && operation.requestBody && !options.body.safeParse(undefined).success) {
      operation.requestBody.required = true;
    }
  }
}

function alignQuery(operation: Operation, query: z.ZodType): void {
  const schema = z.toJSONSchema(query, {
    io: 'input',
    target: 'openapi-3.0',
    unrepresentable: 'any',
  }) as JsonSchema;
  const required = requiredProperties(schema);
  const parameters = operation.parameters ?? [];
  const documented = new Set(
    parameters.filter((parameter) => parameter.in === 'query').map((parameter) => parameter.name),
  );
  const missing = [...collectProperties(schema)]
    .filter(([name]) => !documented.has(name))
    .map(([name, property]) => ({ name, in: 'query', schema: property }));

  operation.parameters = [...parameters, ...missing].map((parameter) =>
    parameter.in === 'query' && parameter.name !== undefined && required.has(parameter.name)
      ? { ...parameter, required: true }
      : parameter,
  );
}

function branchesOf(schema: JsonSchema): JsonSchema[] {
  return [...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
}

function collectProperties(schema: JsonSchema): Map<string, unknown> {
  return new Map([
    ...Object.entries(schema.properties ?? {}),
    ...branchesOf(schema).flatMap((branch) => [...collectProperties(branch)]),
  ]);
}

function requiredProperties(schema: JsonSchema): Set<string> {
  return new Set([
    ...(schema.required ?? []),
    ...(schema.allOf ?? []).flatMap((branch) => [...requiredProperties(branch)]),
  ]);
}

function addResult(operation: Operation | undefined, schema: Record<string, unknown>): void {
  if (!operation) return;
  operation.responses = {
    ...operation.responses,
    '200': { description: 'Success', content: { [JSON_MEDIA_TYPE]: { schema } } },
  };
}

function replaceResult(
  operation: Operation | undefined,
  replace: (schema: Record<string, unknown>) => Record<string, unknown>,
): void {
  const content = operation?.responses?.['200']?.content?.[JSON_MEDIA_TYPE];
  if (content?.schema) content.schema = replace(content.schema);
}
