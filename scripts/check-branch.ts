import { execSync } from 'node:child_process'
import { branchProblem, resolveBranchName } from './branch-name'

const name = resolveBranchName(process.env, () =>
  execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf8' }).trim(),
)
const problem = branchProblem(name)
if (problem) {
  console.error(`check:branch: ${problem}`)
  process.exit(1)
}
console.log(`check:branch: ${name}`)
