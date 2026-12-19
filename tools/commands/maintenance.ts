/**
 * Runs a maintenance job of the core against the tables of an environment
 * (ADR-010, ADR-017).
 *
 *   pnpm tools data cleanup-staging [--apply]
 *   pnpm tools data recount-storage --environment production [--apply]
 *   pnpm tools data purge-deleted-files --environment production [--apply]
 *   pnpm tools data purge-unnamed-files --environment production [--older-than 24] [--apply]
 *   pnpm tools data reproject-links --environment staging [--apply]
 *   pnpm tools data reproject-links --environment staging --follow <execution>
 *   pnpm tools data forget-model-versions --environment production [--apply]
 *   pnpm tools data discard-file-requests --environment production [--apply]
 *   pnpm tools data import-free --environment production --file samples.notebook [--name Samples] [--apply]
 *
 * With credentials of the account of the environment, and refused under any
 * other; a job that names the environments it may run in is refused in every
 * other one before anything is read. The job reports first and writes only with --apply, and its exit code
 * is this command's: reproject-links exits 2 when an edge was lost.
 *
 * The job is the product's own code. Most run as a process of their own, and a
 * command never imports the product, so this one hands the core the names of
 * the resources and nothing else. `reproject-links` runs in AWS instead, as a
 * state machine (#311): the command starts the run, follows it and prints its
 * summary, and a run whose command was interrupted finishes on its own, to be
 * followed again with `--follow`. `forget-model-versions` runs in AWS too, as
 * a function the command invokes and whose answer it prints (#434).
 *
 * An installation of somebody else runs them too, with `INSTALLATION` and the
 * variables of `memorysmithapp-infra/.env.<environment>`: every name it reaches
 * joins the installation's, as the infrastructure names it (#668).
 */

import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import {
  DescribeExecutionCommand,
  DescribeMapRunCommand,
  ListMapRunsCommand,
  SFNClient,
  StartExecutionCommand,
} from '@aws-sdk/client-sfn';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  accountRefusal,
  environmentRefusal,
  discardExitCode,
  discardLines,
  type DiscardSummary,
  forgetExitCode,
  forgetLines,
  type ForgetSummary,
  isMaintenanceJob,
  jobSummary,
  jobVariables,
  MAINTENANCE_JOBS,
  progressLine,
  runExitCode,
  summaryLines,
  type ReprojectionSummary,
} from './lib/maintenance.js';
import { declaredEnvironment, physicalNameOf, stackIdOf } from './lib/environments.js';
import { REPOSITORY_ROOT } from './lib/repository.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    environment: { type: 'string', default: 'staging' },
    apply: { type: 'boolean', default: false },
    follow: { type: 'string' },
    // The safety age of purge-unnamed-files, in hours (#377).
    'older-than': { type: 'string' },
    // The archive import-free uploads, and the name it gives it (#705).
    file: { type: 'string' },
    name: { type: 'string' },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [name = ''] = positionals;
if (!isMaintenanceJob(name)) {
  fail(
    `There is no job called "${name}". Choose one of: ${Object.keys(MAINTENANCE_JOBS).join(', ')}.`,
  );
}
const job = MAINTENANCE_JOBS[name];

const environment = values.environment;
const refusedHere = environmentRefusal(job, environment);
if (refusedHere) fail(refusedHere);
const declared = declaredEnvironment(environment);
if (!declared) fail(`There is no environment called "${environment}".`);
const region = declared.region ?? 'us-east-1';

const caller = await new STSClient({ region }).send(new GetCallerIdentityCommand({}));
const refusal = accountRefusal({
  environment,
  callerAccount: caller.Account ?? '',
  environmentAccount: declared.account,
});
if (refusal) fail(refusal);

const summary = jobSummary(job);
const what = summary.charAt(0).toUpperCase() + summary.slice(1);
process.stdout.write(`${what}, in ${environment}${values.apply ? '' : ', as a report'}.\n`);

if ('stateMachine' in job) {
  process.exit(
    await followRun({
      stateMachineArn: `arn:aws:states:${region}:${caller.Account}:stateMachine:${physicalNameOf(environment, job.stateMachine)}`,
      mode: values.apply ? 'apply' : 'report',
      ...(values.follow ? { executionArn: values.follow } : {}),
    }),
  );
}

