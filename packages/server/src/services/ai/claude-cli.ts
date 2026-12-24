/**
 * Claude Code CLI Provider
 *
 * AI provider implementation that uses the Claude CLI via subprocess.
 *
 * The command is a coding assistant with access to the computer it runs on.
 * Here it only has to write, so it starts in an empty folder, without tools,
 * settings or instructions of its own, and reads the prompt from its input.
 */

import { spawn, execSync } from 'child_process';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Result, Ok, Err } from '@reckoning/shared';
import type { AIProvider, AIRequest, AIResponse, AIError } from './types.js';

// =============================================================================
// Path Detection
// =============================================================================

/**
 * Find the claude CLI binary by checking common install locations
 */
function findClaudeCLI(): string {
  const home = process.env.HOME || '/home/admin';

  // Common installation paths in order of preference
  const searchPaths = [
    `${home}/.local/bin/claude`,      // Bash installer (official)
    `${home}/.npm-global/bin/claude`, // npm global
    '/usr/local/bin/claude',          // System-wide
  ];

  // Check each path
  for (const path of searchPaths) {
    if (existsSync(path)) {
      console.log(`[ClaudeCLI] Found CLI at: ${path}`);
      return path;
    }
  }

  // Try `which claude` as fallback
  try {
    const result = execSync('which claude', { encoding: 'utf-8' }).trim();
    if (result) {
      console.log(`[ClaudeCLI] Found CLI via which: ${result}`);
      return result;
    }
  } catch {
    // which failed, continue to default
  }

  // Fall back to PATH resolution
  console.log('[ClaudeCLI] CLI not found in common paths, falling back to PATH resolution');
  return 'claude';
}

// =============================================================================
// Configuration
// =============================================================================

/**
 * Configuration options for ClaudeCodeCLI
 */
export interface ClaudeCLIConfig {
  /** Timeout for CLI execution in milliseconds (default: 30000) */
  timeout?: number;
  /** Maximum output length before truncation (default: 50000) */
  maxOutputLength?: number;
  /** CLI command to execute (auto-detected if not provided) */
  cliCommand?: string;
  /** Model to use (default: 'haiku' for speed) */
  model?: string;
  /** Let the model look at the files in this folder. Without it, it sees no files. */
  folder?: string;
}

type RequiredConfig = Required<Omit<ClaudeCLIConfig, 'folder'>> & Pick<ClaudeCLIConfig, 'folder'>;

// Detect CLI path once at module load
const detectedCliPath = findClaudeCLI();

const DEFAULT_CONFIG: RequiredConfig = {
  timeout: 30000, // 30 seconds - haiku is fast
  maxOutputLength: 50000,
  cliCommand: detectedCliPath,
  model: 'haiku', // Fast model for generation
};

/** Said when a request brings no system prompt, so that the coding assistant's own is never used */
const DEFAULT_SYSTEM_PROMPT =
  'You write content for a tabletop role-playing game. Use only what the prompt tells you.';

/**
 * What the command needs from the environment: to run, to reach the network and to log in.
 * Anything else, such as the keys of other services, stays with the server.
 */
const PASSED_ON = new RegExp(`^(${[
  'PATH', 'PATHEXT', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_\\w+', 'TZ', 'TMPDIR', 'TEMP', 'TMP', 'XDG_\\w+',
  'SYSTEMROOT', 'COMSPEC', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'HTTPS?_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_\\w+',
  'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_\\w+',
  'ANTHROPIC_\\w+', 'AWS_\\w+', 'GOOGLE_\\w+', 'CLOUD_ML_REGION', 'VERTEX_\\w+',
].join('|')})$`, 'i');

function commandEnvironment(): NodeJS.ProcessEnv {
  const passedOn = Object.entries(process.env).filter(([name]) => PASSED_ON.test(name));
  return {
    ...Object.fromEntries(passedOn),
    // Also turns off hooks, plugins and memory, in versions that know it
    CLAUDE_CODE_SAFE_MODE: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  };
}

// =============================================================================
// Subprocess Result
// =============================================================================

interface SubprocessResult {
  stdout: string;
  stderr: string;
  /** Null when the command was stopped before it ended */
  exitCode: number | null;
  timedOut: boolean;
}

/** The parts of the JSON envelope around an answer that matter here */
interface AnswerEnvelope {
  type?: unknown;
  is_error?: unknown;
  result?: unknown;
  structured_output?: unknown;
}

function parseEnvelope(stdout: string): AnswerEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

// =============================================================================
// ClaudeCodeCLI Implementation
// =============================================================================

/**
 * AI provider that executes prompts via the Claude CLI
 *
 * @example
 * ```typescript
 * const cli = new ClaudeCodeCLI({ timeout: 30000 });
 *
 * if (await cli.isAvailable()) {
 *   const result = await cli.execute({ prompt: 'Hello!' });
 *   if (result.ok) {
 *     console.log(result.value.content);
 *   }
 * }
 * ```
 */
export class ClaudeCodeCLI implements AIProvider {
  readonly name = 'claude-cli';
  private config: RequiredConfig;

  constructor(config?: ClaudeCLIConfig) {
    this.config = {
      ...DEFAULT_CONFIG,
      ...config,
    };
  }

