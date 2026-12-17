const FEATURE_BRANCH = /^feat\/[A-Z]+\d+\.\d+-[a-z0-9]+(?:-[a-z0-9]+)*$/

export function branchProblem(name: string): string | null {
  if (name === 'main') return null
  if (FEATURE_BRANCH.test(name)) return null
  return `'${name}' must be main or feat/<id>-<short-slug> (for example feat/B1.01-repo-setup). Pull requests use GITHUB_HEAD_REF so a merge ref such as 123/merge is not checked.`
}

export function resolveBranchName(env: NodeJS.ProcessEnv, gitBranch: () => string): string {
  const head = env.GITHUB_HEAD_REF?.trim()
  if (head) return head
  const refName = env.GITHUB_REF_NAME?.trim()
  if (refName) return refName
  return gitBranch()
}
