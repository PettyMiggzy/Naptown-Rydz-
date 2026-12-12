export function env(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`Missing required secret ${name}`);
  return v;
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
