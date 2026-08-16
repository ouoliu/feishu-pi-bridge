/**
 * PiAdapter 鈥��� 瀹炵幇 AgentAdapter 鎺ュ彛锛屼娇鐢��� pi SDK
 *
 * 璁捐���＄洰鏍囷細
 * - 鎻掑叆 feishu-claude-code-bridge 鐨勫畬鏁村熀纭���璁炬柦
 * - 娴佸紡杈撳嚭锛坧i 杈圭敓鎴愯竟鎺ㄩ���佷簨浠讹級
 * - 鏀���鎸佷腑鏂���锛���/stop 鍛戒护锛���
 */

import {
  AuthStorage,
  ModelRegistry,
  SessionManager,
  createAgentSession,
  type AgentSession,
} from '@earendil-works/pi-coding-agent';
import type {
  AgentAdapter,
  AgentEvent,
  AgentRun,
  AgentRunOptions,
} from '../agent/types.js';

/**
 * 寮傛���ラ槦鍒��� 鈥��� push 鍜��� shift 鍙���浠ヨ法 async 涓婁笅鏂囧伐浣���
 */
class AsyncQueue<T> {
  private items: T[] = [];
  private pendingResolve: ((value: IteratorResult<T>) => void) | null = null;
  private closed = false;

  push(item: T): void {
    if (this.closed) return;
    if (this.pendingResolve) {
      const r = this.pendingResolve;
      this.pendingResolve = null;
      r({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  close(): void {
    this.closed = true;
    if (this.pendingResolve) {
      this.pendingResolve({ value: undefined, done: true });
      this.pendingResolve = null;
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.items.length > 0) {
          return Promise.resolve({ value: this.items.shift()!, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => {
          this.pendingResolve = resolve;
        });
      },
    };
  }
}

export class PiAdapter implements AgentAdapter {
  readonly id = 'pi';
  readonly displayName = 'Pi Agent';

  async isAvailable(): Promise<boolean> {
    try {
      const auth = AuthStorage.create();
      const reg = ModelRegistry.create(auth);
      const avail = await reg.getAvailable();
      return avail.length > 0;
    } catch {
      return false;
    }
  }

  run(opts: AgentRunOptions): AgentRun {
    let session: AgentSession | null = null;
    let abortRequested = false;
    const abortHandlers: Array<() => void> = [];

    const requestAbort = () => {
      abortRequested = true;
      for (const h of abortHandlers) h();
      if (session) {
        session.abort().catch(() => {});
      }
    };

    const events = this.createEventStream(opts, {
      onAbort: (handler) => abortHandlers.push(handler),
      getSession: () => session,
      setSession: (s) => { session = s; },
      isAborted: () => abortRequested,
    });

    return {
      events,
      async stop() {
        requestAbort();
      },
      async waitForExit(_timeoutMs: number): Promise<boolean> {
        return true;
      },
    };
  }

  private async *createEventStream(
    opts: AgentRunOptions,
    ctx: {
      onAbort: (h: () => void) => void;
      getSession: () => AgentSession | null;
      setSession: (s: AgentSession) => void;
      isAborted: () => boolean;
    },
  ): AsyncGenerator<AgentEvent> {
    let capturedSessionId: string | undefined;

    try {
      // 1. 鍒濆���嬪寲 pi session锛堜娇鐢ㄦ寔涔呭寲 session 鏂囦欢淇濇寔瀵硅瘽璁板繂锛���
      const auth = AuthStorage.create();
      const reg = ModelRegistry.create(auth);

      // 浣跨敤鎸佷箙鍖��� session 鏂囦欢淇濇寔瀵硅瘽璁板繂
      let sm: SessionManager;
      if (opts.sessionId) {
        // opts.sessionId 瀛樼殑鏄��� session 鏂囦欢璺���寰���
        try {
          sm = SessionManager.open(opts.sessionId);
          console.error(`  浼氳瘽鎭㈠������: ${opts.sessionId.slice(-20)}`);
        } catch {
          // 鏂囦欢涓嶅瓨鍦ㄦ垨鏃犳硶鎵撳紑锛屽垱寤烘柊鐨���
          sm = SessionManager.create(opts.cwd ?? process.cwd());
        }
      } else {
        sm = SessionManager.create(opts.cwd ?? process.cwd());
      }

      const result = await createAgentSession({
        sessionManager: sm,
        authStorage: auth,
        modelRegistry: reg,
        cwd: opts.cwd,
        tools: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'],
      });

      const session = result.session;
      ctx.setSession(session);

      // 鑾峰彇 session 鏂囦欢璺���寰勶紙鐢ㄤ簬鍚庣画鎭㈠���嶅���硅瘽璁板繂锛���
      const sessionFile = sm.getSessionFile();
      capturedSessionId = sessionFile ?? session.sessionId;

      // 鍙戝嚭 system 浜嬩欢锛坆ridge 鐢ㄥ畠璁板綍 sessionFile 璺���寰勶級
      yield { type: 'system', sessionId: capturedSessionId };

      // 2. 鍒涘缓浜嬩欢闃熷垪锛岃���㈤槄 pi 浜嬩欢
      const queue = new AsyncQueue<AgentEvent>();

      const unsub = session.subscribe((evt) => {
        if (ctx.isAborted()) return;

        switch (evt.type) {
          case 'message_update': {
            const ae = evt.assistantMessageEvent;
            // 鏂囨湰澧為噺
            if (ae.type === 'text_delta' && ae.delta) {
              queue.push({ type: 'text', delta: ae.delta });
            }
            // 鎬濊���冭繃绋嬪���為噺
            if (ae.type === 'thinking_delta' && ae.delta) {
              queue.push({ type: 'thinking', delta: ae.delta });
            }
            break;
          }
          case 'tool_execution_start': {
            // 宸ュ叿璋冪敤寮���濮���
            queue.push({
              type: 'tool_use',
              id: evt.toolCallId,
              name: evt.toolName,
              input: evt.args,
            });
            break;
          }
          case 'tool_execution_end': {
            // 宸ュ叿璋冪敤缁撴潫
            const output = evt.isError
              ? `Error: ${JSON.stringify(evt.result)}`
              : typeof evt.result === 'string'
                ? evt.result
                : JSON.stringify(evt.result);
            queue.push({
              type: 'tool_result',
              id: evt.toolCallId,
              output,
              isError: evt.isError ?? false,
            });
            break;
          }
        }
      });

      // 3. 鏋勫缓 prompt 閫夐」锛堝惈鍥剧墖锛���
      let promptText = opts.prompt;
      let promptImages: Array<{ type: string; source: { type: string; mediaType: string; data: string } }> | undefined;
      
      if (opts.images && opts.images.length > 0) {
        promptImages = [];
        const { readFileSync } = await import('node:fs');
        for (const imgPath of opts.images.slice(0, 3)) {
          try {
            const buf = readFileSync(imgPath);
            const ext = imgPath.toLowerCase().endsWith('.png') ? 'png' : 'jpeg';
            const b64 = buf.toString('base64');
            promptImages.push({ type: 'image', source: { type: 'base64', mediaType: `image/${ext}`, data: b64 } });
          } catch {}
        }
      }

      const promptPromise = session.prompt(promptText, { images: promptImages }).catch((err: Error) => {
        if (!ctx.isAborted()) {
          queue.push({ type: 'error', message: err.message });
        }
      });

      // 鍏抽敭淇���澶嶏細prompt 缁撴潫鍚庡繀椤��� close queue锛���
      // 鍚﹀垯 for-await 浼氭案杩滅瓑寰咃紝鍚庣画鐨��� prompt 涔熶細琚���涓茶���岄樆濉炪������
      promptPromise.finally(() => {
        queue.close();
      });

      // 4. 浠庨槦鍒��� yield 浜嬩欢锛堟祦寮忚緭鍑猴級
      for await (const event of queue) {
        yield event;
      }

      // 5. 绛夊緟 prompt 瀹屾垚
      await promptPromise;

      // 6. 瀹屾垚 鈥��� 鍙戝嚭 sessionFile 璺���寰勪緵涓婂眰淇濆瓨
      if (!ctx.isAborted()) {
        yield { type: 'done', sessionId: capturedSessionId };
      }

      unsub();

    } catch (err) {
      if (!ctx.isAborted()) {
        yield { type: 'error', message: (err as Error).message };
      }
    }
  }
}
