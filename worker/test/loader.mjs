// node --no-warnings --import ./worker/test/loader.mjs : maps 'cloudflare:workers' to cf-stub.mjs.
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === 'cloudflare:workers') {
    return { url: ${JSON.stringify(new URL('./cf-stub.mjs', import.meta.url).href)}, shortCircuit: true };
  }
  return next(spec, ctx);
}
`));
