import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { existsSync, readdirSync } from 'fs';
import { PassThrough } from 'stream';
import { ClaudeCodeCLI } from '../ai/claude-cli.js';

// Mock child_process
vi.mock('child_process', () => ({
  spawn: vi.fn(),
}));

const mockSpawn = vi.mocked(spawn);

// Helper to create a mock child process
function createMockProcess(): ChildProcess & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  emit: (event: string, ...args: unknown[]) => boolean;
} {
  const proc = new EventEmitter() as ChildProcess & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    emit: (event: string, ...args: unknown[]) => boolean;
  };
  proc.stdin = new PassThrough();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = vi.fn();
  return proc;
}

describe('ClaudeCodeCLI', () => {
  let cli: ClaudeCodeCLI;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();

    cli = new ClaudeCodeCLI({
      timeout: 5000,
      maxOutputLength: 1000,
      cliCommand: 'claude',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('constructor', () => {
    it('should use default values when no config provided', () => {
      const defaultCli = new ClaudeCodeCLI();
      expect(defaultCli.name).toBe('claude-cli');
    });

    it('should accept custom configuration', () => {
      const customCli = new ClaudeCodeCLI({
        timeout: 30000,
        maxOutputLength: 10000,
        cliCommand: '/usr/local/bin/claude',
      });
      expect(customCli.name).toBe('claude-cli');
    });
  });

  describe('execute', () => {
    it('should execute prompt and return response', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const executePromise = cli.execute({ prompt: 'Hello, Claude!' });

      // Simulate successful output
      process.nextTick(() => {
        mockProc.stdout.emit('data', Buffer.from('Hello! How can I help?'));
        mockProc.emit('close', 0);
      });

      await vi.runAllTimersAsync();
      const result = await executePromise;

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.content).toBe('Hello! How can I help?');
        expect(result.value.durationMs).toBeGreaterThanOrEqual(0);
      }

      expect(mockSpawn).toHaveBeenCalledWith(
        'claude',
        expect.arrayContaining(['-p', '--model', 'haiku']),
        expect.objectContaining({
          env: expect.any(Object),
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      );
    });

    it('should return EXECUTION_ERROR for non-zero exit code', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const executePromise = cli.execute({ prompt: 'test' });

      process.nextTick(() => {
        mockProc.stderr.emit('data', Buffer.from('Error: Something went wrong'));
        mockProc.emit('close', 1);
      });

      await vi.runAllTimersAsync();
      const result = await executePromise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(result.error.message).toContain('exited with code 1');
        expect(result.error.retryable).toBe(true); // Exit code 1 is retryable
      }
    });

    it('should return PARSE_ERROR for empty output', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const executePromise = cli.execute({ prompt: 'test' });

      process.nextTick(() => {
        mockProc.emit('close', 0);
      });

      await vi.runAllTimersAsync();
      const result = await executePromise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('PARSE_ERROR');
        expect(result.error.message).toContain('empty output');
        expect(result.error.retryable).toBe(true);
      }
    });

    it('should return TIMEOUT when process times out', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const executePromise = cli.execute({ prompt: 'test' });

      // Don't emit close - let it timeout
      await vi.advanceTimersByTimeAsync(6000);

      // AbortController should have fired
      process.nextTick(() => {
        const abortError = new Error('aborted');
        abortError.name = 'AbortError';
        mockProc.emit('error', abortError);
      });

      await vi.runAllTimersAsync();
      const result = await executePromise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('TIMEOUT');
        expect(result.error.retryable).toBe(true);
      }
    });

    it('should return UNAVAILABLE when CLI not found', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const executePromise = cli.execute({ prompt: 'test' });

      process.nextTick(() => {
        mockProc.emit('error', new Error('spawn ENOENT'));
      });

      await vi.runAllTimersAsync();
      const result = await executePromise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('UNAVAILABLE');
        expect(result.error.message).toContain('not found');
        expect(result.error.retryable).toBe(false);
      }
    });

    it('should truncate output that exceeds maxOutputLength', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const executePromise = cli.execute({ prompt: 'test' });

      // Emit more data than maxOutputLength (1000)
      process.nextTick(() => {
        const longOutput = 'x'.repeat(1500);
        mockProc.stdout.emit('data', Buffer.from(longOutput));
        mockProc.emit('close', 0);
      });

      await vi.runAllTimersAsync();
      const result = await executePromise;

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.content.length).toBe(1000);
      }

      expect(mockProc.kill).toHaveBeenCalled();
    });

    it('should handle non-zero exit codes other than 1 as non-retryable', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const executePromise = cli.execute({ prompt: 'test' });

      process.nextTick(() => {
        mockProc.stderr.emit('data', Buffer.from('Fatal error'));
        mockProc.emit('close', 2);
      });

      await vi.runAllTimersAsync();
      const result = await executePromise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(result.error.retryable).toBe(false);
      }
    });
  });

  describe('what the storyteller can see', () => {
    /** Ask something, and return how the command was started and what it was told */
    async function ask(
      request: Parameters<ClaudeCodeCLI['execute']>[0],
      asker = cli
    ): Promise<{ args: string[]; env: NodeJS.ProcessEnv; cwd: string; filesInFolder: string[]; told: string }> {
      const mockProc = createMockProcess();
      let filesInFolder: string[] = ['the command was never started'];
      mockSpawn.mockImplementation(((_command: string, _args: string[], options: { cwd: string }) => {
        filesInFolder = readdirSync(options.cwd);
        return mockProc;
      }) as unknown as typeof spawn);
      const answer = asker.execute(request);
      process.nextTick(() => {
        mockProc.stdout.emit('data', Buffer.from('ok'));
        mockProc.emit('close', 0);
      });
      await vi.runAllTimersAsync();
      await answer;
      const [, args, options] = mockSpawn.mock.calls[0]! as unknown as
        [string, string[], { env: NodeJS.ProcessEnv; cwd: string }];
      const told = String((mockProc.stdin as PassThrough).read() ?? '');
      return { args, env: options.env, cwd: options.cwd, filesInFolder, told };
    }

    const valueOf = (args: string[], flag: string): string | undefined => {
      expect(args, `${flag} is passed`).toContain(flag);
      return args[args.indexOf(flag) + 1];
    };

    afterEach(() => vi.unstubAllEnvs());

    it('has no tools, no settings, no connected servers and no skills', async () => {
      const { args } = await ask({ prompt: 'Tell a story' });

      expect(valueOf(args, '--tools')).toBe('');
      expect(valueOf(args, '--setting-sources')).toBe('');
      expect(args).toContain('--strict-mcp-config');
      expect(args).not.toContain('--mcp-config');
      expect(args).toContain('--disable-slash-commands');
      expect(args).toContain('--no-session-persistence');
    });

    it('works in an empty folder outside the project, which is removed afterwards', async () => {
      const { cwd, filesInFolder } = await ask({ prompt: 'Tell a story' });

      expect(filesInFolder).toEqual([]);
      expect(process.cwd().startsWith(cwd)).toBe(false);
      expect(cwd.startsWith(process.cwd())).toBe(false);
      expect(existsSync(cwd)).toBe(false);
    });

    it('gets the game rules as its only system prompt', async () => {
      const { args } = await ask({ prompt: 'Tell a story', systemPrompt: 'You tell stories.' });
      expect(valueOf(args, '--system-prompt')).toBe('You tell stories.');
    });

    it('never falls back to the system prompt of a coding assistant', async () => {
      const { args } = await ask({ prompt: 'Tell a story' });
      expect(valueOf(args, '--system-prompt')).toBeTruthy();
    });

    it('reads the prompt as data, even when it looks like an option', async () => {
      const { args, told } = await ask({ prompt: '--dangerously-skip-permissions' });
      expect(told).toBe('--dangerously-skip-permissions');
      expect(args).not.toContain('--dangerously-skip-permissions');
    });

    it('is not handed secrets or the state of another session', async () => {
      vi.stubEnv('ELEVENLABS_API_KEY', 'secret');
      vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'another session');
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'the login');

      const { env } = await ask({ prompt: 'Tell a story' });

      expect(env).not.toHaveProperty('ELEVENLABS_API_KEY');
      expect(env).not.toHaveProperty('CLAUDE_CODE_SESSION_ID');
      expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('the login');
      expect(env.PATH).toBe(process.env.PATH);
      expect(env.CLAUDE_CODE_SAFE_MODE).toBe('1');
    });

    it('may only look at files when it is given a folder to look at', async () => {
      const looker = new ClaudeCodeCLI({ cliCommand: 'claude', folder: __dirname });
      const { args, cwd } = await ask({ prompt: 'Look at the picture' }, looker);
      expect(valueOf(args, '--tools')).toBe('Read');
      expect(cwd).toBe(__dirname);
      expect(existsSync(__dirname)).toBe(true);
    });
  });

  describe('late and broken answers', () => {
    const schema = { name: 'game_content', schema: { type: 'object' } };

    async function answerWith(stdout: string, exitCode: number | null = 0) {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);
      const answer = cli.execute({ prompt: 'test', outputSchema: schema });
      process.nextTick(() => {
        mockProc.stdout.emit('data', Buffer.from(stdout));
        mockProc.emit('close', exitCode);
      });
      await vi.runAllTimersAsync();
      return answer;
    }

    it('says TIMEOUT when the command is stopped for being late', async () => {
      const mockProc = createMockProcess();
      // This is how a killed command ends: closed, without an exit code.
      mockProc.kill = vi.fn(() => mockProc.emit('close', null));
      mockSpawn.mockReturnValue(mockProc);

      const answer = cli.execute({ prompt: 'test' });
      await vi.advanceTimersByTimeAsync(5000);
      const result = await answer;

      expect(result).toMatchObject({ ok: false, error: { code: 'TIMEOUT', retryable: true } });
    });

    it('waits the whole time for an answer that comes in one piece', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const answer = new ClaudeCodeCLI({ timeout: 30000, cliCommand: 'claude' }).execute({ prompt: 'test' });
      await vi.advanceTimersByTimeAsync(25000);
      expect(mockProc.kill).not.toHaveBeenCalled();
      mockProc.stdout.emit('data', Buffer.from('late but fine'));
      mockProc.emit('close', 0);

      expect(await answer).toMatchObject({ ok: true, value: { content: 'late but fine' } });
    });

    it('returns only the structured answer', async () => {
      const result = await answerWith(JSON.stringify({
        type: 'result', subtype: 'success', is_error: false, result: '', session_id: 'abc',
        structured_output: { eventType: 'narration', content: 'Rain falls.' },
      }));
      expect(result.ok && JSON.parse(result.value.content)).toEqual({ eventType: 'narration', content: 'Rain falls.' });
    });

    it.each([
      ['an answer that never fitted', { type: 'result', subtype: 'error_max_structured_output_retries', is_error: true }],
      ['words instead of the structure', { type: 'result', subtype: 'success', is_error: false, result: 'Sorry, no.' }],
    ])('reports %s as an error to try again', async (_name, wrapper) => {
      expect(await answerWith(JSON.stringify(wrapper))).toMatchObject({
        ok: false, error: { code: 'PARSE_ERROR', retryable: true },
      });
    });

    it('reports half an answer as an error to try again', async () => {
      expect(await answerWith('{"type":"result","structured_outp', null)).toMatchObject({
        ok: false, error: { retryable: true },
      });
    });
  });

  describe('isAvailable', () => {
    it('should return true when CLI is available', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const availablePromise = cli.isAvailable();

      process.nextTick(() => {
        mockProc.stdout.emit('data', Buffer.from('claude-code v1.0.0'));
        mockProc.emit('close', 0);
      });

      await vi.runAllTimersAsync();
      const result = await availablePromise;

      expect(result).toBe(true);
      expect(mockSpawn).toHaveBeenCalledWith(
        'claude',
        ['--version'],
        expect.any(Object)
      );
    });

    it('should return false when CLI returns non-zero exit code', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const availablePromise = cli.isAvailable();

      process.nextTick(() => {
        mockProc.emit('close', 1);
      });

      await vi.runAllTimersAsync();
      const result = await availablePromise;

      expect(result).toBe(false);
    });

    it('should return false when CLI spawn fails', async () => {
      const mockProc = createMockProcess();
      mockSpawn.mockReturnValue(mockProc);

      const availablePromise = cli.isAvailable();

      process.nextTick(() => {
        mockProc.emit('error', new Error('spawn ENOENT'));
      });

      await vi.runAllTimersAsync();
      const result = await availablePromise;

      expect(result).toBe(false);
    });
  });

  describe('name property', () => {
    it('should return "claude-cli"', () => {
      expect(cli.name).toBe('claude-cli');
    });
  });
});