  /**
   * Execute a prompt via the Claude CLI
   *
   * Spawns a subprocess running `claude -p`, gives it the prompt and captures the output.
   * Handles timeouts, output truncation, and error mapping.
   */
  async execute(request: AIRequest): Promise<Result<AIResponse, AIError>> {
    const startTime = Date.now();
    console.log(`[ClaudeCLI] Executing prompt (${request.prompt.length} chars) with model: ${this.config.model}`);
    console.log('[ClaudeCLI] ─────────────────── PROMPT START ───────────────────');
    console.log(request.prompt);
    console.log('[ClaudeCLI] ─────────────────── PROMPT END ─────────────────────');

    try {
      const result = await this.spawnClaude(this.buildArgs(request), request.prompt);

      const durationMs = Date.now() - startTime;

      if (result.timedOut) {
        console.error(`[ClaudeCLI] Timed out after ${durationMs}ms (limit: ${this.config.timeout}ms)`);
        return Err({
          code: 'TIMEOUT',
          message: `The storyteller took longer than ${this.config.timeout / 1000} seconds to answer.`,
          retryable: true,
        });
      }

      const envelope = request.outputSchema ? parseEnvelope(result.stdout) : null;

      if (result.exitCode !== 0) {
        // With JSON output the reason is in the answer, not in stderr.
        const reason = typeof envelope?.result === 'string' ? envelope.result : result.stderr;
        console.error(`[ClaudeCLI] Failed with exit code ${result.exitCode} after ${durationMs}ms: ${reason}`);
        return Err({
          code: 'EXECUTION_ERROR',
          message: `Claude CLI exited with code ${result.exitCode}: ${reason}`,
          // Exit code 1 is often transient, and so is being stopped from outside
          retryable: result.exitCode === 1 || result.exitCode === null,
        });
      }

      let content = result.stdout.trim();

      if (content && request.outputSchema) {
        const answer = envelope?.type === 'result' ? envelope.structured_output : envelope;
        if (typeof answer !== 'object' || answer === null || envelope?.is_error === true) {
          console.error(`[ClaudeCLI] No answer in the form of "${request.outputSchema.name}" after ${durationMs}ms`);
          return Err({
            code: 'PARSE_ERROR',
            message: "The storyteller's answer could not be read.",
            retryable: true,
          });
        }
        content = JSON.stringify(answer);
      }

      if (!content) {
        console.error(`[ClaudeCLI] Empty output after ${durationMs}ms`);
        return Err({
          code: 'PARSE_ERROR',
          message: 'Claude CLI returned empty output',
          retryable: true,
        });
      }

      console.log(`[ClaudeCLI] Success after ${durationMs}ms (${content.length} chars)`);
      console.log('[ClaudeCLI] ─────────────────── RESPONSE START ─────────────────');
      console.log(content);
      console.log('[ClaudeCLI] ─────────────────── RESPONSE END ───────────────────');
      return Ok({
        content,
        durationMs,
      });
    } catch (error) {
      if (error instanceof Error) {
        if (
          error.message.includes('ENOENT') ||
          error.message.includes('not found')
        ) {
          return Err({
            code: 'UNAVAILABLE',
            message: `Claude CLI not found: ${this.config.cliCommand}`,
            retryable: false,
          });
        }
      }

      return Err({
        code: 'EXECUTION_ERROR',
        message: error instanceof Error ? error.message : 'Unknown error',
        retryable: false,
      });
    }
  }

  /**
   * Check if the Claude CLI is available
   *
   * Runs `claude --version` to verify the CLI is installed and executable.
   */
  async isAvailable(): Promise<boolean> {
    try {
      const result = await this.spawnClaude(['--version']);
      return result.exitCode === 0;
    } catch {
      return false;
    }
  }

  /**
   * The arguments that make the command a writer and nothing else
   */
  private buildArgs({ systemPrompt, outputSchema }: AIRequest): string[] {
    const args = [
      '-p',
      '--model', this.config.model,
      '--system-prompt', systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
      '--tools', this.config.folder ? 'Read' : '',
      '--setting-sources', '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--no-session-persistence',
    ];
    if (outputSchema) {
      args.push('--output-format', 'json', '--json-schema', JSON.stringify(outputSchema.schema));
    }
    return args;
  }

  /**
   * Run the Claude CLI
   *
   * @param args - Arguments for the command
   * @param input - What the command reads, which it never takes for an option
   * @returns Subprocess result with stdout, stderr, and exit code
   */
  private async spawnClaude(args: string[], input = ''): Promise<SubprocessResult> {
    const { cliCommand, folder, maxOutputLength, timeout } = this.config;
    const workingFolder = folder ?? mkdtempSync(join(tmpdir(), 'reckoning-storyteller-'));
    try {
      return await new Promise((resolve, reject) => {
        const proc = spawn(cliCommand, args, {
          cwd: workingFolder,
          env: commandEnvironment(),
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        let stdout = '';
        let stderr = '';

        const lateness = setTimeout(() => {
          resolve({ stdout, stderr, exitCode: null, timedOut: true });
          proc.kill();
        }, timeout);

        proc.stdout.on('data', (data: Buffer) => {
          if (stdout.length >= maxOutputLength) return;
          stdout += data.toString();
          if (stdout.length > maxOutputLength) {
            stdout = stdout.slice(0, maxOutputLength);
            proc.kill();
          }
        });

        proc.stderr.on('data', (data: Buffer) => {
          stderr += data.toString();
        });

        proc.on('close', (exitCode: number | null) => {
          clearTimeout(lateness);
          resolve({ stdout, stderr, exitCode, timedOut: false });
        });

        proc.on('error', (err: Error) => {
          console.error(`[ClaudeCLI] Spawn error: ${err.message}`);
          clearTimeout(lateness);
          reject(err);
        });

        // A command that ends early closes its input. How it ended says why.
        proc.stdin.on('error', () => {});
        proc.stdin.end(input);
      });
    } finally {
      if (!folder) rmSync(workingFolder, { recursive: true, force: true });
    }
  }
}
