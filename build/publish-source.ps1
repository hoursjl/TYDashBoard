param([switch]$ValidateOnly)

$ErrorActionPreference = 'Stop'
# Git emits UTF-8 paths; PowerShell 5 must decode native output using the same encoding.
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$repository = 'hoursjl/TYDashBoard'
$repositoryUrl = 'https://github.com/hoursjl/TYDashBoard.git'

# Keep generated artifacts and personal configuration outside the upload scope.
$sourceFiles = @(
    '.gitignore', '.github/workflows/release.yml', 'CHANGELOG.md', 'README.md',
    'build-exe.bat', '首次提交并上传.bat', 'build/publish-source.ps1', 'build/installer.nsh', 'build/icon.ico',
    'electron/assets.cjs', 'electron/content.cjs', 'electron/hidden-blur.html',
    'electron/image-preview.html', 'electron/main.cjs', 'electron/native-frame.cjs',
    'electron/preload.cjs', 'electron/tray.png', 'electron/updater.cjs',
    'index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts',
    'src/App.tsx', 'src/Appearance.tsx', 'src/RichEditor.tsx', 'src/UpdateSettings.tsx',
    'src/content.ts', 'src/geometry.ts', 'src/main.tsx', 'src/styles.css', 'src/theme.css', 'src/vite-env.d.ts'
)

function Invoke-Git {
    & git -c "safe.directory=$($projectRoot.Replace('\', '/'))" -c core.quotepath=false @args
    if ($LASTEXITCODE -ne 0) { throw "Git command failed: $($args -join ' ')" }
}

function Confirm-Action([string]$message) {
    # A clickable dialog waits indefinitely; closing it does not approve the action.
    $answer = [System.Windows.Forms.MessageBox]::Show($message, 'TYDashBoard 源码托管', 'YesNo', 'Question', 'Button2')
    return $answer -eq [System.Windows.Forms.DialogResult]::Yes
}

