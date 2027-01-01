import assert from 'node:assert/strict';

type Schema = Record<string, any>;
type Description = { paths: Record<string, Record<string, Schema>>; components: { schemas: Record<string, Schema> } };

/** What is wrong with an answer according to the description of the API, so the generated apps can rely on it. */
function problems(value: any, schema: Schema, spec: Description, at: string): string[] {
  if (schema.$ref) return problems(value, spec.components.schemas[schema.$ref.split('/').at(-1)]!, spec, at);
  const choices = schema.anyOf ?? schema.oneOf;
  if (choices) {
    const results = choices.map((choice: Schema) => problems(value, choice, spec, at)) as string[][];
    return results.sort((a, b) => a.length - b.length)[0]!;
  }
  if (schema.enum && !schema.enum.includes(value)) return [`${at} is ${JSON.stringify(value)}`];
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) && schema.type === 'integer' ? 'integer' : typeof value;
  if (schema.type && schema.type !== type) return [`${at} is ${type}, not ${schema.type}`];
  if (type === 'array') return value.flatMap((v: any, i: number) => problems(v, schema.items, spec, `${at}[${i}]`));
  if (type !== 'object' || !schema.properties) return [];
  return [
    ...schema.required.filter((k: string) => !(k in value)).map((k: string) => `${at}.${k} is missing`),
    ...Object.entries(value).flatMap(([k, v]) => (schema.properties[k] ? problems(v, schema.properties[k], spec, `${at}.${k}`) : [`${at}.${k} is not described`])),
  ];
}

export function checkAnswer(spec: Description, method: string, url: string, body: unknown) {
  const parts = url.split('?')[0]!.split('/');
  const [path, route] = Object.entries(spec.paths).filter(([p, methods]) => {
    const wanted = p.split('/');
    return methods[method.toLowerCase()] && wanted.length === parts.length && wanted.every((w, i) => w === parts[i] || w.startsWith('{'));
  }).sort(([a], [b]) => a.split('{').length - b.split('{').length)[0] ?? [];
  if (!route) return;
  const answer = Object.entries(route[method.toLowerCase()]!.responses).find(([status]) => status.startsWith('2'))?.[1] as Schema;
  const schema = answer?.content?.['application/json']?.schema;
  if (schema) assert.deepEqual(problems(body, schema, spec, 'answer'), [], `${method} ${path}`);
}
