// Stand-in for the 'cloudflare:workers' module when ResQLinkRoom runs under Node for tests.
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