if ('function' in job) {
  // A run in AWS, answered at once: the role that invokes it reaches nothing
  // it deletes (#434).
  const answer = await new LambdaClient({ region }).send(
    new InvokeCommand({
      FunctionName: physicalNameOf(environment, job.function),
      Payload: new TextEncoder().encode(
        JSON.stringify({
          mode: values.apply ? 'apply' : 'report',
          ...('event' in job ? { job: job.event } : {}),
        }),
      ),
    }),
  );
  const payload = new TextDecoder().decode(answer.Payload ?? new Uint8Array());
  if (answer.FunctionError) fail(`The function failed: ${payload}`);
  if ('event' in job) {
    const summary = JSON.parse(payload) as DiscardSummary;
    process.stdout.write(`${discardLines(summary).join('\n')}\n`);
    process.exit(discardExitCode(summary));
  }
  const summary = JSON.parse(payload) as ForgetSummary;
  process.stdout.write(`${forgetLines(summary).join('\n')}\n`);
  process.exit(forgetExitCode(summary));
}

const cloudFormation = new CloudFormationClient({ region });
async function outputOf(stack: 'Data' | 'Identity', key: string): Promise<string> {
  const name = stackIdOf(environment, stack);
  const outputs =
    (await cloudFormation.send(new DescribeStacksCommand({ StackName: name }))).Stacks?.[0]
      ?.Outputs ?? [];
  return (
    outputs.find((output) => output.OutputKey === key)?.OutputValue ??
    fail(`${name} has no ${key} output.`)
  );
}
const contentBucket = await outputOf('Data', 'ContentBucketName');
const userPoolId = await outputOf('Identity', 'UserPoolId');

// tsx, run by node itself, so no shell stands between the arguments and the job.
const tsx = createRequire(import.meta.url).resolve('tsx/cli');
const run = spawnSync(
  process.execPath,
  [
    tsx,
    join(REPOSITORY_ROOT, job.entry),
    ...(values.apply ? ['--apply'] : []),
    ...(values['older-than'] ? ['--older-than', values['older-than']] : []),
    // A path as typed where the command was run: pnpm runs it from tools/.
    ...(values.file
      ? ['--file', resolve(process.env['INIT_CWD'] ?? process.cwd(), values.file)]
      : []),
    ...(values.name ? ['--name', values.name] : []),
  ],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      AWS_REGION: region,
      ...jobVariables({ environment, contentBucket, userPoolId }),
    },
  },
);
process.exit(run.status ?? 1);

/**
 * Starts a run of a state machine, or joins one already started, and follows
 * it until it ends: how many notebooks are done, then the summary it answered.
 */
async function followRun(input: {
  readonly stateMachineArn: string;
  readonly mode: 'report' | 'apply';
  readonly executionArn?: string;
}): Promise<number> {
  const sfn = new SFNClient({ region });
  const executionArn =
    input.executionArn ??
    (
      await sfn.send(
        new StartExecutionCommand({
          stateMachineArn: input.stateMachineArn,
          name: `${input.mode}-${new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)}`,
          input: JSON.stringify({ mode: input.mode }),
        }),
      )
    ).executionArn ??
    fail('The run was not started.');
  process.stdout.write(
    `Run ${executionArn}\n` +
      `  https://${region}.console.aws.amazon.com/states/home?region=${region}#/v2/executions/details/${executionArn}\n` +
      '  It runs in AWS: stopping this command leaves it running, and --follow joins it again.\n',
  );

  const started = Date.now();
  let last = '';
  for (;;) {
    const execution = await sfn.send(new DescribeExecutionCommand({ executionArn }));
    if (execution.status !== 'RUNNING' && execution.status !== 'PENDING_REDRIVE') {
      const minutes = (
        ((execution.stopDate ?? new Date()).getTime() -
          (execution.startDate ?? new Date(started)).getTime()) /
        60000
      ).toFixed(1);
      process.stdout.write(`\nThe run ended ${execution.status} after ${minutes} minute(s).\n\n`);
      const answered =
        execution.status === 'SUCCEEDED'
          ? execution.output
          : execution.error === 'ReprojectionNotGood'
            ? execution.cause
            : undefined;
      if (!answered) {
        process.stdout.write(`${execution.error ?? ''} ${execution.cause ?? ''}\n`);
        return 1;
      }
      const summary = JSON.parse(answered) as ReprojectionSummary;
      process.stdout.write(`${summaryLines(summary).join('\n')}\n`);
      return runExitCode(summary);
    }

    const mapRunArn = (await sfn.send(new ListMapRunsCommand({ executionArn }))).mapRuns?.[0]
      ?.mapRunArn;
    if (mapRunArn) {
      const counts = (await sfn.send(new DescribeMapRunCommand({ mapRunArn }))).itemCounts;
      const line = progressLine({
        total: counts?.total ?? 0,
        succeeded: counts?.succeeded ?? 0,
        failed: counts?.failed ?? 0,
        running: counts?.running ?? 0,
      });
      if (line !== last) process.stdout.write(`${line}\n`);
      last = line;
    }
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
}