try {
    Get-Command git -ErrorAction Stop | Out-Null
    foreach ($file in $sourceFiles) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing source file: $file" }
    }
    $package = Get-Content package.json -Raw -Encoding UTF8 | ConvertFrom-Json
    # PowerShell 5 cannot parse npm's empty root package key.
    'const p=require("./package.json");const l=require("./package-lock.json");if(p.version!==l.version||p.version!==l.packages[""].version)process.exit(1)' | & node -
    if ($LASTEXITCODE -ne 0) { throw 'Package versions do not match.' }
    if ((Invoke-Git branch --show-current) -cne 'main') { throw 'Run this first-upload script on the main branch.' }
    Write-Host "Repository: $repositoryUrl"
    Write-Host "Version: $($package.version)"
    Write-Host 'Complete source allowlist:'
    $sourceFiles | ForEach-Object { Write-Host "  $_" }
    $alreadyStaged = @(Invoke-Git diff --cached --name-only)
    foreach ($file in $alreadyStaged) {
        if ($sourceFiles -cnotcontains $file) { throw "Existing staged file outside the source allowlist: $file. Review it separately before retrying." }
    }
    if ($ValidateOnly) { Write-Host 'Validation passed, including existing staged file scope. No files staged, committed or uploaded.'; exit 0 }

    Get-Command gh -ErrorAction Stop | Out-Null
    Add-Type -AssemblyName System.Windows.Forms
    if ($alreadyStaged.Count) { Write-Host 'Resuming existing staged source files; the full scope and diff will be reviewed again.' }

    # Stage only the reviewed product files, including files explicitly requested by the user.
    Invoke-Git add -- @sourceFiles
    $stagedFiles = @(Invoke-Git diff --cached --name-only)
    if ($stagedFiles.Count) {
        foreach ($file in $stagedFiles) { if ($sourceFiles -cnotcontains $file) { throw "Unexpected staged file: $file" } }
        Write-Host "`n完整提交文件清单："
        $stagedFiles | ForEach-Object { Write-Host "  $_" }
        Write-Host "`n逐文件提交前后差异（新增文件显示完整内容，二进制文件显示变更摘要）："
        Invoke-Git --no-pager diff --cached --no-ext-diff --no-textconv --
        $approvedTree = Invoke-Git write-tree
        $approvedHead = Invoke-Git rev-parse HEAD
        if (!(Confirm-Action '请先检查控制台中的完整文件清单和逐文件差异。是否批准并创建本次源码提交？选择“否”会退出，已暂存文件会保留。')) {
            Write-Host 'Cancelled. Staged files are retained for your review.'; exit 0
        }
        # Recheck the exact scope after approval, including edits made while the dialog was open.
        if ((Invoke-Git write-tree) -cne $approvedTree -or (Invoke-Git rev-parse HEAD) -cne $approvedHead) { throw 'Staged scope or HEAD changed after review. Run again and review the new diff.' }
        & git -c "safe.directory=$($projectRoot.Replace('\', '/'))" diff --quiet -- @sourceFiles
        if ($LASTEXITCODE -ne 0) { throw 'Source files changed after staging. Review the new changes before committing.' }
        if (!(Invoke-Git config user.name) -or !(Invoke-Git config user.email)) { throw 'Configure git user.name and user.email, then retry.' }
        Invoke-Git commit -m "发布 TYDashBoard 1.0.7 源码并接入在线更新" -m "接入 GitHub Releases 更新检查、下载进度与重启安装；保留现有桌面工作区和用户数据；增加 Windows 发布流程及首次源码上传入口。"
    } else { Write-Host 'No new source changes to commit. Continuing with the existing main branch.' }

    $origin = @(Invoke-Git remote) -contains 'origin'
    if ($origin) {
        $fetchUrl = Invoke-Git remote get-url origin
        $pushUrl = Invoke-Git remote get-url --push origin
        $acceptedUrls = @($repositoryUrl, 'https://github.com/hoursjl/TYDashBoard', 'git@github.com:hoursjl/TYDashBoard.git')
        if ($acceptedUrls -cnotcontains $fetchUrl -or $acceptedUrls -cnotcontains $pushUrl) { throw 'Origin points to another repository. No remote configuration was changed.' }
    }
    if (!(Confirm-Action "是否将当前 main 分支源码及已有提交历史上传到公开仓库 $repositoryUrl ？不会上传安装包、诊断数据或个人配置，不执行强制推送。")) { Write-Host 'Upload cancelled. Local commit is retained.'; exit 0 }

    & gh auth status --hostname github.com
    if ($LASTEXITCODE -ne 0) {
        & gh auth login --hostname github.com --git-protocol https --web --scopes 'repo,workflow'
        if ($LASTEXITCODE -ne 0) { throw 'GitHub login did not complete.' }
    }
    $canPush = & gh api "repos/$repository" --jq '.permissions.push'
    if ($LASTEXITCODE -ne 0 -or $canPush -ne 'true') { throw 'The signed-in account cannot push to the target repository.' }
    & gh auth setup-git --hostname github.com
    if ($LASTEXITCODE -ne 0) { throw 'GitHub Git authentication setup failed.' }
    if (!$origin) { Invoke-Git remote add origin $repositoryUrl }
    Invoke-Git push --set-upstream origin main
    Write-Host "Source uploaded: https://github.com/$repository"

    $tag = "v$($package.version)"
    if (Confirm-Action "源码已上传。是否推送 $tag 版本标签，触发 GitHub Actions 构建安装包并创建 Release 草稿？草稿须在 GitHub 检查并手动发布后，客户端才能获取在线更新。") {
        $tagExists = @(Invoke-Git tag --list $tag).Count -gt 0
        if ($tagExists) {
            if ((Invoke-Git rev-list -n 1 $tag) -cne (Invoke-Git rev-parse HEAD)) { throw 'Existing version tag points to another commit. It was not moved.' }
        } else { Invoke-Git tag -a $tag -m "TYDashBoard $($package.version)" }
        Invoke-Git push origin "refs/tags/$tag"
        Write-Host "Build status: https://github.com/$repository/actions"
        Write-Host "Review and publish the draft: https://github.com/$repository/releases"
    }
    exit 0
} catch {
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'No force push, history reset or automatic release publication was performed.'
    exit 1
}
