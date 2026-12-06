import type { ProjectId, ProjectScript } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export interface ProjectSetupScriptRunnerResultNoScript {
  readonly status: "no-script";
}

export interface ProjectSetupScriptRunnerResultStarted {
  readonly status: "started";
  readonly scriptId: string;
  readonly scriptName: string;
  readonly scriptCommand: string;
  readonly terminalId: string;
  readonly cwd: string;
  readonly async: boolean;
  readonly completion?: Effect.Effect<ProjectSetupScriptCompletion>;
  readonly commandWritten?: Effect.Effect<boolean>;
}

export interface ProjectSetupScriptCompletion {
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly skipped?: true;
}

export interface ProjectSetupScriptOutputLine {
  readonly line: string;
}

export interface ProjectSetupScriptRunnerResultSkippedForLink {
  readonly status: "skipped-for-link";
}

export type ProjectSetupScriptRunnerResult =
  | ProjectSetupScriptRunnerResultNoScript
  | ProjectSetupScriptRunnerResultSkippedForLink
  | ProjectSetupScriptRunnerResultStarted;

export interface ProjectSetupScriptRunnerInput {
  readonly threadId: string;
  readonly projectId?: string;
  readonly projectCwd?: string;
  readonly worktreePath: string;
  readonly trigger?: "setup" | "settle";
  readonly observeCompletion?:
    | {
        readonly onOutputLine?: (line: string) => Effect.Effect<void>;
      }
    | undefined;
  readonly canWriteCommand?: Effect.Effect<boolean>;
  readonly project?: {
    readonly id: ProjectId;
    readonly workspaceRoot: string;
    readonly scripts: ReadonlyArray<ProjectScript>;
  };
  readonly onOutputLine?: (line: ProjectSetupScriptOutputLine) => Effect.Effect<void>;
}

export class ProjectSetupScriptRunner extends Context.Service<
  ProjectSetupScriptRunner,
  {
    readonly runForThread: (
      input: ProjectSetupScriptRunnerInput,
    ) => Effect.Effect<ProjectSetupScriptRunnerResult>;
  }
>()("t3/project/ProjectSetupScriptRunner") {}

export const layer = Layer.succeed(
  ProjectSetupScriptRunner,
  ProjectSetupScriptRunner.of({
    runForThread: Effect.fn("ProjectSetupScriptRunner.runForThread")(function* () {
      return { status: "no-script" } as const;
    }),
  }),
);
