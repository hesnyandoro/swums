import { describe, expect, it } from 'vitest'
import { branchProblem, resolveBranchName } from '../scripts/branch-name'

describe('branch name', () => {
  it('accepts main and feat/<id>-<short-slug>', () => {
    expect(branchProblem('main')).toBeNull()
    expect(branchProblem('feat/B1.01-repo-setup')).toBeNull()
    expect(branchProblem('feat/B1.03-schema-a')).toBeNull()
    expect(branchProblem('feat/F2.1-ui-library')).toBeNull()
    expect(branchProblem('feat/F3.4-portal')).toBeNull()
  })

  it('rejects merge refs and branches that skip the item id', () => {
    expect(branchProblem('123/merge')).not.toBeNull()
    expect(branchProblem('cursor/repo-setup-fcbb')).not.toBeNull()
    expect(branchProblem('feat/repo-setup')).not.toBeNull()
    expect(branchProblem('feature/B1.01-repo-setup')).not.toBeNull()
  })

  it('prefers GITHUB_HEAD_REF over the pull request merge ref', () => {
    const name = resolveBranchName(
      { GITHUB_HEAD_REF: 'feat/B1.01-repo-setup', GITHUB_REF_NAME: '123/merge' },
      () => 'HEAD',
    )
    expect(name).toBe('feat/B1.01-repo-setup')
    expect(branchProblem(name)).toBeNull()
  })
})
