// [SPEC-PW-1] Pipeline, merge request, Actions run or pull request URL → what to watch.

export type PipelineProvider = 'gitlab' | 'github';
export type PipelineKind = 'pipeline' | 'merge_request' | 'run' | 'pull_request';

export interface PipelineUrl {
  provider: PipelineProvider;
  /** Host of the web URL; GitLab's API host may differ (see `PipelineTarget.apiHost`). */
  webHost: string;
  /** GitLab: full project path (group/subgroup/project); GitHub: owner/repo. */
  project: string;
  kind: PipelineKind;
  /** Pipeline id, merge request iid, run id or pull request number. */
  number: number;
}

const GITLAB = /^\/((?:[^/]+\/)+?[^/]+)\/-\/(pipelines|merge_requests)\/(\d+)(?:\/.*)?$/;
const GITHUB = /^\/([^/]+\/[^/]+)\/(?:actions\/runs|pull)\/(\d+)(?:\/.*)?$/;

/** What a pipeline URL designates, or null when it is not one of the four recognized forms. */
export function parsePipelineUrl(value: string): PipelineUrl | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || url.hostname === '') return null;
  const path = url.pathname.replace(/\/+$/, '');
  const gitlab = GITLAB.exec(path);
  if (gitlab !== null) {
    const [, project, kind, number] = gitlab;
    return {
      provider: 'gitlab',
      webHost: url.host,
      project: decodeURIComponent(project),
      kind: kind === 'pipelines' ? 'pipeline' : 'merge_request',
      number: Number(number),
    };
  }
  const github = GITHUB.exec(path);
  if (github !== null) {
    const [, project, number] = github;
    return {
      provider: 'github',
      webHost: url.host,
      project: decodeURIComponent(project),
      kind: path.includes('/actions/runs/') ? 'run' : 'pull_request',
      number: Number(number),
    };
  }
  return null;
}
