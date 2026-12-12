import { supabase } from './supabase';

/** Call a database RPC; throws an Error whose message is the server's error code. */
export async function rpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args as never);
  if (error) throw new Error(error.details ? `${error.message}: ${error.details}` : error.message);
  return data as T;
}

/** Call an Edge Function with the user's session; throws with the function's error text. */
export async function fn<T = unknown>(name: string, body?: unknown): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body: body as never });
  if (error) {
    let msg = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) msg = (await ctx.json())?.error ?? msg;
    } catch { /* keep default */ }
    throw new Error(msg);
  }
  return data as T;
}
