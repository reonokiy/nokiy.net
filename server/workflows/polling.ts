import * as restate from '@restatedev/restate-sdk'

export interface PollInput {
  generation: number
  intervalMinutes: number
}

export function clampPollMinutes(raw: number | undefined, fallback: number): number {
  return Math.min(1440, Math.max(1, Math.trunc(raw ?? fallback)))
}

export function createPollingHandlers<TResult extends Record<string, unknown>>(options: {
  getSelf: () => restate.VirtualObjectDefinition<string, { poll: (ctx: restate.ObjectContext, input: PollInput) => Promise<unknown> }>
  defaultIntervalMinutes: number
  onPoll: (ctx: restate.ObjectContext) => Promise<TResult>
}) {
  return {
    startPolling: async (ctx: restate.ObjectContext, input?: { intervalMinutes?: number }) => {
      const intervalMinutes = clampPollMinutes(input?.intervalMinutes, options.defaultIntervalMinutes)
      const nextGen = (await ctx.get<number>('pollGeneration') ?? 0) + 1
      ctx.set('pollGeneration', nextGen)
      ctx.set('pollIntervalMinutes', intervalMinutes)

      ctx.objectSendClient(options.getSelf(), ctx.key).poll(
        { generation: nextGen, intervalMinutes },
        restate.rpc.sendOpts({ delay: { seconds: 5 } }),
      )
      return { generation: nextGen, intervalMinutes }
    },

    stopPolling: async (ctx: restate.ObjectContext) => {
      const nextGen = (await ctx.get<number>('pollGeneration') ?? 0) + 1
      ctx.set('pollGeneration', nextGen)
      return { stopped: true, generation: nextGen }
    },

    poll: async (ctx: restate.ObjectContext, input: PollInput) => {
      const activeGen = await ctx.get<number>('pollGeneration')
      if (activeGen !== input.generation)
        return { cancelled: true }

      const result = await options.onPoll(ctx)
      const intervalMinutes = clampPollMinutes(input.intervalMinutes, options.defaultIntervalMinutes)
      ctx.objectSendClient(options.getSelf(), ctx.key).poll(
        { generation: input.generation, intervalMinutes },
        restate.rpc.sendOpts({ delay: { minutes: intervalMinutes } }),
      )
      return { polled: true, ...result }
    },
  }
}
