import { execFile } from 'node:child_process'
import { lstat, realpath, open, opendir } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'

// Windows PowerShell 5.1: use numeric identities throughout, including orphaned SIDs.
// Paths and expected ACLs are JSON data on stdin, never PowerShell source.
const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$job = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
$sid = [Security.Principal.SecurityIdentifier]
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted = @($user,'S-1-5-18','S-1-5-32-544') | Select-Object -Unique
$sections = [Security.AccessControl.AccessControlSections]'Access,Owner'
function Inspect($acl) {
  $owner = $acl.GetOwner($sid).Value
  $rules = @($acl.GetAccessRules($true,$true,$sid))
  $other = @($rules | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $trusted } | ForEach-Object { $_.IdentityReference.Value })
  $deny = @($rules | Where-Object { $_.AccessControlType -ne 'Allow' })
  $mine = @($rules | Where-Object { $_.IdentityReference.Value -eq $user -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band 3) -eq 3 })
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0)
  $simple = $null -ne $raw.DiscretionaryAcl -and $raw.DiscretionaryAcl.Count -eq $rules.Count -and $deny.Count -eq 0
  foreach ($ace in $raw.DiscretionaryAcl) { if ($ace.AceType -ne 'AccessAllowed') { $simple = $false } }
  $safe = $simple -and $owner -in $trusted -and !$other.Count -and $mine.Count -gt 0
  # Everyone, Authenticated Users or BUILTIN Users with ReadData, not metadata-only rights.
  $readers = @($rules | Where-Object { $_.IdentityReference.Value -in @('S-1-1-0','S-1-5-11','S-1-5-32-545') -and !($_.PropagationFlags -band 2) -and ($_.FileSystemRights -band 1) })
  return @{ owner=$owner; safe=$safe; exposed=($simple -and $readers.Count -gt 0); repairable=(!$safe -and $simple -and $owner -in $trusted); sddl=$acl.GetSecurityDescriptorSddlForm($sections); extra=$other }
}
if ($job.action -eq 'roots') {
  $items = @(foreach ($path in $job.paths) {
    try {
      $acl = [IO.Directory]::GetAccessControl($path,$sections)
      $rights = 0; $blocked = 0
      $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
      foreach ($r in $acl.GetAccessRules($true,$true,$sid)) {
        if (($r.PropagationFlags -band 2) -or ($r.IdentityReference.Value -ne $user -and !$principal.IsInRole($r.IdentityReference))) { continue }
        if ($r.AccessControlType -eq 'Allow') { $rights = $rights -bor $r.FileSystemRights.value__ } else { $blocked = $blocked -bor $r.FileSystemRights.value__ }
      }
      @{ owner=$acl.GetOwner($sid).Value; writable=(($rights -band 7) -eq 7 -and ($blocked -band 7) -eq 0) }
    } catch { @{ owner='?'; writable=$false; error='acl-unreadable' } }
  })
  @{ user=$user; items=$items } | ConvertTo-Json -Compress -Depth 5
  exit
}
$path = $job.path
$rights = [Security.AccessControl.FileSystemRights]::ReadPermissions
if ($job.action -eq 'repair') { $rights = $rights -bor [Security.AccessControl.FileSystemRights]::ChangePermissions }
$share = if ($job.action -eq 'repair') { [IO.FileShare]::None } else { [IO.FileShare]::ReadWrite }
$stream = [IO.FileStream]::new($path,[IO.FileMode]::Open,$rights,$share,4096,[IO.FileOptions]::None)
try {
  $acl = $stream.GetAccessControl()
  $before = Inspect $acl
  if ($job.action -eq 'repair') {
    if (!$before.repairable -or $before.sddl -cne $job.expected -or $user -cne $job.user) { throw 'acl-plan-changed' }
    $next = [Security.AccessControl.FileSecurity]::new()
    $next.SetAccessRuleProtection($true,$false)
    foreach ($id in $trusted) {
      $next.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid::new($id),'FullControl','Allow'))
    }
    $stream.SetAccessControl($next)
  }
  @{ user=$user; acl=$before } | ConvertTo-Json -Compress -Depth 5
} finally { $stream.Dispose() }
`

export async function runAcl(job) {
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const task = promisify(execFile)(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 15000 })
  task.child.stdin.on('error', () => {})
  task.child.stdin.end(Buffer.from(JSON.stringify(job)).toString('base64'))
  try { return JSON.parse((await task).stdout) } catch { throw new Error('windows-acl-failed') }
}

async function identity(path) {
  const info = await lstat(path, { bigint: true })
  if (!info.isFile() || info.nlink !== 1n || win32.relative(path, await realpath(path)) !== '') throw new Error('unsafe-credentials-path')
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`
}

// Only report an actual access denial, not a lock, missing path or failed ACL query.
// r+ opens an existing file without creating, truncating or writing it.
export async function accessDenied(probe) {
  let handle
  try { handle = await probe() } catch (error) { return error.code === 'EACCES' }
  await handle.close()
  return false
}

export async function windowsPermissionRisks(home, credential) {
  const risks = []
  if (await accessDenied(() => opendir(home))) risks.push('homeDenied')
  if (credential?.exposed) risks.push('credentialExposed')
  const path = join(home, '.credentials.yaml')
  if (await accessDenied(async () => {
    // Even without PowerShell, check the same regular-file guard before opening.
    const id = await identity(path)
    if (credential && credential.id !== id) throw new Error('acl-plan-changed')
    return open(path, 'r+')
  })) risks.push('credentialDenied')
  return risks
}

export async function inspectCredential(home) {
  const path = join(home, '.credentials.yaml')
  let id
  try { id = await identity(path) } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
  const { user, acl } = await runAcl({ action: 'inspect', path })
  if (id !== await identity(path) || typeof acl?.safe !== 'boolean') throw new Error('acl-plan-changed')
  return { ...acl, user, path, id }
}

export async function repairCredential(home, plan) {
  const path = join(home, '.credentials.yaml')
  if (!plan?.repairable || plan.path !== path || plan.id !== await identity(path)) throw new Error('acl-plan-changed')
  await runAcl({ action: 'repair', path, user: plan.user, expected: plan.sddl })
  const after = await inspectCredential(home)
  if (!after?.safe || after.id !== plan.id || after.owner !== plan.owner || after.user !== plan.user) throw new Error('acl-verification-failed')
}
